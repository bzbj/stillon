import { expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"
import type { SharedWorkspaceEntry } from "../../shared/connect"
import { sharedChoices, SwitcherView } from "./ComputerSwitcher"

const entry: SharedWorkspaceEntry = {
  id: "a", hostId: "host-a", machineName: "Private Mac", workspaceId: "design",
  workspaceName: "Design", name: "Private Mac - Design", accepted: true, online: true,
  url: "https://w-a.example.com", invitationUrl: "https://example.com/invite",
}
const other = { ...entry, id: "b", hostId: "host-b", workspaceName: "Research", url: "https://w-b.example.com" }
const personal = { name: "Personal", online: true, current: false, url: "https://h-c.example.com" }
function trigger(entries: SharedWorkspaceEntry[], hosts: typeof personal[] | null = [], guest = true) {
  return renderToStaticMarkup(<SwitcherView guest={guest} href="/_connect/computers" description="Connected"
    dot="bg-emerald-500" open={false} onOpenChange={() => {}}
    data={{ hosts, shares: sharedChoices(entries, entry.url) }} />)
}

test("single-share guests have only a status dot, including pending invitations", () => {
  const html = trigger([entry, { ...other, accepted: false }])
  expect(html).not.toContain("<button")
  expect(html).toContain("Connected")
})

test("multiple accepted destinations remain workspace links without exposing host names", () => {
  const entries = [entry, { ...other, online: false }, { ...entry, accepted: false }]
  expect(sharedChoices(entries, entry.url)).toEqual([
    { name: "Design", url: entry.url, online: true, current: true },
    { name: "Research", url: other.url, online: false, current: false },
  ])
  const html = trigger(entries)
  expect(html).toContain("Switch workspace")
  expect(html).not.toContain("computer")
})

test("a personal destination preserves the return path when visiting a share", () => {
  expect(trigger([entry], [personal])).toContain("Switch computer or workspace")
  expect(trigger([], [], false)).toContain("Switch computer or workspace")
  expect(trigger([entry], null)).toContain("Switch workspace")
})
