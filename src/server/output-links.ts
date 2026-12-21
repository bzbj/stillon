import path from "node:path"
import { fileURLToPath } from "node:url"
import { fromMarkdown } from "mdast-util-from-markdown"
import { parseProjectFilePreviewUrl, parseProjectMarkdownPreviewUrl } from "../shared/project-file-urls"
import { isHiddenTreePath } from "../shared/project-tree"

function relativeLink(href: string, projectId: string, root: string) {
  if (!href || href.startsWith("//") || href.startsWith("~")) return
  const preview = parseProjectFilePreviewUrl(href) ?? parseProjectMarkdownPreviewUrl(href)
  let file: string
  try {
    if (preview) {
      if (preview.projectId !== projectId) return
      file = preview.filePath
    } else if (/^file:/i.test(href)) {
      const url = new URL(href)
      if (url.host) return
      file = fileURLToPath(url)
    } else {
      file = decodeURIComponent(href.split(/[?#]/, 1)[0]!).replace(/\\/g, "/")
      if (/^[a-z][\w+.-]*:/i.test(file) && !path.isAbsolute(file)) return
    }
  } catch { return }
  if (!file || file.includes("\0") || file.startsWith("//") || file.endsWith("/")) return
  const relative = path.relative(root, path.resolve(root, file)).split(path.sep).join("/")
  if (!relative || path.isAbsolute(relative) || isHiddenTreePath(relative) || relative.includes(":")) return
  return relative
}

// Use the Markdown syntax tree so quoted examples in code and unused
// reference definitions cannot become deliveries.
export function outputLinks(text: string, projectId: string, root: string) {
  const paths = new Set<string>()
  if (!text.includes("[") && !text.includes("<file:")) return paths
  const tree = fromMarkdown(text)
  const definitions = new Map<string, string>()
  const refs: string[] = []
  const add = (url: string) => {
    const relative = relativeLink(url, projectId, root)
    if (relative) paths.add(relative)
  }
  const nodes = [...tree.children] as import("mdast").Nodes[]
  for (const node of nodes) {
    if (node.type === "definition" && !definitions.has(node.identifier)) definitions.set(node.identifier, node.url)
    if (node.type === "link" || node.type === "image") add(node.url)
    if (node.type === "linkReference" || node.type === "imageReference") refs.push(node.identifier)
    if ("children" in node) for (const child of node.children) nodes.push(child)
  }
  for (const ref of refs) add(definitions.get(ref) ?? "")
  return paths
}
