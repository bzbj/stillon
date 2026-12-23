import { isHiddenTreePath } from "../../shared/project-tree"
import { create } from "zustand"
import { createJSONStorage, persist } from "zustand/middleware"
import { isConnectBrowser, privateBrowserStorage } from "../lib/remoteSession"

export interface ProjectRightSidebarVisibilityState {
  rightPanel: "hidden" | "files-browser" | "browser" | "schedules" | "files" | "outputs"
}

export interface ProjectBrowserPanelState {
  address: string
  history: string[]
  historyIndex: number
  zoom: number
}

type Panel = ProjectRightSidebarVisibilityState["rightPanel"]

export function toggleWorkspacePanel(current: Panel, next: Exclude<Panel, "hidden" | "files-browser">): Panel {
  if (current === next) return "hidden"
  if (current === "files-browser") {
    if (next === "files") return "browser"
    if (next === "browser") return "files"
  }
  if ((current === "files" && next === "browser") || (current === "browser" && next === "files")) return "files-browser"
  return next
}

interface RightSidebarState {
  syncBrowserAddress: (sessionKey: string, address: string, mode: "replace" | "pop") => void
  size: number
  // Keep persisted field names. Both maps use sidebarSessionKey, files stay workspace-wide.
  projects: Record<string, ProjectRightSidebarVisibilityState>
  projectBrowser: Record<string, ProjectBrowserPanelState>
  projectFiles: Record<string, { expanded: string[] }>
  setFileExpanded: (projectId: string, path: string, open: boolean) => void
  togglePanel: (sessionKey: string, panel: Exclude<Panel, "hidden" | "files-browser">) => void
  hidePanel: (sessionKey: string) => void
  setSize: (size: number) => void
  navigateBrowser: (sessionKey: string, address: string) => void
  goBrowserBack: (sessionKey: string) => void
  goBrowserForward: (sessionKey: string) => void
  setBrowserZoom: (sessionKey: string, zoom: number | ((current: number) => number)) => void
  clearProject: (projectId: string) => void
}

export const DEFAULT_RIGHT_SIDEBAR_SIZE = 420
export const RIGHT_SIDEBAR_MIN_WIDTH_PX = 370

// Legacy workspace entries have no chat owner and must never open a new chat.
export function sidebarSessionKey(projectId: string, chatId: string | null) {
  return JSON.stringify([projectId, chatId])
}

function withoutProject<T>(entries: Record<string, T>, projectId: string) {
  const prefix = "[" + JSON.stringify(projectId) + ","
  return Object.fromEntries(Object.entries(entries).filter(([key]) => key !== projectId && !key.startsWith(prefix)))
}

function clampSize(size: number) {
  if (!Number.isFinite(size)) return DEFAULT_RIGHT_SIDEBAR_SIZE
  return Math.max(RIGHT_SIDEBAR_MIN_WIDTH_PX, size)
}

function createDefaultProjectVisibilityState(): ProjectRightSidebarVisibilityState {
  return {
    rightPanel: "hidden",
  }
}

function createDefaultProjectBrowserState(): ProjectBrowserPanelState {
  return {
    address: "",
    history: [],
    historyIndex: -1,
    zoom: 1,
  }
}

function normalizeBrowserAddress(address: string) {
  const trimmed = address.trim()
  if (!trimmed) return ""
  if (trimmed.startsWith("/")) return trimmed
  if (/^[a-z][a-z\d+.-]*:\/\//i.test(trimmed)) return trimmed
  return `http://${trimmed}`
}

function clampZoom(zoom: number) {
  if (!Number.isFinite(zoom)) return 1
  return Math.min(2, Math.max(0.5, Math.round(zoom * 10) / 10))
}

function getProjectVisibilityState(
  projects: Record<string, ProjectRightSidebarVisibilityState>,
  projectId: string
): ProjectRightSidebarVisibilityState {
  return projects[projectId] ?? createDefaultProjectVisibilityState()
}

function getProjectBrowserState(
  projectBrowser: Record<string, ProjectBrowserPanelState>,
  projectId: string
): ProjectBrowserPanelState {
  return projectBrowser[projectId] ?? createDefaultProjectBrowserState()
}

export function migrateRightSidebarStore(persistedState: unknown, version = 0) {
  if (!persistedState || typeof persistedState !== "object") {
    return { size: DEFAULT_RIGHT_SIDEBAR_SIZE, projects: {}, projectBrowser: {}, projectFiles: {} }
  }

  const state = persistedState as {
    size?: number
    projects?: Record<string, Partial<{ rightPanel: string }>>
    projectFiles?: Record<string, { expanded?: unknown }>
    projectBrowser?: Record<string, Partial<ProjectBrowserPanelState>>
  }
  const projects = Object.fromEntries(
    Object.entries(state.projects ?? {}).map(([projectId, layout]) => [
      projectId,
      {
        rightPanel: layout.rightPanel === "files-browser" || layout.rightPanel === "browser" || layout.rightPanel === "schedules" || layout.rightPanel === "files" || layout.rightPanel === "outputs" ? layout.rightPanel : "hidden" as const,
      },
    ])
  )

  const projectBrowser = Object.fromEntries(
    Object.entries(state.projectBrowser ?? {}).map(([projectId, browserState]) => {
      const address = normalizeBrowserAddress(browserState.address ?? "")
      const history = (browserState.history ?? []).map(normalizeBrowserAddress).filter(Boolean)
      const historyIndex = Math.min(history.length - 1, Math.max(-1, browserState.historyIndex ?? (history.length - 1)))
      return [
        projectId,
        {
          address,
          history,
          historyIndex,
          zoom: clampZoom(browserState.zoom ?? 1),
        },
      ]
    })
  )

  const size = version >= 7 ? clampSize(state.size ?? DEFAULT_RIGHT_SIDEBAR_SIZE) : DEFAULT_RIGHT_SIDEBAR_SIZE
  const projectFiles = Object.fromEntries(Object.entries(state.projectFiles ?? {}).map(([projectId, files]) => [
    projectId,
    { expanded: Array.isArray(files?.expanded) ? [...new Set(files.expanded.filter(
      (path): path is string => typeof path === "string" && Boolean(path) && !isHiddenTreePath(path)
    ))] : [] },
  ]))
  return { size, projects, projectBrowser, projectFiles }
}

let connectFilesScope: string | null = null

// Keep reviewable file names in the authenticated tab. Browser history and
// other private drawer state retain the existing Connect storage policy.
const connectFilesStorage = createJSONStorage(() => ({
  getItem: (name: string) => {
    try { return connectFilesScope ? sessionStorage.getItem(JSON.stringify([name, connectFilesScope])) : null }
    catch { return null }
  },
  setItem: (name: string, value: string) => {
    try { if (connectFilesScope) sessionStorage.setItem(JSON.stringify([name, connectFilesScope]), value) }
    catch { /* Keep the drawer usable without storage. */ }
  },
  removeItem: (name: string) => {
    try { if (connectFilesScope) sessionStorage.removeItem(JSON.stringify([name, connectFilesScope])) }
    catch { /* No storage to clear. */ }
  },
}))

export const useRightSidebarStore = create<RightSidebarState>()(
  persist(
    (set) => ({
      size: DEFAULT_RIGHT_SIDEBAR_SIZE,
      projects: {},
      projectBrowser: {},
      projectFiles: {},
      setFileExpanded: (projectId, path, open) =>
        set(state => {
          if (!path || isHiddenTreePath(path)) return state
          const expanded = state.projectFiles[projectId]?.expanded ?? []
          if (expanded.includes(path) === open) return state
          return { projectFiles: { ...state.projectFiles, [projectId]: {
            ...state.projectFiles[projectId],
            expanded: open ? [...expanded, path] : expanded.filter(item => item !== path),
          } } }
        }),
      togglePanel: (sessionKey, panel) =>
        set((state) => ({
          projects: {
            ...state.projects,
            [sessionKey]: {
              ...getProjectVisibilityState(state.projects, sessionKey),
              rightPanel: toggleWorkspacePanel(getProjectVisibilityState(state.projects, sessionKey).rightPanel, panel),
            },
          },
        })),
      hidePanel: (sessionKey) =>
        set((state) => ({
          projects: {
            ...state.projects,
            [sessionKey]: {
              ...getProjectVisibilityState(state.projects, sessionKey),
              rightPanel: "hidden",
            },
          },
        })),
      setSize: (size) => set({ size: clampSize(size) }),
      syncBrowserAddress: (sessionKey, address, mode) => set(state => {
        const current = getProjectBrowserState(state.projectBrowser, sessionKey)
        const nextAddress = normalizeBrowserAddress(address)
        if (!nextAddress || current.address === nextAddress) return state
        const history = [...current.history]
        let historyIndex = current.historyIndex
        if (mode === "pop" && history.includes(nextAddress)) historyIndex = history.lastIndexOf(nextAddress)
        else if (historyIndex >= 0) history[historyIndex] = nextAddress
        else { history.push(nextAddress); historyIndex = 0 }
        return { projectBrowser: { ...state.projectBrowser, [sessionKey]: { ...current, address: nextAddress, history, historyIndex } } }
      }),
      navigateBrowser: (sessionKey, address) => set((state) => {
        const current = getProjectBrowserState(state.projectBrowser, sessionKey)
        const nextAddress = normalizeBrowserAddress(address)
        if (!nextAddress) {
          return {
            projectBrowser: {
              ...state.projectBrowser,
              [sessionKey]: {
                ...current,
                address: "",
              },
            },
          }
        }

        if (current.address === nextAddress) return state

        const previousHistory = current.history.slice(0, current.historyIndex + 1)
        const history = previousHistory[previousHistory.length - 1] === nextAddress
          ? previousHistory
          : [...previousHistory, nextAddress]

        return {
          projectBrowser: {
            ...state.projectBrowser,
            [sessionKey]: {
              ...current,
              address: nextAddress,
              history,
              historyIndex: history.length - 1,
            },
          },
        }
      }),
      goBrowserBack: (sessionKey) => set((state) => {
        const current = getProjectBrowserState(state.projectBrowser, sessionKey)
        const historyIndex = Math.max(0, current.historyIndex - 1)
        if (historyIndex === current.historyIndex || !current.history[historyIndex]) return state
        return {
          projectBrowser: {
            ...state.projectBrowser,
            [sessionKey]: {
              ...current,
              address: current.history[historyIndex],
              historyIndex,
            },
          },
        }
      }),
      goBrowserForward: (sessionKey) => set((state) => {
        const current = getProjectBrowserState(state.projectBrowser, sessionKey)
        const historyIndex = Math.min(current.history.length - 1, current.historyIndex + 1)
        if (historyIndex === current.historyIndex || !current.history[historyIndex]) return state
        return {
          projectBrowser: {
            ...state.projectBrowser,
            [sessionKey]: {
              ...current,
              address: current.history[historyIndex],
              historyIndex,
            },
          },
        }
      }),
      setBrowserZoom: (sessionKey, zoom) => set((state) => {
        const current = getProjectBrowserState(state.projectBrowser, sessionKey)
        const nextZoom = clampZoom(typeof zoom === "function" ? zoom(current.zoom) : zoom)
        if (current.zoom === nextZoom) return state
        return {
          projectBrowser: {
            ...state.projectBrowser,
            [sessionKey]: {
              ...current,
              zoom: nextZoom,
            },
          },
        }
      }),
      clearProject: (projectId) =>
        set((state) => {
          const restProjects = withoutProject(state.projects, projectId)
          const restProjectBrowser = withoutProject(state.projectBrowser, projectId)
          const { [projectId]: _removedFiles, ...restProjectFiles } = state.projectFiles
          return { projects: restProjects, projectBrowser: restProjectBrowser, projectFiles: restProjectFiles }
        }),
    }),
    {
      name: "right-sidebar-layouts",
      storage: isConnectBrowser() ? connectFilesStorage : privateBrowserStorage,
      partialize: state => {
        const { size, projects, projectBrowser, projectFiles } = state
        if (!isConnectBrowser()) return { size, projects, projectBrowser, projectFiles }
        return {
          size: DEFAULT_RIGHT_SIDEBAR_SIZE,
          projects: Object.fromEntries(Object.entries(projects)
            .filter(([, value]) => ["files", "outputs", "files-browser"].includes(value.rightPanel))
            .map(([key, value]) => [key, value.rightPanel === "files-browser" ? { rightPanel: "files" as const } : value])),
          projectBrowser: {},
          projectFiles,
        }
      },
      version: 10,
      migrate: migrateRightSidebarStore,
    }
  )
)

export function setConnectFilesScope(scope: string | null) {
  if (!isConnectBrowser() || connectFilesScope === scope) return
  connectFilesScope = null
  useRightSidebarStore.setState({ size: DEFAULT_RIGHT_SIDEBAR_SIZE, projects: {}, projectBrowser: {}, projectFiles: {} })
  connectFilesScope = scope
  if (scope) void useRightSidebarStore.persist.rehydrate()
}

export const DEFAULT_RIGHT_SIDEBAR_VISIBILITY_STATE: ProjectRightSidebarVisibilityState = {
  rightPanel: "hidden",
}

export function getDefaultRightSidebarVisibilityState() {
  return {
    ...DEFAULT_RIGHT_SIDEBAR_VISIBILITY_STATE,
  }
}
