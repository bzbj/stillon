import { all, type Archive } from "./officeArchive"

const modes = ["Simple Markup", "All Markup", "No Markup", "Original"] as const
export type ReviewMode = (typeof modes)[number]
export type CommentLayout = "Inline" | "Balloons"

const word = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
function attr(el: Element, key: string) {
  return el.getAttributeNS(word, key) ?? el.getAttribute("w:" + key) ?? ""
}
function byline(el: Element) {
  const author = attr(el, "author") || "Unknown author"
  const date = attr(el, "date")
  return date ? author + " · " + date.replace("T", " ").replace(/Z$/, " UTC") : author
}

type Note = { id: string; author: string; text: string; replies: Note[]; resolved: boolean }
function readNotes(book: Archive) {
  const notes = new Map<string, Note>(),
    paragraphs = new Map<string, Note>()
  if (!book.parts["word/comments.xml"]) return notes
  for (const el of all(book.xml("word/comments.xml"), "comment")) {
    const ps = all(el, "p")
    const note: Note = {
      id: attr(el, "id"),
      author: byline(el),
      text: ps
        .map((p) =>
          all(p, "t")
            .map((t) => t.textContent)
            .join(""),
        )
        .join("\n"),
      replies: [],
      resolved: false,
    }
    notes.set(note.id, note)
    const paraId = ps.at(-1)?.getAttribute("w14:paraId")
    if (paraId) paragraphs.set(paraId, note)
  }
  if (book.parts["word/commentsExtended.xml"]) {
    const parents = new Map<Note, Note>()
    for (const ex of all(book.xml("word/commentsExtended.xml"), "commentEx")) {
      const note = paragraphs.get(ex.getAttribute("w15:paraId") ?? "")
      if (!note) continue
      note.resolved = ["1", "true"].includes(ex.getAttribute("w15:done") ?? "")
      const parent = paragraphs.get(ex.getAttribute("w15:paraIdParent") ?? "")
      if (parent && parent !== note) parents.set(note, parent)
    }
    for (const [note, parent] of parents) {
      let root = parent
      for (let i = 0; i < 32 && parents.has(root); i++) root = parents.get(root)!
      if (!parents.has(root)) {
        root.replies.push(note)
        notes.delete(note.id)
      }
    }
  }
  return notes
}

const edits = new Set([
  "ins",
  "del",
  "moveFrom",
  "moveTo",
  "rPrChange",
  "pPrChange",
  "tblPrChange",
  "trPrChange",
  "tcPrChange",
])
export function reviewIndex(book: Archive, body: Element) {
  const notes = readNotes(book)
  const active = new Set<string>(),
    anchors = new Map<string, Element>()
  const highlighted = new Set<Element>(),
    changed = new Set<Element>()
  let revisions = 0
  for (const el of Array.from(body.getElementsByTagName("*"))) {
    const tag = el.localName
    if (edits.has(tag)) {
      revisions++
      let parent = el.parentElement
      while (parent && parent !== body && parent.localName !== "p") parent = parent.parentElement
      if (parent && parent !== body) changed.add(parent)
    }
    if (tag === "commentRangeStart" || tag === "commentRangeEnd" || tag === "commentReference") {
      const id = attr(el, "id")
      if (!anchors.has(id)) anchors.set(id, el)
      if (tag === "commentRangeStart") active.add(id)
      else active.delete(id)
    }
    if (active.size && (tag === "t" || tag === "delText")) highlighted.add(el)
  }
  const grouped = new Map<Element, Note[]>()
  for (const note of notes.values()) {
    let block = anchors.get(note.id)
    while (block && block.parentElement !== body) block = block.parentElement ?? undefined
    const key = block ?? body
    const list = grouped.get(key) ?? []
    list.push(note)
    grouped.set(key, list)
  }
  return { highlighted, changed, grouped, revisions, count: notes.size }
}
type ReviewIndex = ReturnType<typeof reviewIndex>
export function ReviewToolbar({
  index,
  mode,
  layout,
  setMode,
  setLayout,
}: {
  index: ReviewIndex
  mode: ReviewMode
  layout: CommentLayout
  setMode: (m: ReviewMode) => void
  setLayout: (m: CommentLayout) => void
}) {
  const visible = mode === "Simple Markup" || mode === "All Markup"
  return (
    <div className="flex flex-wrap items-center gap-2 border-b px-3 py-2 text-xs">
      <select
        aria-label="Display for Review"
        className="rounded-md border px-2 py-1"
        value={mode}
        onChange={(e) => setMode(e.target.value as ReviewMode)}
      >
        {modes.map((m) => (
          <option key={m}>{m}</option>
        ))}
      </select>
      <select
        aria-label="Comments"
        className="rounded-md border px-2 py-1 disabled:opacity-50"
        disabled={!visible || !index.count}
        value={layout}
        onChange={(e) => setLayout(e.target.value as CommentLayout)}
      >
        <option>Inline</option>
        <option>Balloons</option>
      </select>
      <span className="opacity-75">
        {index.revisions} {index.revisions === 1 ? "change" : "changes"} · {index.count}{" "}
        {index.count === 1 ? "comment" : "comments"}
      </span>
    </div>
  )
}

export function commentCards(notes: Note[] | undefined, balloons: boolean) {
  if (!notes?.length) return null
  return (
    <aside
      aria-label="Comments"
      data-comments={balloons ? "Balloons" : "Inline"}
      className={
        "space-y-2 pb-3 text-left text-xs leading-relaxed " +
        (balloons ? "float-right clear-right w-2/5" : "clear-both")
      }
    >
      {notes.map((note) => (
        <div
          key={note.id}
          className={
            "rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 " +
            (balloons
              ? "relative before:absolute before:-left-2 before:top-3 before:size-3 before:rotate-45 before:border-b before:border-l before:border-amber-200 before:bg-amber-50"
              : "mt-1 border-l-4")
          }
        >
          {[note, ...note.replies].map((entry, i) => (
            <div key={entry.id} className={i ? "mt-2 border-t border-amber-200 pl-2 pt-2" : ""}>
              <div className="font-semibold text-amber-900">
                {i ? "Reply · " : ""}
                {entry.author}
                {entry.resolved ? " · Resolved" : ""}
              </div>
              <div className="whitespace-pre-wrap">{entry.text}</div>
            </div>
          ))}
        </div>
      ))}
    </aside>
  )
}

export function revisionTitle(node: Element) {
  const name: Record<string, string> = { ins: "Inserted", del: "Deleted", moveTo: "Moved to", moveFrom: "Moved from" }
  return (name[node.localName] ?? "Formatting changed") + " · " + byline(node)
}
