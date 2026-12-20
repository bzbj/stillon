import { afterEach, expect, test } from "bun:test"
import { receiveDownload } from "./fileDownload"

const original = globalThis.fetch
afterEach(() => { globalThis.fetch = original })
function serve(body: BodyInit, size?: string) {
  const headers = new Headers({ "Content-Disposition": "attachment; filename*=UTF-8''test.zip" })
  if (size !== undefined) headers.set("X-StillOn-File-Size", size)
  globalThis.fetch = (async () => new Response(body, { headers })) as typeof fetch
}

test("only complete downloads reach the save step, including empty files", async () => {
  for (const size of ["0", "3"]) {
    const progress: number[] = []
    serve(new Uint8Array(Number(size)), size)
    const file = await receiveDownload("/", undefined, done => progress.push(done))
    expect(file.name).toBe("test.zip")
    expect(file.blob.size).toBe(Number(size))
    expect(progress.at(-1)).toBe(Number(size))
  }
})

test("rejects clean early EOF, excess bytes and unknown sizes", async () => {
  for (const size of ["1", "5", "-1", "bad", undefined]) {
    serve(new ReadableStream({ start(c) { c.enqueue(new Uint8Array(3)); c.close() } }), size)
    await expect(receiveDownload("/")).rejects.toThrow(/file|size/i)
  }
})

test("idle timeout releases a stalled body and allows retry", async () => {
  let cancelled = false
  serve(new ReadableStream({ start(c) { c.enqueue(new Uint8Array(1)) }, cancel() { cancelled = true } }), "2")
  await expect(receiveDownload("/", undefined, undefined, 50)).rejects.toThrow("stalled")
  expect(cancelled).toBe(true)
  serve("ok", "2")
  expect((await receiveDownload("/")).blob.size).toBe(2)
})

test("timeout before response headers and explicit cancellation abort the request", async () => {
  globalThis.fetch = ((_input, init) => new Promise((_resolve, reject) => {
    init!.signal!.addEventListener("abort", () => reject(init!.signal!.reason))
  })) as typeof fetch
  await expect(receiveDownload("/", undefined, undefined, 50)).rejects.toThrow("stalled")
  const controller = new AbortController()
  const promise = receiveDownload("/", controller.signal)
  controller.abort()
  await expect(promise).rejects.toMatchObject({ name: "AbortError" })
})

test("slow transfers keep their idle deadline alive only with new bytes", async () => {
  let sent = 0
  serve(new ReadableStream({
    async pull(c) {
      await Bun.sleep(40)
      c.enqueue(new Uint8Array(1))
      if (++sent === 5) c.close()
    },
  }), "5")
  expect((await receiveDownload("/", undefined, undefined, 150)).blob.size).toBe(5)
})

test("connection limits and revoked grants fail before saving", async () => {
  for (const status of [429, 403]) {
    globalThis.fetch = (async () => Response.json({ error: "Access revoked" }, { status })) as typeof fetch
    await expect(receiveDownload("/")).rejects.toThrow(status === 429 ? "Too many connections" : "Access revoked")
  }
})
