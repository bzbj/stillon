import { useMemo, useState } from "react"
import { format } from "ssf"
import { all, first, relationshipId, type Archive } from "./officeArchive"

function strings(node: Element) {
  return all(node, "t")
    .map((t) => t.textContent)
    .join("")
}
function workbook(book: Archive) {
  const path = "xl/workbook.xml",
    doc = book.xml(path),
    links = book.relationships(path)
  const sheets = all(doc, "sheet")
    .filter((s) => !["hidden", "veryHidden"].includes(s.getAttribute("state")!))
    .map((s) => ({ name: s.getAttribute("name"), path: links.get(relationshipId(s)) }))
  if (!sheets.length) throw Error("No visible sheets.")
  const shared = book.parts["xl/sharedStrings.xml"] ? all(book.xml("xl/sharedStrings.xml"), "si").map(strings) : []
  const styles = book.parts["xl/styles.xml"] && book.xml("xl/styles.xml")
  const custom = new Map(
    styles ? all(styles, "numFmt").map((f) => [f.getAttribute("numFmtId"), f.getAttribute("formatCode")]) : [],
  )
  const formats = Array.from((styles && first(styles, "cellXfs")?.children) || [], (xf) => {
    const id = xf.getAttribute("numFmtId")
    return custom.get(id) || Number(id)
  })
  const date1904 = ["1", "true"].includes(first(doc, "workbookPr")?.getAttribute("date1904") ?? "")
  function value(cell: Element) {
    const raw = first(cell, "v")?.textContent,
      type = cell.getAttribute("t")
    if (type === "inlineStr") return strings(cell)
    if (raw == null) return first(cell, "f") ? "=" + first(cell, "f").textContent : ""
    if (type === "s") return shared[Number(raw)] ?? ""
    if (type === "b") return raw === "1" ? "TRUE" : "FALSE"
    const fmt = formats[Number(cell.getAttribute("s"))]
    if ((!type || type === "n") && raw && fmt && String(fmt).length < 256) {
      try {
        return format(fmt, Number(raw), { date1904 })
      } catch {
        /* show raw value */
      }
    }
    return raw
  }
  return { sheets, value }
}

function grid(sheet: Document) {
  const columns = new Set<string>()
  const rows = all(sheet, "row")
    .filter((row) => row.getAttribute("hidden") !== "1")
    .map((row, i) => {
      const cells = new Map<string, Element>()
      for (const cell of row.children) {
        const label = cell.getAttribute("r")?.match(/^[A-Z]{1,3}/)?.[0]
        if (label) {
          columns.add(label)
          cells.set(label, cell)
        }
      }
      return { label: row.getAttribute("r") || String(i + 1), cells }
    })
  return { rows, columns: [...columns].sort((a, b) => a.length - b.length || a.localeCompare(b)) }
}

export default function SheetPreview({ book, zoom }: { book: Archive; zoom: number }) {
  const { sheets, value } = useMemo(() => workbook(book), [book])
  const getGrid = useMemo(() => (index: number) => grid(book.xml(sheets[index].path!)), [book, sheets])
  return (
    <SheetGrid
      sheets={sheets}
      zoom={zoom}
      getGrid={getGrid}
      display={(cells, c) => {
        const cell = cells.get(c)
        return cell ? value(cell) : ""
      }}
    />
  )
}

export function SheetGrid<T>({
  sheets,
  zoom,
  getGrid,
  display,
}: {
  sheets: { name: string | null }[]
  zoom: number
  getGrid: (index: number) => { columns: string[]; rows: { label: string; cells: T }[] }
  display: (cells: T, label: string, index: number) => string
}) {
  const [index, select] = useState(0),
    [page, setPage] = useState(0)
  const { rows, columns } = useMemo(() => getGrid(index), [getGrid, index])
  const size = Math.max(1, Math.min(150, Math.floor(6000 / Math.max(1, columns.length))))
  const border = "border border-slate-200 px-3 py-1.5"
  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-2 border-b p-2 text-xs">
        {sheets.length > 1 ? (
          <select
            aria-label="Worksheet"
            className="min-w-0 flex-1 rounded border p-1"
            value={index}
            onChange={(e) => {
              select(+e.target.value)
              setPage(0)
            }}
          >
            {sheets.map((s, i) => (
              <option key={i} value={i}>
                {s.name}
              </option>
            ))}
          </select>
        ) : (
          <span className="flex-1 truncate">{sheets[0].name}</span>
        )}
        {rows.length > size && (
          <>
            <button disabled={!page} onClick={() => setPage(page - 1)}>
              ‹
            </button>
            {page + 1} / {Math.ceil(rows.length / size)}
            <button disabled={(page + 1) * size >= rows.length} onClick={() => setPage(page + 1)}>
              ›
            </button>
          </>
        )}
      </div>
      <div key={index + ":" + page} className="min-h-0 flex-1 overflow-auto bg-white text-slate-800">
        {!columns.length ? (
          <p className="p-6">空白工作表</p>
        ) : (
          <table className="border-collapse text-sm" style={{ zoom }}>
            <thead className="sticky top-0 z-10 bg-slate-100">
              <tr>
                <th />
                {columns.map((c) => (
                  <th className={border} key={c}>
                    {c}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.slice(page * size, (page + 1) * size).map((row) => (
                <tr key={row.label} className="hover:bg-blue-50">
                  <th className={border + " sticky left-0 bg-slate-100"}>{row.label}</th>
                  {columns.map((c, i) => {
                    return (
                      <td
                        key={c}
                        className={border + " min-w-24 max-w-96 whitespace-pre-wrap break-words tabular-nums"}
                      >
                        {display(row.cells, c, i)}
                      </td>
                    )
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  )
}
