import { expect, test } from "bun:test"
import { mkdir, mkdtemp, rm } from "node:fs/promises"
import path from "node:path"
import { startStillOnServer } from "../server"
import { randomToken } from "./crypto"

test("Connect ingress does not count the updater's own check as active work", async () => {
  await mkdir("test-artifacts/connect", { recursive: true })
  const directory = await mkdtemp(path.resolve("test-artifacts/connect/update-"))
  const keys = ["STILLON_UPDATE_INSTANCE", "STILLON_UPDATE_SECRET", "STILLON_UPDATE_VERIFYING"] as const
  const previous = new Map(keys.map(key => [key, process.env[key]]))
  const secret = randomToken()
  process.env.STILLON_UPDATE_INSTANCE = "isolated-connect-update-test"
  process.env.STILLON_UPDATE_SECRET = secret
  process.env.STILLON_UPDATE_VERIFYING = "0"
  let server: Awaited<ReturnType<typeof startStillOnServer>> | undefined
  try {
    server = await startStillOnServer({ dataDir: directory, discoveryHome: directory, port: 0, strictPort: true,
      codexModelDiscovery: { discover: async () => { throw new Error("Disabled in test") } } })
    const origin = `http://127.0.0.1:${server.port}`
    let response: Response | undefined
    for (let i = 0; i < 50; i++) {
      response = await fetch(`${origin}/_stillon/update/check`, { method: "POST", headers: { Authorization: `Bearer ${secret}` } })
      if (response.ok) break
      await Bun.sleep(50)
    }
    expect(response!.status).toBe(200)
    expect(await response!.json()).toEqual({ busy: false })

    // A request whose body has not arrived yet keeps a handler in flight.
    // Leave it open for both checks, without ever applying a model change.
    const held = await Bun.connect({
      hostname: "127.0.0.1", port: server.port,
      socket: {
        open(socket) {
          socket.write([
            "POST /api/claude/model-policy/apply HTTP/1.1", "Host: " + new URL(origin).host,
            "Origin: " + origin, "Content-Type: application/json", "Content-Length: 100", "", "{",
          ].join("\r\n"))
        },
        data() {},
      },
    })
    try {
      const check = (interrupt = false) => fetch(origin + "/_stillon/update/check", {
        method: "POST", headers: { Authorization: `Bearer ${secret}`, ...(interrupt ? { "x-stillon-interrupt-work": "1" } : {}) },
      })
      for (let i = 0; i < 50; i++) {
        response = await check()
        if (response.status === 409) break
        await Bun.sleep(20)
      }
      expect(response!.status).toBe(409)
      expect((await response!.json()).reasons).toContain("pending-operation")
      expect((await check(true)).status).toBe(200)
    } finally {
      held.end()
    }
    expect((await fetch(`${origin}/_stillon/update/check`, { method: "POST", headers: { Authorization: `Bearer ${secret}`, Origin: "https://evil.example" } })).status).toBe(403)
    expect((await fetch(`${origin}/_stillon/update/check`, { method: "POST" })).status).toBe(403)
  } finally {
    await server?.stop()
    for (const [key, value] of previous) { if (value === undefined) delete process.env[key]; else process.env[key] = value }
    await rm(directory, { recursive: true, force: true })
  }
}, 15_000)
