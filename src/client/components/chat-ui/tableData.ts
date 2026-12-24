import Papa from "papaparse"
import { read, utils } from "@e965/xlsx"

export type TableKind = "csv" | "tsv" | "xls"
export type TableSheet = { name: string; columns: string[]; rows: { label: string; cells: string[] }[] }
export type TableResult = { sheets: TableSheet[]; encoding?: string }
const maxRows = 100_000,
  maxColumns = 2048,
  maxCells = 500_000
function decode(bytes: Uint8Array, encoding: string) {
  if (encoding === "auto") {
    if (bytes[0] === 0xff && bytes[1] === 0xfe) encoding = "utf-16le"
    else if (bytes[0] === 0xfe && bytes[1] === 0xff) encoding = "utf-16be"
    else {
      try {
        return { text: new TextDecoder("utf-8", { fatal: true }).decode(bytes), encoding: "utf-8" }
      } catch {
        encoding = "gb18030"
      }
    }
  }
  return { text: new TextDecoder(encoding).decode(bytes), encoding }
}

// Papa selects one line ending per file. Normalize mixed record separators
// without changing CRLF inside quoted cells or quotes in unquoted text.
function tsvRecords(text: string) {
  if (!text.includes("\r\n") || !/(^|[^\r])\n/.test(text)) return text
  let quoted = false, start = 0
  const chunks: string[] = []
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '"') {
      if (quoted && text[i + 1] === '"') i++
      else if (quoted || !i || text[i - 1] === "\t" || text[i - 1] === "\n") quoted = !quoted
    } else if (!quoted && text[i] === "\r" && text[i + 1] === "\n") {
      chunks.push(text.slice(start, i))
      start = i + 1
    }
  }
  return chunks.join("") + text.slice(start)
}

function delimited(bytes: Uint8Array, kind: "csv" | "tsv", choice: string): TableResult {
  const { text, encoding } = decode(bytes, choice)
  if (text.includes("\0")) throw Error("无法识别编码，请切换字符编码。")
  const rows: TableSheet["rows"] = []
  let width = 0,
    count = 0
  const separator = kind === "csv" && text.match(/^sep=([,;|\t])\r?\n/i)
  const source = kind === "tsv" ? tsvRecords(text) : separator ? text.slice(separator[0].length) : text
  Papa.parse<string[]>(source, {
    delimiter: kind === "tsv" ? "\t" : separator ? separator[1] : "",
    delimitersToGuess: [",", ";", "\t"],
    step({ data, errors }) {
      if (errors.some((e) => e.type === "Quotes")) throw Error("引号未正确闭合，无法预览。")
      count += data.length
      width = Math.max(width, data.length)
      if (rows.length >= maxRows || count > maxCells || width > maxColumns) throw Error("表格超出预览限制。")
      rows.push({ label: String(rows.length + 1), cells: data })
    },
  })
  if (/[\r\n]$/.test(source) && rows.at(-1)?.cells.length === 1 && rows.at(-1)?.cells[0] === "") rows.pop()
  return {
    encoding,
    sheets: [{ name: kind.toUpperCase(), rows, columns: Array.from({ length: width }, (_, i) => utils.encode_col(i)) }],
  }
}

function legacy(bytes: Uint8Array): TableResult {
  // Only allow binary Excel containers or raw BIFF. Never treat arbitrary HTML as a workbook.
  if (
    ![208, 207, 17, 224, 161, 177, 26, 225].every((v, i) => bytes[i] === v) &&
    !(bytes[0] === 9 && [0, 2, 4, 8].includes(bytes[1]))
  )
    throw Error("仅支持二进制 XLS 文件。")
  const book = read(bytes, { type: "array", cellHTML: false, cellFormula: false, cellText: true, bookVBA: false })
  const sheets: TableSheet[] = []
  let count = 0,
    rowCount = 0,
    displayedCells = 0
  book.SheetNames.forEach((name, i) => {
    if (book.Workbook?.Sheets?.[i]?.Hidden) return
    const sheet = book.Sheets[name]
    if (!sheet || (sheet["!type"] && sheet["!type"] !== "sheet")) return
    const rows = new Map<number, string[]>(),
      columns = new Set<number>()
    for (const key of Object.keys(sheet)) {
      if (!/^[A-Z]{1,3}\d+$/.test(key)) continue
      const { r, c } = utils.decode_cell(key)
      if (c >= 256 || r >= 65536 || ++count > maxCells) throw Error("表格超出预览限制。")
      const values = rows.get(r) ?? []
      const cell = sheet[key]
      values[c] = cell.w ?? String(cell.v ?? "")
      rows.set(r, values)
      columns.add(c)
    }
    rowCount += rows.size
    displayedCells += rows.size * columns.size
    if (rowCount > maxRows || displayedCells > maxCells) throw Error("表格超出预览限制。")
    const indices = [...columns].sort((a, b) => a - b)
    sheets.push({
      name,
      columns: indices.map((c) => utils.encode_col(c)),
      rows: [...rows]
        .sort(([a], [b]) => a - b)
        .map(([r, cells]) => ({ label: String(r + 1), cells: indices.map((c) => cells[c] ?? "") })),
    })
  })
  if (!sheets.length) throw Error("没有可预览的工作表。")
  return { sheets }
}

export function parseTable(bytes: Uint8Array, kind: TableKind, encoding = "auto") {
  return kind === "xls" ? legacy(bytes) : delimited(bytes, kind, encoding)
}
