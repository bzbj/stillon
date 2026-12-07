const artifactKinds = {
  html: "web", htm: "web", pdf: "pdf",
  doc: "word", docx: "word", rtf: "word", odt: "word", pages: "word",
  xls: "excel", xlsx: "excel", ods: "excel", numbers: "excel",
  ppt: "slides", pptx: "slides", odp: "slides", key: "slides",
} as const

export type ArtifactKind = typeof artifactKinds[keyof typeof artifactKinds]
export type FileProminence = "artifact" | "material" | "developer"

export const ARTIFACT_EXTENSIONS = Object.keys(artifactKinds)
const developerExtensions = new Set([
  "c", "cc", "cfg", "conf", "cpp", "cs", "css", "diff", "env", "go", "graphql", "h",
  "hpp", "ini", "java", "js", "json", "jsonc", "jsx", "kt", "lock", "log", "lua", "map",
  "mjs", "cjs", "patch", "php", "pl", "properties", "ps1", "py", "rb", "rs", "scss",
  "sh", "sql", "svelte", "swift", "toml", "ts", "tsx", "vue", "xml", "yaml", "yml", "zsh",
])
const developerName = /^(?:agents\.md|claude\.md|gemini\.md|package(?:-lock)?\.json|tsconfig.*\.json)$|\.config\./i

function basename(name: string) {
  return (name.split(/[\\/]/).pop() ?? "").toLowerCase()
}

export function artifactKind(name: string): ArtifactKind | undefined {
  const base = basename(name)
  const dot = base.lastIndexOf(".")
  const extension = base.slice(dot + 1)
  if (dot <= 0 || developerName.test(base) || !Object.hasOwn(artifactKinds, extension)) return undefined
  return artifactKinds[extension as keyof typeof artifactKinds]
}

export function classifyFileProminence(name: string): FileProminence {
  const base = basename(name)
  const dot = base.lastIndexOf(".")
  if (developerName.test(base) || dot <= 0 || dot === base.length - 1 || developerExtensions.has(base.slice(dot + 1))) return "developer"
  return artifactKind(base) ? "artifact" : "material"
}
