import assert from "node:assert/strict"
import react from "@vitejs/plugin-react"
import { chromium, type Browser, type Page } from "playwright"
import { createServer } from "vite"

// No real service, provider, credentials or external update feed. In particular
// do not load the normal dev server's proxy to a running StillOn host.
const server = await createServer({
  configFile: false, plugins: [react()], resolve: { dedupe: ["react", "react-dom"] },
  cacheDir: "node_modules/.vite-web-ui-fixture", optimizeDeps: { entries: ["scripts/test-fixtures/web-ui/index.html"] },
  server: { host: "127.0.0.1", port: 0 },
})
let browser: Browser | undefined
try {
  await server.listen()
  const origin = new URL(server.resolvedUrls!.local[0]).origin
  browser = await chromium.launch()
  for (const width of [390, 1200]) {
    const page: Page = await browser.newPage({ viewport: { width, height: 820 } })
    page.setDefaultTimeout(10_000)
    const checks: string[] = []
    const errors: string[] = []
    page.on("pageerror", error => errors.push(error.message))
    const pending = Promise.withResolvers<void>()
    await page.route("**/*", async route => {
      const request = route.request(), url = new URL(request.url())
      if (url.origin !== origin) return route.abort()
      if (!url.pathname.startsWith("/api/")) return route.continue()
      checks.push(`${request.method()} ${url.pathname}${url.search} ${request.postData()}`)
      if (checks.length === 1) return route.fulfill({ status: 503 })
      await pending.promise
      return route.fulfill({ json: { enabled: true, id: "fixture.1", bundled: false } })
    })
    await page.goto(origin + "/scripts/test-fixtures/web-ui/index.html")
    const box = page.locator("textarea")
    const button = (name: string) => page.getByRole("button", { name, exact: true })
    const commands = () => page.evaluate(() => (window as Window & { commands?: string[] }).commands)
    await box.fill("拉取代码热更新")
    assert.equal(await button("Steer").count(), 0)
    assert.equal(await button("Queue").count(), 0)
    await button("检查界面更新").dblclick({ delay: 35 })
    await button("重试").click()
    await box.fill("Draft during download")
    pending.resolve()
    const open = page.getByRole("link", { name: "打开新版" })
    assert.equal(await open.getAttribute("target"), "_blank")
    assert.equal(await box.inputValue(), "Draft during download")
    assert.deepEqual(checks, ["POST /api/web-ui/check {}", "POST /api/web-ui/check {}"])
    assert.deepEqual(await commands(), [])
    await button("稍后").click()
    await box.fill("Explain “拉取代码热更新”")
    await button("Steer").click()
    await button("Stop generating").click()
    assert.deepEqual(await commands(), ["steer Explain “拉取代码热更新”", "stop"])
    assert.deepEqual(errors, [])
    await page.close()
    console.log(`PASS ${width}px active composer, double tap, retry, draft, independent follow-up and stop`)
  }
} finally {
  await browser?.close()
  await server.close()
}
