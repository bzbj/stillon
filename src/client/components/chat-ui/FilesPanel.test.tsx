import { expect, test } from "bun:test"
import { existsSync } from "node:fs"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { chromium } from "playwright"
import type { ProjectTreeEntry } from "../../../shared/project-tree"

const chromiumInstalled = existsSync(chromium.executablePath())
const modulePath = (relative: string) => JSON.stringify(path.resolve(import.meta.dir, relative))
const file = (name: string, previewable = false): ProjectTreeEntry => ({ name, kind: "file", size: 4, mtimeMs: 0, previewable })
const folder = (name: string): ProjectTreeEntry => ({ ...file(name), kind: "directory" })

test.skipIf(!chromiumInstalled)("Files navigates, refreshes, persists and applies file actions for each entry", async () => {
  const temp = await mkdtemp(path.join(tmpdir(), "stillon-files-panel-"))
  const entry = path.join(temp, "fixture.ts")
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined
  let server: ReturnType<typeof Bun.serve> | undefined
  try {
    await writeFile(entry, `
      import { createElement, useState } from ${JSON.stringify(import.meta.resolve("react").replace(/^file:\/\//, ""))}
      import { createRoot } from ${JSON.stringify(import.meta.resolve("react-dom/client").replace(/^file:\/\//, ""))}
      import { FilesPanel } from ${modulePath("./FilesPanel")}
      import { openWorkspaceFile } from ${modulePath("../ResourceLink")}
      import { setConnectFilesScope, useRightSidebarStore } from ${modulePath("../../stores/rightSidebarStore")}
      import { buildProjectRenderablePreviewUrl } from ${modulePath("../../../shared/project-file-urls")}
      const projectId = "workspace"
      setConnectFilesScope("fixture-session")
      const store = useRightSidebarStore.getState()
      window.filesStore = useRightSidebarStore
      if (!store.projects[projectId]?.rightPanel) {
        store.togglePanel(projectId, "files")
        store.setFileExpanded(projectId, "gone", true)
      }
      function Fixture() {
        const [running, setRunning] = useState(true)
        const panel = useRightSidebarStore(state => state.projects[projectId]?.rightPanel)
        const address = useRightSidebarStore(state => state.projectBrowser[projectId]?.address)
        window.finishTurn = () => setRunning(false)
        return panel === "files" ? createElement(FilesPanel, {
          projectId, projectTitle: "Example workspace", running, conversationId: "chat",
          onClose: () => store.hidePanel(projectId),
          onOpenFile: (path, previewable) => openWorkspaceFile(buildProjectRenderablePreviewUrl(projectId, path), previewable, projectId, address => {
            store.navigateBrowser(projectId, address)
            store.togglePanel(projectId, "browser")
          }),
        }) : createElement("output", { "aria-label": "Browser address" }, address)
      }
      createRoot(document.getElementById("root")).render(createElement(Fixture))
    `)
    const build = await Bun.build({ entrypoints: [entry], target: "browser" })
    if (!build.success || !build.outputs[0]) throw new Error(build.logs.join("\n"))
    const bundle = build.outputs[0]
    server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: req =>
      new URL(req.url).pathname === "/fixture.js" ? new Response(bundle) :
        new Response('<div id="root"></div><script type="module" src="/fixture.js"></script>', { headers: { "Content-Type": "text/html" } }) })
    const port = server.port
    browser = await chromium.launch({ headless: true, channel: "chromium" })
    for (const local of [true, false]) {
      const context = await browser.newContext({ acceptDownloads: true })
      const page = await context.newPage()
      page.setDefaultTimeout(4000)
      const directories: string[] = []
      let updated = false
      let showOutputs = false
      const outputItems = [
        { ...file("index.html", true), path: "output/report/index.html", kind: "web" },
        ...Array.from({ length: 6 }, (_, index) => ({ ...file(`report${index}.pdf`), path: `report${index}.pdf`, kind: "pdf" })),
      ]
      await page.route("**/api/projects/*/artifacts?*", route => {
        return route.fulfill({ json: { items: showOutputs ? outputItems : [], partial: false } })
      })
      let rootFails = true
      await page.route("**/api/projects/*/tree?*", async route => {
        const directory = new URL(route.request().url()).searchParams.get("path") ?? ""
        directories.push(directory)
        if (directory === "gone") return route.fulfill({ status: 404 })
        if (!directory && rootFails) {
          rootFails = false
          return route.fulfill({ status: 503 })
        }
        return route.fulfill({ json: {
          path: directory, truncated: !directory, entries: directory === "src"
            ? [file("readme.md", true), file("app.ts", true)]
            : directory === "output" ? [folder("report")]
            : directory === "output/report" ? [file("index.html", true)]
            : [folder("src"), folder("output"), file("report.pdf"), ...(updated ? [file("new.txt", true)] : [])],
        } })
      })
      await page.route("**/api/link-capabilities", route => route.fulfill({ json: { local, isMac: true, filePreviewProtocol: 1 } }))
      await page.route("**/api/preview-targets", route => route.fulfill({ json: { url: "/preview/test" } }))
      await page.route("**/api/preview-targets/test/action", route => route.fulfill({ json: { ok: true } }))
      await page.route("**/api/preview-targets/test/content?download=1", route => route.fulfill({
        body: Buffer.from([0, 255, 42]), headers: { "Content-Disposition": "attachment; filename*=UTF-8''report.pdf" },
      }))

      await page.goto(`http://${local ? "127.0.0.1" : "h-00000000000000000000000000000000.localhost"}:${port}`)
      await page.getByRole("button", { name: "Retry" }).click()
      await page.getByText("Showing first 2000 items").waitFor()
      await page.waitForFunction(() => !(window as any).filesStore.getState().projectFiles.workspace.expanded.includes("gone"))
      expect(directories).not.toContain("src")

      const src = page.getByRole("treeitem", { name: "src", exact: true })
      await src.focus()
      await page.keyboard.press("ArrowRight")
      const readme = page.getByRole("treeitem", { name: "readme.md" })
      await readme.waitFor()
      expect(await readme.locator("span.truncate").getAttribute("class")).toContain("text-foreground/85")
      expect(await page.getByRole("treeitem", { name: "app.ts" }).locator("span.truncate").getAttribute("class")).toContain("text-muted-foreground")
      expect(await page.getByRole("treeitem", { name: "report.pdf" }).locator("span.truncate").getAttribute("class")).toContain("font-medium")
      expect(await src.getAttribute("aria-expanded")).toBe("true")
      await page.keyboard.press("ArrowRight")
      expect(await readme.evaluate(node => node === document.activeElement)).toBe(true)
      await page.keyboard.press("ArrowLeft")
      expect(await src.evaluate(node => node === document.activeElement)).toBe(true)
      await page.keyboard.press("ArrowDown")
      expect(await readme.evaluate(node => node === document.activeElement)).toBe(true)
      await page.keyboard.press("Shift+F10")
      await page.getByRole("menuitem", { name: "Copy relative path" }).waitFor()
      expect(await page.getByRole("menuitem", { name: "Download" }).count()).toBe(local ? 0 : 1)
      expect(await page.getByRole("menuitem", { name: "Show in Finder" }).count()).toBe(local ? 1 : 0)
      await page.keyboard.press("Escape")

      await page.getByRole("status", { name: "Loading outputs" }).waitFor({ state: "hidden" })
      const outputs = page.getByRole("region", { name: "Workspace outputs" })
      expect(await outputs.count()).toBe(0)
      showOutputs = true
      await page.getByRole("button", { name: "Refresh files" }).click()
      const reportOutput = outputs.getByRole("button", { name: "report", exact: true })
      await reportOutput.waitFor()
      expect(await outputs.getByRole("listitem").count()).toBe(6)
      await outputs.getByRole("button", { name: "Show all (7)" }).click()
      expect(await outputs.getByRole("listitem").count()).toBe(7)
      await reportOutput.click({ button: "right" })
      await page.getByRole("menuitem", { name: "Show in tree" }).click()
      const indexRow = page.getByRole("treeitem", { name: "index.html" })
      await page.waitForFunction(() => document.activeElement?.getAttribute("title") === "index.html")
      expect(await indexRow.getAttribute("aria-selected")).toBe("true")
      const toggleOutputs = outputs.getByRole("button", { name: /Outputs/ })
      await toggleOutputs.click()
      await page.reload()
      await toggleOutputs.waitFor()
      expect(await toggleOutputs.getAttribute("aria-expanded")).toBe("false")
      await readme.waitFor()
      updated = true
      const nextScan = page.waitForResponse("**/api/projects/*/artifacts?*")
      await page.evaluate(() => (window as any).finishTurn())
      await page.getByRole("treeitem", { name: "new.txt" }).waitFor()
      await nextScan

      const report = page.getByRole("treeitem", { name: "report.pdf" })
      if (local) {
        const opened = page.waitForRequest("**/api/preview-targets/test/action")
        await report.click()
        expect((await opened).postDataJSON()).toEqual({ action: "open_default" })
      } else {
        const downloading = page.waitForEvent("download")
        await report.click()
        const download = await downloading
        expect(download.suggestedFilename()).toBe("report.pdf")
        expect(await readFile((await download.path())!)).toEqual(Buffer.from([0, 255, 42]))
      }
      await toggleOutputs.click()
      await reportOutput.click()
      await page.getByLabel("Browser address").waitFor()
      expect(await page.getByLabel("Browser address").textContent()).toBe("/api/projects/workspace/preview/output/report/index.html")
      await context.close()
    }
  } finally {
    await browser?.close()
    await server?.stop(true)
    await rm(temp, { recursive: true, force: true })
  }
}, 20_000)
