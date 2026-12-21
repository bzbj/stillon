import { expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"
import { WorkspaceMention } from "./WorkspaceMention"

const target = { workspaceId: "w", name: "liukai", machine: "This computer" }

test("the workspace leads and the computer has a separate icon and label", () => {
  const html = renderToStaticMarkup(<WorkspaceMention target={target} disabled={false} onRemove={() => {}} />)
  expect(html).toContain('aria-label="Remove destination @liukai · This computer"')
  expect(html).toContain("lucide-monitor")
  expect(html).toContain(">@liukai<")
  expect(html.indexOf(">@liukai<")).toBeLessThan(html.indexOf("<svg"))
  expect(html.indexOf("<svg")).toBeLessThan(html.indexOf(">This computer<"))
  expect(html).not.toContain("<small")
  expect(html).not.toContain("Text only")
})

test("long duplicate names stay accessible and removal is disabled during dispatch", () => {
  const remote = { ...target, name: "研发".repeat(40), machine: "MacBook".repeat(12), disambiguator: "host-2" }
  const html = renderToStaticMarkup(<WorkspaceMention target={remote} disabled onRemove={() => {}} />)
  const label = `@${remote.name} · ${remote.machine} · host-2`
  expect(html).toContain(`aria-label="Remove destination ${label}"`)
  expect(html).toContain(`title="${label}`)
  expect(html).toContain("disabled=")
})
