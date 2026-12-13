import { expect, test } from "bun:test"
import { parseWindowsProxySettings } from "../agent-network"
import { releaseResponse, updateNetwork } from "./update-network"

const windows = async () => parseWindowsProxySettings(JSON.stringify({
  ProxyEnable: 1, ProxyServer: "127.0.0.1:7890", ProxyOverride: "*.example.org;<local>",
}))

test("Windows release requests re-evaluate bypasses on every redirect", async () => {
  const network = await updateNetwork({ no_proxy: "github.com" }, "win32", windows)
  const routes: unknown[] = []
  const redirects = ["https://assets.example.com/archive", "https://cdn.example.org/file"]
  const response = await releaseResponse("https://github.com/release", network, async (_input, init) => {
    expect(init?.redirect).toBe("manual")
    routes.push((init as { proxy?: unknown }).proxy)
    const location = redirects.shift()
    return location ? Response.redirect(location) : new Response("done")
  })
  expect(await response.text()).toBe("done")
  expect(routes).toEqual([null, "http://127.0.0.1:7890", null])
})

test("explicit environment wins and non-Windows keeps native fetch", async () => {
  const unexpected = async (): Promise<never> => { throw new Error("unexpected detection") }
  const env = { https_proxy: "http://proxy.example.com:8080" }
  expect(await updateNetwork(env, "win32", unexpected)).toBe(env)
  expect(await updateNetwork({}, "darwin", unexpected)).toBeUndefined()
  const direct = await updateNetwork({}, "win32", async () => parseWindowsProxySettings("{}"))
  expect(direct?.HTTPS_PROXY).toBeUndefined()
})

test("release downloads reject insecure redirects and hide proxy and signed URL details", async () => {
  const url = "https://github.com/file?signature=private"
  const env = { HTTPS_PROXY: "http://user:secret@proxy.example.com" }
  await expect(releaseResponse(url, env, (async () => Response.redirect("http://example.org/"))))
    .rejects.toThrow("Invalid release download destination")
  await expect(releaseResponse(url, env, (async () => { throw new Error(url + env.HTTPS_PROXY) })))
    .rejects.toThrow(/^Release download failed \(proxy\)\. Check network and proxy settings, then retry\.$/)
})

test("Bun sends the HTTPS tunnel request to the detected Windows proxy", async () => {
  let request = ""
  const listener = Bun.listen({
    hostname: "127.0.0.1", port: 0,
    socket: {
      data(socket, bytes) {
        request += bytes.toString()
        if (request.includes("\r\n\r\n")) socket.end("HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n")
      },
    },
  })
  try {
    const network = await updateNetwork({}, "win32", async () => parseWindowsProxySettings(JSON.stringify({
      ProxyEnable: true, ProxyServer: `127.0.0.1:${listener.port}`,
    })))
    await releaseResponse("https://release.invalid/file", network).catch(() => {})
    expect(request).toStartWith("CONNECT release.invalid:443 ")
  } finally {
    listener.stop(true)
  }
})
