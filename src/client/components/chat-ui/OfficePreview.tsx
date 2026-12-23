import { Component, lazy, useEffect, useMemo, useState, type ReactNode } from "react"
import { first, officeArchive, type Archive } from "./officeArchive"
import TablePreview from "./TablePreview"
import type { TableKind } from "./tableData"
import {
  reviewIndex,
  ReviewToolbar,
  commentCards,
  revisionTitle,
  type ReviewMode,
  type CommentLayout,
} from "./WordReview"
import SheetPreview from "./SheetPreview"

const LegacyWord = lazy(() => import("./LegacyWord"))
const SlidePreview = lazy(() => import("./SlidePreview"))
const PdfPreview = lazy(() => import("./PdfPreview"))
const unavailable = (
  <p role="alert" className="p-6 text-sm">
    无法预览。文件可能加密、损坏或超出预览限制。请从文件菜单打开或下载原件。
  </p>
)
class PreviewBoundary extends Component<{ children: ReactNode }> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  render() {
    return this.state.failed ? unavailable : this.props.children
  }
}

type Kind = TableKind | "doc" | "docx" | "xlsx" | "pptx" | "pdf"
export default function OfficePreview({ src, kind, zoom }: { src: string; kind: Kind; zoom: number }) {
  const [data, setData] = useState<Uint8Array | null>()
  useEffect(() => {
    const controller = new AbortController()
    void fetch(src, { signal: controller.signal, cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw Error()
        const bytes = new Uint8Array(await response.arrayBuffer())
        if (!controller.signal.aborted) setData(bytes)
      })
      .catch(() => {
        if (!controller.signal.aborted) setData(null)
      })
    return () => controller.abort()
  }, [src])
  if (data === null) return unavailable
  if (!data)
    return (
      <p role="status" className="p-6">
        正在加载预览…
      </p>
    )
  return (
    <PreviewBoundary>
      {kind === "csv" || kind === "tsv" || kind === "xls" ? (
        <TablePreview kind={kind} data={data} zoom={zoom} />
      ) : kind === "doc" ? (
        <LegacyWord data={data} zoom={zoom}/>
      ) : kind === "pptx" ? (
        <SlidePreview data={data} zoom={zoom} />
      ) : kind === "pdf" ? (
        <PdfPreview data={data} zoom={zoom} />
      ) : (
        <DocumentView kind={kind} data={data} zoom={zoom} />
      )}
    </PreviewBoundary>
  )
}

function DocumentView({ kind, data, zoom }: { kind: "docx" | "xlsx"; data: Uint8Array; zoom: number }) {
  const book = useMemo(() => officeArchive(data, { docx: "word", xlsx: "xl" }[kind]), [kind, data])
  return (
    <div className="flex h-full flex-col" data-office-preview={kind}>
      <div className="border-b px-4 py-2 text-xs opacity-75">
        {kind === "docx"
          ? "Read-only · Simplified layout and formatting"
          : "只读 · 显示已保存的值，公式未重算，省略空列及图表"}
      </div>
      <div className="min-h-0 flex-1">
        {kind === "xlsx" ? <SheetPreview book={book} zoom={zoom} /> : <WordPages book={book} zoom={zoom} />}
      </div>
    </div>
  )
}

function WordPages({ book, zoom }: { book: Archive; zoom: number }) {
  const [mode, setMode] = useState<ReviewMode>("All Markup")
  const [layout, setLayout] = useState<CommentLayout>("Inline")
  const model = useMemo(() => {
    const path = "word/document.xml",
      doc = book.xml(path),
      root = first(doc, "body")
    if (!root || doc.getElementsByTagName("*").length > 80000) throw Error()
    return { root, links: book.relationships(path), index: reviewIndex(book, root) }
  }, [book])
  const index = model.index
  const balloons = Boolean(index?.count && layout === "Balloons" && (mode === "All Markup" || mode === "Simple Markup"))
  const content = useMemo(() => renderPage(book, model, mode, balloons), [book, model, mode, balloons])
  return (
    <div className="flex h-full flex-col">
      {index && (index.revisions > 0 || index.count > 0) && (
        <ReviewToolbar index={index} mode={mode} layout={layout} setMode={setMode} setLayout={setLayout} />
      )}
      <div className="min-h-0 flex-1 overflow-auto bg-slate-100 p-3">
        <article
          style={{ zoom, minWidth: balloons ? "24rem" : undefined }}
          className="mx-auto flow-root min-w-72 max-w-3xl break-words bg-white p-6 text-[15px] leading-relaxed text-slate-900 shadow-sm"
        >
          {content}
        </article>
      </div>
    </div>
  )
}

function EmbeddedPicture({ bytes, png }: { bytes: Uint8Array; png: boolean }) {
  const [src, setSrc] = useState<string>()
  useEffect(() => {
    const url = URL.createObjectURL(new Blob([bytes.slice()], { type: png ? "image/png" : "image/jpeg" }))
    setSrc(url)
    return () => URL.revokeObjectURL(url)
  }, [bytes, png])
  return <img src={src} loading="lazy" className="my-2 max-w-full" alt="文档图片" />
}

// Whitelist visual elements. No document HTML, CSS, commands or external links.
function renderPage(
  book: Archive,
  { root, links, index }: { root: Element; links: Map<string, string>; index?: ReturnType<typeof reviewIndex> },
  mode: ReviewMode,
  balloons: boolean,
) {
  const markup = mode === "All Markup" || mode === "Simple Markup"
  function render(node: Element, key: number, depth: number): ReactNode {
    if (depth > 48) throw Error()
    const children = () => Array.from(node.children, (child, i) => render(child, i, depth + 1))
    switch (node.localName) {
      case "t":
      case "delText":
        return markup && index?.highlighted.has(node) ? (
          <mark key={key} className="bg-amber-100 text-inherit">
            {node.textContent}
          </mark>
        ) : (
          node.textContent
        )
      case "ins":
      case "moveTo":
      case "moveFrom":
      case "del": {
        const removed = node.localName === "del" || node.localName === "moveFrom"
        if (mode !== "All Markup") return removed === (mode === "Original") ? children() : null
        return removed ? (
          <del key={key} title={revisionTitle(node)} className="mr-1 bg-rose-50 text-rose-700 line-through">
            {children()}
          </del>
        ) : (
          <ins
            key={key}
            title={revisionTitle(node)}
            className="bg-emerald-50 text-emerald-800 underline underline-offset-2"
          >
            {children()}
          </ins>
        )
      }
      case "br":
        return <br key={key} />
      case "tab":
        return "\t"
      case "instrText":
      case "fallback":
      case "Fallback":
        return null
      case "blip": {
        const image = links.get(node.getAttribute("r:embed") ?? "")
        return image && /\.(png|jpe?g)$/i.test(image) ? (
          <EmbeddedPicture key={key} bytes={book.parts[image]} png={/png$/i.test(image)} />
        ) : null
      }
      case "tbl":
        return (
          <div key={key} className="my-3 overflow-auto">
            <table className="w-full border-collapse">
              <tbody>{children()}</tbody>
            </table>
          </div>
        )
      case "tr": {
        const props = Array.from(node.children).find((c) => c.localName === "trPr")
        const edit = props && Array.from(props.children).find((c) => c.localName === "ins" || c.localName === "del")
        if (edit && mode !== "All Markup" && (edit.localName === "del") !== (mode === "Original")) return null
        const style =
          mode === "Simple Markup"
            ? "border-l-2 border-rose-600"
            : edit?.localName === "del"
              ? "bg-rose-50 line-through"
              : "bg-emerald-50 underline"
        return (
          <tr
            key={key}
            className={edit && markup ? style : undefined}
            title={edit && markup ? revisionTitle(edit) : undefined}
          >
            {children()}
          </tr>
        )
      }
      case "tc":
        return (
          <td key={key} className="border border-slate-300 p-2 align-top">
            {children()}
          </td>
        )
      case "p": {
        const style = first(node, "pStyle")?.getAttribute("w:val") ?? ""
        const heading = /heading|title|标题/i.test(style)
        const center = first(node, "jc")?.getAttribute("w:val") === "center"
        return (
          <div
            key={key}
            data-change-bar={index?.changed.has(node) && mode === "Simple Markup" ? true : undefined}
            className={
              "min-h-3 whitespace-pre-wrap " +
              (index?.changed.has(node) && mode === "Simple Markup" ? "border-l-2 border-rose-600 pl-3 " : "") +
              (heading ? "mb-3 mt-2 text-xl font-semibold" : "mb-1") +
              (center ? " text-center" : "")
            }
          >
            {first(node, "numPr") && "• "}
            {children()}
          </div>
        )
      }
      case "r": {
        const current = first(node, "rPr")
        const change = current && first(current, "rPrChange")
        const props = change && mode === "Original" ? first(change, "rPr") : current
        const enabled = (tag: string) =>
          Array.from(props?.children ?? []).some(
            (c) => c.localName === tag && !["0", "false", "off"].includes(c.getAttribute("w:val") ?? ""),
          )
        return (
          <span
            key={key}
            title={change && mode === "All Markup" ? revisionTitle(change) : undefined}
            className={change && mode === "All Markup" ? "border-b border-dotted border-blue-600" : undefined}
            style={{
              fontWeight: enabled("b") || props?.getAttribute("b") === "1" ? 700 : undefined,
              fontStyle: enabled("i") ? "italic" : undefined,
            }}
          >
            {children()}
          </span>
        )
      }
      default:
        return node.localName.endsWith("Pr") ? null : children()
    }
  }
  if (!index || !markup || !index.count) return render(root, 0, 0)
  return (
    <>
      {Array.from(root.children, (block, i) => (
        <div key={i}>
          {balloons && commentCards(index.grouped.get(block), true)}
          <div className={balloons ? "mr-[45%]" : undefined}>{render(block, 0, 1)}</div>
          {!balloons && commentCards(index.grouped.get(block), false)}
        </div>
      ))}
      {commentCards(index.grouped.get(root), false)}
    </>
  )
}
