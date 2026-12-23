import { unzipSync } from "fflate"

// Only read parts used by the preview. Relationship targets never become network URLs.
export function officeArchive(bytes: Uint8Array, root: string) {
  let remaining = 32 * 1024 * 1024,
    count = 0
  const parts = unzipSync(bytes, {
    filter(entry) {
      if (++count > 4096) throw Error("Too many archive entries.")
      if (!entry.name.startsWith(root + "/") || !/^[\w./ -]+\.(xml|rels|png|jpe?g)$/i.test(entry.name)) return false
      remaining -= entry.originalSize
      if (remaining < 0 || entry.originalSize > 12 * 1024 * 1024) throw Error("Document too large for preview.")
      return true
    },
  })
  function xml(path: string) {
    const part = parts[path]
    if (!part) throw Error("Missing document section.")
    const source = new TextDecoder().decode(part)
    if (/<!DOCTYPE/i.test(source) || source.split("<", 200001).length > 200000) throw Error("Unsupported XML.")
    const doc = new DOMParser().parseFromString(source, "application/xml")
    if (doc.querySelector("parsererror")) throw Error("Invalid document.")
    return doc
  }
  function relationships(path: string) {
    const file = path.replace(/([^/]+)$/, "_rels/$1.rels")
    const targets = new Map<string, string>()
    if (parts[file])
      for (const rel of all(xml(file), "Relationship")) {
        const target = rel.getAttribute("Target") ?? ""
        if (rel.getAttribute("TargetMode") === "External" || !/^[\w./ -]+$/.test(target)) continue
        const resolved = new URL(target, "https://archive.invalid/" + path).pathname.slice(1)
        if (Object.hasOwn(parts, resolved)) targets.set(rel.getAttribute("Id")!, resolved)
      }
    return targets
  }
  return { parts, xml, relationships }
}

export type Archive = ReturnType<typeof officeArchive>
export function all(node: Document | Element, tag: string) {
  return Array.from(node.getElementsByTagNameNS("*", tag))
}
export function first(node: Document | Element, tag: string) {
  return node.getElementsByTagNameNS("*", tag)[0]
}
export function relationshipId(node: Element) {
  return (
    node.getAttribute("r:id") ??
    node.getAttributeNS("http://schemas.openxmlformats.org/officeDocument/2006/relationships", "id") ??
    ""
  )
}
