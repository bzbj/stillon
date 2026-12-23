import { useEffect, useRef, useState } from "react"
import { getDocument, GlobalWorkerOptions, type PDFDocumentProxy, type RenderTask } from "pdfjs-dist"

GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url).href

export default function PdfPreview({ data, zoom }: { data: Uint8Array; zoom: number }) {
  const [doc, loaded] = useState<PDFDocumentProxy>(),
    [page, setPage] = useState(1)
  const [failed, fail] = useState(false),
    canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const task = getDocument({ data: data.slice(), maxImageSize: 16000000, useWasm: false })
    let active = true
    void task.promise
      .then((pdf) => {
        if (active) loaded(pdf)
      })
      .catch(() => {
        if (active) fail(true)
      })
    return () => {
      active = false
      void task.destroy()
    }
  }, [data])
  useEffect(() => {
    if (!doc) return
    let active = true,
      render: RenderTask | undefined
    void doc
      .getPage(page)
      .then(async (pdfPage) => {
        const target = canvas.current
        if (!target || !active) return
        const { width, height } = pdfPage.getViewport({ scale: 1 })
        const viewport = pdfPage.getViewport({ scale: Math.min(2 * zoom, 4096 / Math.max(width, height)) })
        target.width = viewport.width
        target.height = viewport.height
        render = pdfPage.render({ canvas: target, viewport })
        await render.promise
        if (active) target.dataset.rendered = String(page)
      })
      .catch(() => {
        if (active) fail(true)
      })
    return () => {
      active = false
      render?.cancel()
    }
  }, [doc, page, zoom])
  if (failed)
    return (
      <p role="alert" className="p-6">
        无法预览此 PDF，请打开原件。
      </p>
    )
  if (!doc)
    return (
      <p role="status" className="p-6">
        正在加载 PDF…
      </p>
    )
  return (
    <div className="flex h-full flex-col">
      <div className="flex justify-center gap-4 border-b p-2 text-sm">
        <button disabled={page === 1} onClick={() => setPage(page - 1)}>
          上一页
        </button>
        <span>
          {page} / {doc.numPages}
        </span>
        <button disabled={page === doc.numPages} onClick={() => setPage(page + 1)}>
          下一页
        </button>
      </div>
      <div key={page} className="min-h-0 flex-1 overflow-auto bg-slate-100 p-3">
        <canvas ref={canvas} className="mx-auto max-w-none shadow" style={{ width: zoom * 100 + "%" }} />
      </div>
    </div>
  )
}
