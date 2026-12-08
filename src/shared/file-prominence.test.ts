import { expect, test } from "bun:test"
import { artifactKind, classifyFileProminence, type FileProminence } from "./file-prominence"

test("classifies file names by prominence, including case and name overrides", () => {
  const examples: Record<FileProminence, string[]> = {
    artifact: ["index.html", "Report.PDF", "预算.xlsx", "deck.pptx", "合同.docx", "demo.key"],
    material: ["README.md", "AGENTS.md", "agent.md", "CLAUDE.md", "gemini.MD", "notes.txt", "data.csv", "data.tsv", "photo.png", "demo.mp4", "voice.m4a", "archive.zip", "design.psd"],
    developer: ["LICENSE", "Makefile", "bin/stillon", "package.json", "package-lock.json", "tsconfig.json", "tsconfig.build.json", "vite.config.ts", "bun.lock", "app.tsx", "settings.config.html", "types.d.ts"],
  }
  for (const [tier, names] of Object.entries(examples)) {
    for (const name of names) expect(classifyFileProminence(name)).toBe(tier as FileProminence)
  }
  expect(artifactKind("output/INDEX.HTM")).toBe("web")
  expect(artifactKind("settings.config.html")).toBeUndefined()
})
