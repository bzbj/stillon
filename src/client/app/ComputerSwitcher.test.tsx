import { expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"
import type { ConnectLocalStatus, SharedWorkspaceEntry } from "../../shared/connect"
import { sharedChoices, SwitcherView } from "./ComputerSwitcher"
import { DestinationList } from "./DestinationList"
import { guestSwitcherUrl } from "./GuestDestinations"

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

test("guests keep the same computer button even with just one share or unavailable destinations", () => {
  for (const html of [trigger([entry]), trigger([entry, other], [personal]), trigger([], null), trigger([], [], false)]) {
    expect(html).toContain('title="Switch computer or workspace"')
    expect(html).toContain('lucide-monitor')
    expect(html).not.toContain("Shared with me")
    expect(html).not.toContain("<iframe")
    expect(html).not.toContain("Personal")
  }
})

test("only an isolated portal can host the guest menu", () => {
  const share = "a".repeat(32)
  const workspace = new URL(`https://w-${share}.example.com/chat/private`)
  const href = "https://connect.example.com/computers"
  const url = guestSwitcherUrl(href, workspace, "scope")
  expect(url?.href).toBe(`https://connect.example.com/switcher?share=${share}&scope=scope`)
  expect(guestSwitcherUrl(href, workspace, null)).toBeUndefined()
  expect(guestSwitcherUrl("/_connect/computers", workspace, "scope")).toBeUndefined()
  expect(guestSwitcherUrl(workspace.origin, workspace, "scope")).toBeUndefined()
  expect(guestSwitcherUrl("http://example.com", workspace, "scope")).toBeUndefined()
  expect(guestSwitcherUrl(href, new URL(personal.url), "scope")).toBeUndefined()
})

test("accepted shares show their computer even for unique names and offline destinations", () => {
  const entries = [entry, { ...other, online: false }, { ...entry, accepted: false }]
  expect(sharedChoices(entries, entry.url)).toEqual([
    { name: "Design", machineName: "Private Mac", url: entry.url, online: true, current: true },
    { name: "Research", machineName: "Office PC", url: other.url, online: false, current: false },
  ])
})

test("the portal opens only available alternatives in the top window", () => {
  const shares = sharedChoices([entry, other, { ...other, accepted: false, workspaceName: "Pending" }], entry.url)
  const html = renderToStaticMarkup(<DestinationList target="_top" hosts={[personal,
    { ...personal, online: false, url: "https://offline.example.com" },
    { ...personal, paused: true, url: "https://paused.example.com" }]} shares={shares} />)
  expect(html).toContain("My computers")
  expect(html).toContain("Shared workspaces")
  expect(html).toContain('aria-current="true"')
  expect(html).toContain("Office PC")
  expect(html).toContain("Offline")
  expect(html).toContain("Paused")
  expect(html).not.toContain("Pending")
  expect(html.match(/target="_top"/g)).toHaveLength(2)
  expect(Array.from(html.matchAll(/href="[^"]+"/g), m => m[0])).toEqual([personal, other].map(item => `href="${item.url}/_connect/login"`))
})

test("same-name shares on different computers keep distinct labels and links", () => {
  const choices = sharedChoices([entry, { ...other, workspaceName: "Design" }], other.url)
  expect(choices.map(({ machineName, name, url, current }) => [machineName, name, url, current])).toEqual([
    ["Private Mac", "Design", entry.url, false],
    ["Office PC", "Design", other.url, true],
  ])
})

test("local shortcut stays visible and follows the computer binding, including offline access", () => {
  const render = (state: ConnectLocalStatus["state"], hostId?: string) =>
    renderToStaticMarkup(<SwitcherView guest={false} href="/_connect/computers" open={false}
      onLocalSettings={() => {}} onOpenChange={() => {}} data={undefined}
      status={{ state, hostId, configured: true, name: "Test", origin: "https://example.com" }} />)
  for (const state of ["unbound", "pending", "revoked", "revocation-pending"] as const) {
    const html = render(state, state.startsWith("rev") ? "old" : undefined)
    expect(html).toContain('title="Remote access"')
    expect(html).not.toContain("Access your computer anywhere")
  }
  for (const state of ["online", "offline", "paused", "connecting"] as const) {
    expect(render(state, "host-a")).toContain('title="Switch computer or workspace"')
  }
})
