import { expect, test } from "bun:test"
import { strToU8, zipSync } from "fflate"
import { officeArchive } from "./officeArchive"

test("preview limits archive parts to the active document and excludes macros", () => {
  const content = strToU8("<document/>")
  const archive = officeArchive(zipSync({
    "word/document.xml": content,
    "word/vbaProject.bin": content,
    "word/media/vector.svg": content,
    "xl/workbook.xml": content,
    "word/_rels/document.xml.rels": content,
  }), "word")
  expect(Object.keys(archive.parts).sort()).toEqual(["word/_rels/document.xml.rels", "word/document.xml"])
})

test("malformed, oversized and DTD-bearing parts fail closed before DOM rendering", () => {
  expect(() => officeArchive(new Uint8Array(3), "word")).toThrow()
  const large = zipSync({ "xl/sharedStrings.xml": new Uint8Array(12 * 1024 * 1024 + 1) }, { level: 1 })
  expect(() => officeArchive(large, "xl")).toThrow("too large")
  const archive = officeArchive(zipSync({ "word/document.xml": strToU8("<!DOCTYPE x><x/>") }), "word")
  expect(() => archive.xml("word/document.xml")).toThrow("Unsupported XML")
  expect(() => archive.xml("word/missing.xml")).toThrow("Missing document section")
})
