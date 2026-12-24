import { expect, test } from "bun:test"
import { parseTable } from "./tableData"

const bytes = (s: string) => new TextEncoder().encode(s)
const sample = (extension: string) => Bun.file("test-fixtures/preview-files/sample." + extension).bytes()

test("CSV preserves escaped quotes, embedded newlines, empty fields and formula-like text", () => {
  const data = parseTable(bytes('\uFEFFa,b,c,d\r\n"one, two","a""b\r\nc",,=2+2\r\n'), "csv")
  expect(data.sheets[0].rows).toEqual([
    { label: "1", cells: ["a", "b", "c", "d"] },
    { label: "2", cells: ["one, two", 'a"b\r\nc', "", "=2+2"] },
  ])
  expect(parseTable(bytes("sep=;\nx;01"), "csv").sheets[0].rows[0].cells).toEqual(["x", "01"])
})

test("Chinese GBK CSV, UTF-16 TSV and UTF-8 TSV retain leading zeros", async () => {
  const csv = parseTable(await sample("csv"), "csv")
  expect(csv.encoding).toBe("gb18030")
  expect(csv.sheets[0].rows[1].cells).toEqual(["中文,示例", "00123"])
  const tsv = parseTable(await sample("tsv"), "tsv")
  expect(tsv.sheets[0].rows[1].cells).toEqual(["中文制表符", "00123"])
  const utf16 = parseTable(Buffer.from("\uFEFF甲\t乙\t\n", "utf16le"), "tsv")
  expect(utf16.sheets[0].rows[0].cells).toEqual(["甲", "乙", ""])
})

test("legacy BIFF8 displays formatted cells and sparse sheet coordinates", async () => {
  const { sheets } = parseTable(await sample("xls"), "xls")
  expect(sheets.map((s) => s.name)).toEqual(["汇总", "明细"])
  expect(sheets[0].rows[1].cells[2]).toBe("25.0%")
  expect(sheets[1]).toEqual({ name: "明细", columns: ["B"], rows: [{ label: "5", cells: ["5"] }] })
})

test("reject invalid workbook, malformed CSV and oversized TSV", () => {
  expect(() => parseTable(bytes("<html>"), "xls")).toThrow()
  expect(() => parseTable(bytes('"unclosed'), "csv")).toThrow()
  expect(() => parseTable(bytes("a\t".repeat(2048)), "tsv")).toThrow()
})

test("TSV with mixed record separators keeps quoted CRLF and escaped quotes", () => {
  const sheet = parseTable(bytes('a\tb\r\nc\t"d""e\r\nf"\ng\t001\n'), "tsv").sheets[0]
  expect(sheet.rows.map(row => row.cells)).toEqual([["a", "b"], ["c", 'd"e\r\nf'], ["g", "001"]])
})
