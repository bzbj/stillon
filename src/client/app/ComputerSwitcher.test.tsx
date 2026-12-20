import { expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"
import type { SharedWorkspaceEntry } from "../../shared/connect"
import { sharedChoices, SwitcherView } from "./ComputerSwitcher"

const entry: SharedWorkspaceEntry = {
  id: "a", hostId: "host-a", machineName: "Private Mac", workspaceId: "design",
  workspaceName: "Design", name: "Private Mac - Design", accepted: true, online: true,
  url: "https://w-a.example.com", invitationUrl: "https://example.com/invite",
}
const other = { ...entry, id: "b", hostId: "host-b", machineName: "Office PC", workspaceName: "Research", url: "https://w-b.example.com" }
const personal = { name: "Personal", online: true, current: false, url: "https://h-c.example.com" }
function trigger(entries: SharedWorkspaceEntry[], hosts: typeof personal[] | null = [], guest = true) {
  return renderToStaticMarkup(<SwitcherView guest={guest} href="/_connect/computers" open={false} onOpenChange={() => {}}
    data={{ hosts, shares: sharedChoices(entries, entry.url) }} />)
}

test("single-share guests return to the portal without listing pending invitations", () => {
  const html = trigger([entry, { ...other, accepted: false }])
  expect(html).not.toContain("<button")
  expect(html).toContain("Shared with me")
  expect(html).not.toContain("rounded-full")
})

test("accepted shares show their computer even for unique names and offline destinations", () => {
  const entries = [entry, { ...other, online: false }, { ...entry, accepted: false }]
  expect(sharedChoices(entries, entry.url)).toEqual([
    { name: "Design", machineName: "Private Mac", url: entry.url, online: true, current: true },
    { name: "Research", machineName: "Office PC", url: other.url, online: false, current: false },
  ])
  const html = trigger(entries)
  expect(html).toContain("Shared with me")
  expect(html).not.toContain("Office PC")
})

test("a personal destination preserves the return path when visiting a share", () => {
  expect(trigger([entry], [personal])).toContain("/_connect/computers#shared-workspaces")
  const html = trigger([], [], false)
  expect(html).toContain('title="Switch computer or workspace"')
  expect(html).not.toContain("rounded-full")
  expect(trigger([entry], null)).not.toContain("Switch")
})

test("same-name shares on different computers keep distinct labels and links", () => {
  const choices = sharedChoices([entry, { ...other, workspaceName: "Design" }], other.url)
  expect(choices.map(({ machineName, name, url, current }) => [machineName, name, url, current])).toEqual([
    ["Private Mac", "Design", entry.url, false],
    ["Office PC", "Design", other.url, true],
  ])
})
