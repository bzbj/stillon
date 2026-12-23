import { useState, useEffect, useMemo } from "react"
import { sanitizeMsDocHtml } from "@file-viewer/doc"

type Result = { html: string; css: string; notes: string[] | null }
const modes = ["Simple Markup", "All Markup", "No Markup", "Original"]

function documentHtml(result: Result, mode: string, zoom: number) {
  const body = document.createElement("div")
  body.append(sanitizeMsDocHtml(result.html, window))
  for (const element of body.querySelectorAll("a,link,meta,button,input,video,audio"))
    element.replaceWith(...element.childNodes)
  const hide = mode === "All Markup" ? "" : mode === "Original" ? "ins{display:none}" : "del{display:none}"
  const bars = mode === "Simple Markup" ? "p:has(ins,del){border-left:2px solid #e11d48;padding-left:8px}" : ""
  return `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><style>${result.css}
    body{margin:0;zoom:${zoom}}img{max-width:100%;height:auto}
    ins,del{color:inherit!important;text-decoration:none!important}
    ${mode === "All Markup" ? "ins{color:#047857!important;text-decoration:underline!important}del{color:#be123c!important;text-decoration:line-through!important}" : ""}
    ${hide}${bars}</style><main class="msdoc-root">${body.innerHTML}</main>`
}

export default function LegacyWord({ data, zoom }: { data: Uint8Array; zoom: number }) {
  const [result, setResult] = useState<Result | null>()
  const [mode, select] = useState("All Markup")
  useEffect(() => {
    const worker = new Worker(new URL("./legacyWord.worker.ts", import.meta.url), { type: "module" })
    const stop = () => {
      clearTimeout(timer)
      worker.terminate()
    }
    const fail = () => {
      stop()
      setResult(null)
    }
    const timer = setTimeout(fail, 20000)
    worker.onerror = fail
    worker.onmessage = (e) => {
      stop()
      setResult(e.data)
    }
    const bytes = data.slice()
    worker.postMessage(bytes, [bytes.buffer])
    return stop
  }, [data])
  const html = useMemo(() => result && documentHtml(result, mode, zoom), [result, mode, zoom])
  if (result === undefined)
    return (
      <p role="status" className="p-5">
        Loading Word document…
      </p>
    )
  if (!result)
    return (
      <p role="alert" className="p-5">
        无法预览此 DOC 文件，请从菜单打开或下载原件。
      </p>
    )
  return (
    <div className="flex h-full flex-col" data-office-preview="doc">
      <div className="flex flex-wrap items-center gap-2 border-b p-2 text-xs">
        <span>DOC · Read-only</span>
        <select
          aria-label="Display for Review"
          className="rounded border p-1"
          value={mode}
          onChange={(e) => select(e.target.value)}
        >
          {modes.map((m) => (
            <option key={m}>{m}</option>
          ))}
        </select>
      </div>
      {result.notes === null ? (
        <p role="status" className="p-2 text-xs">
          Comments unavailable. Check the original document.
        </p>
      ) : (
        result.notes.length > 0 &&
        mode.endsWith("Markup") &&
        mode !== "No Markup" && (
          <details className="max-h-[35%] overflow-auto border-b p-3 text-sm">
            <summary className="cursor-pointer">Comments ({result.notes.length})</summary>
            <ol className="list-decimal space-y-2 py-2 pl-5">
              {result.notes.map((note, i) => (
                <li key={i} className="whitespace-pre-wrap break-words">
                  {note}
                </li>
              ))}
            </ol>
          </details>
        )
      )}
      <iframe
        title="Word document"
        className="min-h-0 w-full flex-1 border-0 bg-white"
        sandbox=""
        srcDoc={html || ""}
      />
    </div>
  )
}
