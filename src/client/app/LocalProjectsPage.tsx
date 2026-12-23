import { FilePreviewPanes } from "../components/chat-ui/FilePreviewPanes"
import { Globe } from "lucide-react"
import { WorkspaceSetup } from "../components/WorkspaceSetup"
import { WorkspaceTools } from "../components/chat-ui/ChatNavbar"
import { normalizeQuickCommands } from "../../shared/quick-commands"
import { DEFAULT_QUICK_COMMANDS } from "../../shared/quick-command-defaults"
import { toggleWorkspacePanel, sidebarSessionKey, useRightSidebarStore } from "../stores/rightSidebarStore"
import { buildProjectRenderablePreviewUrl } from "../../shared/project-file-urls"
import { executeResourceAction, openWorkspaceFile } from "../components/ResourceLink"
import { useWorkspaceDispatch } from "./useWorkspaceDispatch"
import { resolveHomeProject } from "../lib/defaultProject"
import { useLocation, useNavigate, useOutletContext, useSearchParams } from "react-router-dom"
import { lazy, Suspense } from "react"
import { isSharedWorkspaceBrowser, useWorkspaceSharingStore } from "../stores/workspaceSharingStore"
import { LocalDev } from "../components/LocalDev"
import type { StillOnState } from "./useStillOnState"
import { StartupPart } from "./StartupReadiness"

const FilesPanel = lazy(() => import("../components/chat-ui/FilesPanel").then(module => ({ default: module.FilesPanel })))
const BrowserPanel = lazy(() => import("../components/chat-ui/BrowserPanel").then(module => ({ default: module.BrowserPanel })))
const SchedulesPanel = lazy(() => import("../components/chat-ui/SchedulesPanel").then(module => ({ default: module.SchedulesPanel })))

export function LocalProjectsPage() {
  const state = useOutletContext<StillOnState>()
  const [searchParams, setSearchParams] = useSearchParams()
  const location = useLocation()
  const navigateToSource = useNavigate()

  const guest = useWorkspaceSharingStore(store => store.view?.mode === "guest") || isSharedWorkspaceBrowser()

  const selectedProject = resolveHomeProject(state.sidebarData.projectGroups, searchParams.get("workspace"), state.defaultProjectId)
  const dispatchWorkspace = useWorkspaceDispatch(state.socket, guest ? null : selectedProject?.groupKey)
  const project = selectedProject
  const sessionKey = sidebarSessionKey(project?.groupKey ?? "", null)
  const navigateBrowser = useRightSidebarStore(store => store.navigateBrowser)
  const panel = searchParams.get("schedules") === "1" ? "schedules" : searchParams.get("panel")
  const open = !guest && project && (panel === "files-browser" || panel === "schedules" || panel === "outputs" || panel === "files" || panel === "browser") ? panel : undefined
  function show(next?: string) {
    if (!project) return
    const params = new URLSearchParams({ workspace: project.groupKey })
    if (next && next !== "hidden") params.set("panel", next)
    setSearchParams(params, { replace: true })
  }
  const close = () => show()
  const paired = open === "files-browser"
  const toggle = (next: "files" | "browser" | "outputs" | "schedules") => show(toggleWorkspacePanel(open ?? "hidden", next))
  const organize = normalizeQuickCommands(state.appSettings?.quickCommands).global.find(action =>
    action.id === "organize-workspace" && action.prompt === DEFAULT_QUICK_COMMANDS[1]?.prompt)
  const setup = normalizeQuickCommands(state.appSettings?.quickCommands).global.find(action =>
    action.id === "setup-workspace" && action.name === "Set Up Workspace" && action.prompt === DEFAULT_QUICK_COMMANDS[0]?.prompt)

  return (
    <div className="flex flex-1 min-w-0 min-h-0 relative">
    <div className="relative flex flex-1 min-w-0 flex-col">
      {!guest && project && <div className="absolute right-3 top-3 z-10 flex items-center">
        <WorkspaceTools rightPanel={open} onToggleSchedules={() => toggle("schedules")}
          onToggleOutputs={() => toggle("outputs")} onToggleFiles={() => toggle("files")} />
        <button type="button" className="rounded-lg px-1.5 py-2 aria-pressed:bg-muted" aria-label="Browser"
          title="Browser" aria-pressed={open === "browser" || paired} onClick={() => toggle("browser")}><Globe className="size-4" /></button>
      </div>}
      <StartupPart name="route" />
      <LocalDev
        machineName={state.machineName ?? undefined}
        requiresLiveConnection={state.socket.requiresLiveConnection}
        connectionStatus={state.connectionStatus}
        ready={state.localProjectsReady}
        projectGroups={state.sidebarData.projectGroups}
        sidebarReady={state.sidebarReady}
        selectedProject={selectedProject}
        composeKey={!panel ? location.key : undefined}
        setupAction={!guest && project && state.appSettings && state.sidebarReady &&
          <WorkspaceSetup key={project.groupKey} project={project} setup={setup} organize={organize} socket={state.socket} onEnabled={() => show("schedules")} onRun={state.handleRunQuickCommand}
            disabled={state.quickCommandStarting || state.isStartingNewConversation || !state.composerPreferencesReady} />}
        onDispatch={dispatchWorkspace}
        onSelectedProjectChange={(projectId) => setSearchParams({ workspace: projectId }, { replace: true })}
        defaultProjectId={state.defaultProjectId}
        onDefaultProjectChange={state.setDefaultProjectId}
        onSend={state.handleSend}
        isStartingConversation={state.isStartingNewConversation}
        availableProviders={state.availableProviders}
        preferencesReady={state.composerPreferencesReady}
        codexTransport={state.appSettings?.codexTransport ?? "app-server"}
        commandError={state.commandError}
        newProjectOpen={state.addProjectModalOpen}
        onNewProjectOpenChange={(open) => {
          if (open) {
            state.openAddProjectModal()
            return
          }
          state.closeAddProjectModal()
        }}
        onCreateProject={state.handleCreateProject}
        onListDirectories={state.handleListLocalDirectories}
        onResolveLocalPath={state.handleResolveLocalPath}
      />
    </div>
    {open && project && <aside key={project.groupKey} aria-label="Workspace tools" className={`absolute inset-0 z-30 bg-background lg:static md:shrink-0 ${paired ? "lg:w-[min(680px,68%)]" : "lg:w-[400px]"}`}><Suspense fallback={<p role="status" className="p-4">Loading…</p>}>
    {open === "schedules" ? <SchedulesPanel
      projectId={project.groupKey} projectTitle={project.title} socket={state.socket} status={state.connectionStatus} onClose={close}
      onNewConversation={text => state.handleCreateScheduledChat(project.groupKey, text)}
      onEditConversation={state.handleOpenScheduleConversation}
    /> : <FilePreviewPanes
      files={open !== "browser" ? <FilesPanel projectId={project.groupKey} projectTitle={project.title}
        running={false} onGoToMessage={source => navigateToSource(`/chat/${encodeURIComponent(source.chatId)}`, { state: { outputSource: source } })}
        allowRemoval
        outputsOnly={open === "outputs"} onShowFiles={() => show("files")} onClose={paired ? () => show("browser") : close}
        onOpenFile={async (path, previewable, action) => {
          const url = buildProjectRenderablePreviewUrl(project.groupKey, path)
          if (action && action !== "preview") await executeResourceAction(url, action, project.groupKey)
          else await openWorkspaceFile(url, previewable, project.groupKey, address => {
            navigateBrowser(sessionKey, address)
            show(open === "outputs" ? "browser" : "files-browser")
          })
      }} /> : null}
      preview={paired || open === "browser" ? <BrowserPanel projectId={project.groupKey} sessionKey={sessionKey}
        socket={state.socket} localPath={project.localPath} onClose={paired ? () => show("files") : close} /> : null}
    />}
    </Suspense></aside>}
    </div>
  )
}
