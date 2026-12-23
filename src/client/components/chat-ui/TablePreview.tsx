import { useEffect, useState } from "react"
import { SheetGrid } from "./SheetPreview"
import type { TableKind, TableResult } from "./tableData"

export default function TablePreview({ kind, data, zoom }: { kind: TableKind; data: Uint8Array; zoom: number }) {
  const [encoding, setEncoding] = useState("auto")
  const [result, setResult] = useState<TableResult | null>()
  useEffect(() => {
    setResult(undefined)
    const worker = new Worker(new URL("./table.worker.ts", import.meta.url), { type: "module" })
    const stop = () => {
      window.clearTimeout(timer)
      worker.terminate()
    }
    const fail = () => {
      stop()
      setResult(null)
    }
    const timer = window.setTimeout(fail, 15000)
    worker.onerror = fail
    worker.onmessage = (event) => {
      stop()
      setResult(event.data)
    }
    const bytes = data.slice()
    worker.postMessage({ kind, bytes, encoding }, [bytes.buffer])
    return stop
  }, [kind, data, encoding])
  return (
    <div className="flex h-full flex-col" data-office-preview={kind}>
      <div className="flex items-center justify-between gap-2 border-b px-3 py-2 text-xs">
        <span>只读 · {kind === "xls" ? "显示已保存的值，公式未重算" : kind.toUpperCase()}</span>
        {kind !== "xls" && (
          <select
            aria-label="字符编码"
            className="rounded border p-1"
            value={encoding}
            onChange={(e) => setEncoding(e.target.value)}
          >
            <option value="auto">自动 {encoding === "auto" && result?.encoding?.toUpperCase()}</option>
            {["utf-8", "gb18030", "big5", "utf-16le", "utf-16be", "windows-1252"].map((code) => (
              <option key={code} value={code}>
                {code.toUpperCase()}
              </option>
            ))}
          </select>
        )}
      </div>
      <div className="min-h-0 flex-1">
        {result ? (
          <SheetGrid
            zoom={zoom}
            sheets={result.sheets}
            getGrid={(i) => result.sheets[i]}
            display={(cells, _label, i) => cells[i]}
          />
        ) : result === null ? (
          <p role="alert" className="p-5 text-sm">
            无法预览。请检查格式、编码或文件大小，或从菜单打开原件。
          </p>
        ) : (
          <p role="status" className="p-5">
            正在加载表格…
          </p>
        )}
      </div>
    </div>
  )
}
