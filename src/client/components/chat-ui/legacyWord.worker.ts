import { parseMsDoc, renderMsDoc } from "@file-viewer/doc"
// The public renderer omits the annotation story. Keep these internal readers
// together, pinned to the same MS-DOC implementation as the body parser.
// @ts-expect-error Internal module has no declaration.
import { parseCFB } from "../../../../node_modules/@file-viewer/doc/dist/core/cfb.js"
// @ts-expect-error Internal module has no declaration.
import { parseFib } from "../../../../node_modules/@file-viewer/doc/dist/msdoc/fib.js"
// @ts-expect-error Internal module has no declaration.
import { parseClx, buildPieceTextCache } from "../../../../node_modules/@file-viewer/doc/dist/msdoc/clx.js"

function comments(bytes: Uint8Array) {
  const cfb = parseCFB(bytes),
    word = cfb.getStream("/WordDocument")
  const { base, fibRgLw: len, fibRgFcLcb: fields } = parseFib(word)
  if (!len.ccpAtn) return []
  const table = cfb.getStream(base.fWhichTblStm ? "/1Table" : "/0Table")
  const start = len.ccpText + len.ccpFtn + len.ccpHdd + len.ccpMcr
  const text: string = buildPieceTextCache(word, parseClx(table, fields)).join("")
  const story = text.slice(start, start + len.ccpAtn)
  // PlcfandTxt ends with the trailing story paragraph and a sentinel.
  const offsets = new DataView(table.buffer, table.byteOffset + fields.fcPlcfandTxt, fields.lcbPlcfandTxt)
  const count = offsets.byteLength / 4 - 2
  if (!Number.isInteger(count) || count < 1 || count > 10000) throw Error()
  const notes: string[] = []
  for (let i = 0; i < count; i++) {
    const from = offsets.getUint32(i * 4, true),
      to = offsets.getUint32(i * 4 + 4, true)
    if (to < from || to > story.length) throw Error()
    notes.push(
      story
        .slice(from, to)
        .replace(/[\u0000-\u0008\u0013-\u0015]/g, "")
        .trim(),
    )
  }
  return notes
}

self.onmessage = ({ data: bytes }) => {
  try {
    const parsed = parseMsDoc(bytes, { maxPictureBytes: 8 * 1024 * 1024 })
    const { html, css } = renderMsDoc(parsed, {
      reviewMode: "all",
      externalLinkPolicy: "block",
      externalResourcePolicy: "block",
    })
    let notes: string[] | null = null
    try {
      notes = comments(bytes)
    } catch {
      /* An unsupported annotation stream must not hide readable body text. */
    }
    self.postMessage({ html, css, notes })
  } catch {
    self.postMessage(null)
  }
}
