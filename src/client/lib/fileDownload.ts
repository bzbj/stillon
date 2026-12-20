export type DownloadProgress = (received: number, total: number) => void

export function downloadLabel(received: number, total: number) {
  const size = (bytes: number) => total < 1_000_000 ? Math.ceil(bytes / 1000) + " KB" : (bytes / 1_000_000).toFixed(1) + " MB"
  return received === total ? "Finishing download…" :
    `Downloading… ${size(received)} / ${size(total)} (${Math.floor(received / total * 100)}%)`
}

// Independent of HTTP framing. Both relays can remove Content-Length.
export async function receiveDownload(url: string, signal?: AbortSignal, progress?: DownloadProgress, idleMs = 30_000) {
  const controller = new AbortController()
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
  const abort = () => {
    controller.abort()
    void reader?.cancel().catch(() => {})
  }
  signal?.throwIfAborted()
  signal?.addEventListener("abort", abort, { once: true })
  let timer: ReturnType<typeof setTimeout>, timedOut = false
  function reset() {
    clearTimeout(timer)
    timer = setTimeout(() => { timedOut = true; abort() }, idleMs)
  }
  reset()
  try {
    const response = await fetch(url, { cache: "no-store", signal: controller.signal })
    if (!response.ok) {
      if (response.status === 429) throw new Error("Too many connections. Retry in a moment.")
      throw new Error((await response.json().catch(() => ({}))).error || "Download failed. Please retry.")
    }
    const disposition = response.headers.get("Content-Disposition")
    if (response.status !== 200 || !disposition?.startsWith("attachment;") || !response.body)
      throw new Error("The server did not return an authenticated file download.")
    const raw = response.headers.get("X-StillOn-File-Size") ?? response.headers.get("Content-Length")
    const total = Number(raw)
    if (!raw || !/^\d+$/u.test(raw) || !Number.isSafeInteger(total))
      throw new Error("Cannot verify file size. Update StillOn and retry.")
    let received = 0, lastUpdate = performance.now()
    progress?.(0, total)
    const mismatch = "Incomplete or changed file. Please retry."
    const source = response.body.getReader()
    reader = source
    const checked = new ReadableStream<Uint8Array>({
      async pull(output) {
        const { done, value } = await source.read()
        if (done) return output.close()
        if (!value.byteLength) return
        reset()
        received += value.byteLength
        if (received > total) throw new Error(mismatch)
        const now = performance.now()
        if (received === total || now - lastUpdate >= 100) {
          progress?.(received, total)
          lastUpdate = now
        }
        output.enqueue(value)
      },
    })
    const blob = await new Response(checked).blob()
    controller.signal.throwIfAborted()
    if (blob.size !== total) throw new Error(mismatch)
    const name = /filename\*=UTF-8''([^;]+)/iu.exec(disposition)?.[1]
    return { blob, name: name ? decodeURIComponent(name) : "download" }
  } catch (error) {
    abort()
    if (timedOut) throw new Error("Download stalled. Please retry.")
    signal?.throwIfAborted()
    if (error instanceof TypeError) throw new Error("Download interrupted. Please retry.")
    throw error
  } finally {
    clearTimeout(timer!)
    signal?.removeEventListener("abort", abort)
  }
}
