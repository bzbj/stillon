import { expect, test } from "bun:test"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import path from "node:path"
import os from "node:os"
import { createConnector } from "./connector"
import { handleConnectLocal } from "./local-api"
import { randomToken } from "./crypto"

test("only local users can select an HTTPS service, persist it and restore the package default", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "connect-selection-"))
  const origin = "https://default.example.invalid"
  const custom = "https://private.example.invalid:8443"
  const start = () => createConnector({ dataDir: root, runtimeRoot: root, targetOrigin: "http://127.0.0.1:9",
    localSecret: randomToken(), name: () => "Computer" })
  await mkdir(path.join(root, "runtime"))
  await writeFile(path.join(root, "runtime/connect.json"), JSON.stringify({ origin }))
  let connector = await start()
  const select = (value: unknown, remote = false) => handleConnectLocal(new Request("http://localhost/api/connect-local/service", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ origin: value }),
  }), remote ? { kind: "remote", ownerId: "owner" } : { kind: "local" }, connector)
  try {
    expect((await select(custom, true))?.status).toBe(403)
    for (const invalid of [undefined, 123, "", "http://localhost", "https://user@host", custom + "/path", custom + "?a", custom + "#", "https://"+ "a".repeat(300)]) {
      expect((await select(invalid))?.status).toBe(400)
      expect(connector.status().origin).toBe(origin)
    }
    expect((await select(custom + "/"))?.status).toBe(200)
    await expect(connector.enroll(origin)).rejects.toThrow("SERVICE_CHANGED")
    await connector.stop()
    connector = await start()
    expect(connector.status()).toMatchObject({origin: custom, defaultOrigin: origin, state: "unbound"})
    expect((await select(null))?.status).toBe(200)
    await connector.stop()
    connector = await start()
    expect(connector.status().origin).toBe(origin)
    await connector.stop()
    await writeFile(path.join(root,"connect/device.json"), "invalid")
    connector = await start()
    expect((await select(custom))?.status).toBe(409)
  } finally {
    await connector.stop()
    await rm(root, { recursive: true, force: true })
  }
})
