import { expect, test } from "bun:test"
import { createElement, type ComponentProps } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { APP_VERSION, PREVIEW_LABEL, RELEASE_EDITION } from "../../shared/branding"
import { LocalDev } from "./LocalDev"

const props: ComponentProps<typeof LocalDev> = {
  connectionStatus: "connected", ready: true, sidebarReady: true,
  projectGroups: [], selectedProject: null, defaultProjectId: null,
  onSelectedProjectChange: () => {}, onDefaultProjectChange: () => {},
  onSend: async () => {}, availableProviders: [], preferencesReady: true,
  codexTransport: "app-server", commandError: null, newProjectOpen: false,
  onNewProjectOpenChange: () => {}, onCreateProject: async () => {},
  onListDirectories: async () => { throw new Error("unused") },
  onResolveLocalPath: async () => { throw new Error("unused") },
}

test("starting a new conversation preserves the home heading and has no intermediate transcript", () => {
  for (const isStartingConversation of [false, true]) {
    const html = renderToStaticMarkup(createElement(LocalDev, { ...props, isStartingConversation }))
    expect(html).toContain("Choose a workspace")
    expect(html).toContain(PREVIEW_LABEL ?? `${RELEASE_EDITION} v${APP_VERSION}`)
    expect(html).not.toContain("Starting conversation…")
    expect(html).not.toContain('aria-label="Starting conversation"')
    expect(html).toContain(`aria-busy="${isStartingConversation}"`)
  }
})

test("the selected workspace is the home identity, including its custom title and description", () => {
  const selectedProject = {
    groupKey: "research", title: "Project", realTitle: "Project", sidebarTitle: "Research",
    description: "Company reports", localPath: "/tmp/research", chats: [], previewChats: [],
    olderChats: [], defaultCollapsed: false,
  }
  const html = renderToStaticMarkup(createElement(LocalDev, { ...props, selectedProject, projectGroups: [selectedProject] }))
  expect(html).toContain("Research")
  expect(html).toContain("Company reports")
  const picker = html.match(/<button[^>]*aria-label="Choose workspace"[^>]*>.*?<\/button>/s)?.[0]
  expect(picker).toContain("Research")
  expect(html).toContain("data-avatar-eyes")
  expect(picker).not.toContain("data-avatar-eyes")
  expect(html).not.toContain("What would you like to build?")
})
