import { expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"
import { WorkspaceMention } from "./WorkspaceMention"

const target = { name: "Finance", machine: "Office Mac", requestId: "active" }
const noop = () => {}

test("the label names the selected collaborator and has a single disconnect action", () => {
  const html = renderToStaticMarkup(<WorkspaceMention target={target} disabled={false} onRemove={noop} />)
  expect(html).toContain(">Collaborate with<")
  expect(html).toContain(">Finance<")
  expect(html).toContain("Disconnect Finance · Office Mac")
  expect(html.match(/<button/g)).toHaveLength(1)
  expect(html).not.toContain("disabled=")
  expect(html).not.toContain("on send")
})

test("long names are distinguished and rendered as text", () => {
  const remote = { ...target, name: "Finance".repeat(40), disambiguator: "host-2", description: "<b>Click</b>" }
  const html = renderToStaticMarkup(<WorkspaceMention target={remote} disabled onRemove={noop} />)
  expect(html).toContain([remote.name, remote.machine, remote.disambiguator].join(" · "))
  expect(html).toContain("disabled=")
  expect(html).not.toContain("<b>Click</b>")
})
