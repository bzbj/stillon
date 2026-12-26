import type { ChatInputHandle } from "./chat-ui/ChatInput"
import { FileDropOverlay } from "./chat-ui/FileDropOverlay"
import { cn } from "../lib/utils"
import { usePageFileDrop } from "../lib/usePageFileDrop"
import { useWorkspaceSharingStore, isSharedWorkspaceBrowser } from "../stores/workspaceSharingStore"
import { lazy, Suspense, useEffect, useState, useRef, type ComponentType, type ReactNode } from "react"
import {
  ArrowLeftRight,
  Check,
  ChevronRight,
  ChevronDown,
  FolderOpen,
  CodeXml,
  Copy,
  Loader2,
  Monitor,
  Plus,
  Star,
  Terminal,
} from "lucide-react"
import { APP_NAME, APP_VERSION, getCliInvocation, RELEASE_EDITION } from "../../shared/branding"
import type { LocalDirectoryListResult, ResolvedLocalPath } from "../../shared/protocol"
import type { CodexTransport, SidebarProjectGroup } from "../../shared/types"
import type { SocketStatus } from "../app/socket"
import type { StillOnState } from "../app/useStillOnState"
import { PageHeader } from "../app/PageHeader"
import { StartupPart } from "../app/StartupReadiness"
import { loadHomeComposer } from "../lib/homeComposer"
import { playWorkspaceExpression } from "./workspaceExpression"
import { WorkspaceAvatar, useWorkspaceColor } from "./WorkspaceAvatar"
import { Button } from "./ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover"

const NewProjectModal = lazy(() => import("./NewProjectModal").then(({ NewProjectModal }) => ({ default: NewProjectModal })))
const ChatInput = lazy(loadHomeComposer)

interface LocalDevProps {
  machineName?: string
  requiresLiveConnection?: boolean
  connectionStatus: SocketStatus
  ready: boolean
  projectGroups: SidebarProjectGroup[]
  sidebarReady: boolean
  composeKey?: string
  selectedProject: SidebarProjectGroup | null
  setupAction?: ReactNode
  onDispatch?: React.ComponentProps<typeof ChatInput>["onDispatch"]
  onSelectedProjectChange: (projectId: string) => void
  defaultProjectId: string | null
  onDefaultProjectChange: (projectId: string | null) => void
  isStartingConversation?: boolean
  onSend: StillOnState["handleSend"]
  availableProviders: StillOnState["availableProviders"]
  preferencesReady: boolean
  codexTransport: CodexTransport | null
  commandError: string | null
  newProjectOpen: boolean
  onNewProjectOpenChange: (open: boolean) => void
  onCreateProject: (project: { mode: "new" | "existing"; localPath: string; title: string }) => Promise<void>
  onListDirectories: (localPath?: string) => Promise<LocalDirectoryListResult>
  onResolveLocalPath: (localPath: string) => Promise<ResolvedLocalPath>
}

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false)

  async function handleCopy() {
    await navigator.clipboard.writeText(text)
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }

  return (
    <Button
      variant="ghost"
      size="icon"
      className="h-8 w-8 text-muted-foreground hover:text-foreground"
      onClick={() => void handleCopy()}
    >
      {copied ? <Check className="h-4 w-4 text-green-400" /> : <Copy className="h-4 w-4" />}
    </Button>
  )
}

function CodeBlock({ children }: { children: string }) {
  return (
    <div className="grid grid-cols-[1fr_auto] items-center group bg-background border border-border text-foreground rounded-xl p-1.5 pl-3 font-mono text-sm">
      <pre className="inline-flex items-center gap-2 overflow-x-auto">
        <ChevronRight className="inline h-4 w-4 opacity-40" />
        <code>{children}</code>
      </pre>
      <CopyButton text={children} />
    </div>
  )
}

function InfoCard({ children }: { children: ReactNode }) {
  return <div className="bg-card border border-border rounded-2xl p-4">{children}</div>
}

function SectionHeader({ children }: { children: ReactNode }) {
  return (
    <h2 className="text-[13px] font-medium text-muted-foreground uppercase tracking-wider mb-3">
      {children}
    </h2>
  )
}

function HowItWorksItem({
  icon: Icon,
  title,
  subtitle,
  iconClassName,
}: {
  icon: ComponentType<{ className?: string }>
  title: string
  subtitle: string
  iconClassName?: string
}) {
  return (
    <div className="flex flex-col items-center gap-0">
      <div className="p-3 mb-2 rounded-xl bg-background border border-border">
        <Icon className={iconClassName || "h-8 w-8 text-muted-foreground"} />
      </div>
      <span className="text-sm font-medium">{title}</span>
      <span className="text-xs text-muted-foreground">{subtitle}</span>
    </div>
  )
}

function HowItWorksConnector() {
  return <ArrowLeftRight className="h-4 w-4 text-muted-foreground" />
}

function Step({
  number,
  title,
  children,
}: {
  number: number
  title: string
  children: ReactNode
}) {
  return (
    <div className="flex gap-4">
      <div className="flex-1 min-w-0">
        <div className="grid grid-cols-[auto_1fr] items-baseline gap-3">
          <div className="flex-shrink-0 flex items-center justify-center font-medium text-logo">{number}.</div>
          <h3 className="font-medium text-foreground mb-2">{title}</h3>
        </div>
        <div className="text-muted-foreground text-sm space-y-3">{children}</div>
      </div>
    </div>
  )
}

export function LocalDev({
  machineName,
  requiresLiveConnection,
  connectionStatus,
  ready,
  projectGroups,
  sidebarReady,
  selectedProject,
  composeKey,
  setupAction,
  onDispatch,
  onSelectedProjectChange,
  defaultProjectId,
  onDefaultProjectChange,
  onSend,
  isStartingConversation = false,
  availableProviders,
  preferencesReady,
  codexTransport,
  commandError,
  newProjectOpen,
  onNewProjectOpenChange,
  onCreateProject,
  onListDirectories,
  onResolveLocalPath,
}: LocalDevProps) {
  const guest = useWorkspaceSharingStore(s => s.view?.mode === "guest") || isSharedWorkspaceBrowser()
  const accent = useWorkspaceColor(selectedProject?.groupKey)
  const workspaceName = selectedProject?.sidebarTitle || selectedProject?.title
  const [projectMenuOpen, setProjectMenuOpen] = useState(false)
  const textarea = useRef<HTMLTextAreaElement>(null)
  const page = useRef<HTMLDivElement>(null)
  const [keyboard, setKeyboard] = useState<{ height: number; top: number } | null>(null)
  useEffect(() => {
    // Mobile browsers can pan and shrink only the visual viewport, leaving dvh unchanged.
    const viewport = window.visualViewport
    if (!viewport || !ready) return
    const sync = () => {
      const { height, offsetTop, scale } = viewport
      setKeyboard(scale === 1 && height < window.innerHeight - 1
        ? { height, top: offsetTop } : null)
    }
    sync()
    viewport.addEventListener("resize", sync)
    viewport.addEventListener("scroll", sync)
    window.addEventListener("resize", sync)
    return () => {
      viewport.removeEventListener("resize", sync)
      viewport.removeEventListener("scroll", sync)
      window.removeEventListener("resize", sync)
    }
  }, [ready])
  useEffect(() => {
    const container = page.current
    const composer = textarea.current?.closest('[data-stillon-part="composer"]')
    if (!container || !composer || !keyboard) return
    const observer = new ResizeObserver(() => {
      if (document.activeElement !== textarea.current) return
      const overflow = composer.getBoundingClientRect().bottom - container.getBoundingClientRect().bottom
      if (overflow > -8) container.scrollTop += overflow + 8
    })
    observer.observe(composer)
    observer.observe(container)
    return () => observer.disconnect()
  }, [keyboard, selectedProject?.groupKey])
  const compact = !!keyboard && keyboard.height <= 550
  useEffect(() => {
    if (!composeKey || newProjectOpen) return
    const frame = requestAnimationFrame(() => textarea.current?.focus())
    return () => cancelAnimationFrame(frame)
  }, [composeKey, newProjectOpen])
  const chatInputRef = useRef<ChatInputHandle | null>(null)
  const {
    isPageFileDragActive,
    handleTranscriptDragEnter,
    handleTranscriptDragOver,
    handleTranscriptDragLeave,
    handleTranscriptDrop,
  } = usePageFileDrop({
    hasSelectedProject: Boolean(ready && sidebarReady && selectedProject && preferencesReady && !newProjectOpen && !isStartingConversation),
    onFilesDropped: (files) => chatInputRef.current?.enqueueFiles(files),
  })
  const isConnecting = connectionStatus === "connecting" || !ready

  return (
    <div
      ref={page}
      style={keyboard ? { marginTop: keyboard.top, maxHeight: keyboard.height } : undefined}
      data-stillon-part="page"
      aria-busy={isStartingConversation}
      className="relative flex-1 flex flex-col min-w-0 bg-background overflow-y-auto"
      onDragEnter={handleTranscriptDragEnter}
      onDragOver={handleTranscriptDragOver}
      onDragLeave={handleTranscriptDragLeave}
      onDrop={handleTranscriptDrop}
    >
      {!ready ? (
        <>
          <PageHeader
            narrow
            icon={CodeXml}
            title={isConnecting ? `Connecting ${APP_NAME}` : `Connect ${APP_NAME}`}
            subtitle={isConnecting
              ? `${APP_NAME} is opening your workspaces.`
              : `Run ${APP_NAME} directly on your machine with full access to your local files and agent workspace history.`}
          />
          <div className="max-w-2xl w-full mx-auto pb-12 px-6">
            <SectionHeader>Status</SectionHeader>
            <div className="mb-8">
              <InfoCard>
                <div className="flex items-center gap-3">
                  <Loader2 className="h-4 w-4 text-muted-foreground animate-spin" />
                  <span role="status" className="text-sm text-muted-foreground">
                    {isConnecting ? (
                      connectionStatus === "connected" ? "Loading workspaces…" : "Connecting to your computer…"
                    ) : (
                      <>
                        Not connected. Run <code className="bg-background border border-border rounded-md mx-0.5 p-1 font-mono text-xs text-foreground">{getCliInvocation()}</code> from any terminal on this machine.
                      </>
                    )}
                  </span>
                </div>
              </InfoCard>
            </div>

            {!isConnecting ? (
              <div className="mb-10">
              <SectionHeader>How it works</SectionHeader>
              <InfoCard>
                <div className="flex items-center justify-around gap-6 py-4 px-2">
                  <HowItWorksItem icon={Terminal} title={`${APP_NAME} CLI`} subtitle="On Your Machine" />
                  <HowItWorksConnector />
                  <HowItWorksItem icon={Monitor} title={`${APP_NAME} Server`} subtitle="Local WebSocket" />
                  <HowItWorksConnector />
                  <HowItWorksItem icon={CodeXml} title={`${APP_NAME} UI`} subtitle="Workspace Chat" />
                </div>
              </InfoCard>
              </div>
            ) : null}

            {!isConnecting ? (
              <div className="mb-10">
              <SectionHeader>Setup</SectionHeader>
              <InfoCard>
                <div className="space-y-4">
                  <Step number={1} title={`Start ${APP_NAME}`}>
                    <p>Run this command in your terminal:</p>
                    <CodeBlock>{getCliInvocation()}</CodeBlock>
                  </Step>

                  <Step number={2} title="Open the local UI">
                    <p>{APP_NAME} serves the app locally and opens the Workspaces page in an app-style browser window.</p>
                    <CodeBlock>http://localhost:3210/local</CodeBlock>
                  </Step>

                  <div className="mt-8">
                    <h3 className="text-sm font-medium text-muted-foreground uppercase tracking-wider mb-4">Notes</h3>
                    <div className="space-y-3 text-sm">
                      <div className="flex gap-4">
                        <code className="font-mono text-foreground whitespace-nowrap">{getCliInvocation("").trim()}</code>
                        <span className="text-muted-foreground">Start in the current directory</span>
                      </div>
                      <div className="flex gap-4">
                        <code className="font-mono text-foreground whitespace-nowrap">{getCliInvocation("--no-open")}</code>
                        <span className="text-muted-foreground">Start the server without opening the browser</span>
                      </div>
                    </div>
                  </div>
                </div>
              </InfoCard>
              </div>
            ) : null}
          </div>
        </>
      ) : (
        <div className={cn("flex flex-1 flex-col px-1",
          compact ? "pt-16 pb-3 [&_textarea]:max-h-24" : "py-4 max-sm:[@media(max-height:500px)]:pt-16 sm:px-8 sm:py-16",
        )}>
          <div className="m-auto w-full max-w-[740px]">
            <div className={cn("flex flex-col items-center gap-2 px-3 text-center",
              compact ? "mb-4" : "mb-[clamp(1rem,calc(12dvh-2rem),5rem)] sm:mb-[clamp(1.75rem,calc(30dvh-4rem),9rem)]",
            )}>
              <Popover open={projectMenuOpen} onOpenChange={setProjectMenuOpen}>
                <div className={`flex max-w-full items-center gap-2.5 px-3 ${compact ? "flex-row" : "flex-col max-sm:[@media(max-height:500px)]:flex-row"}`}>
                  {selectedProject && (
                    <span
                      aria-hidden="true"
                      className="inline-flex shrink-0 select-none"
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={playWorkspaceExpression}
                    >
                      <WorkspaceAvatar workspaceId={selectedProject.groupKey} className={compact ? "size-10 shrink-0" : "size-16 shrink-0 max-sm:[@media(max-height:500px)]:size-10 sm:size-18"} />
                    </span>
                  )}
                  <PopoverTrigger asChild>
                    <button
                      type="button"
                      aria-label="Choose workspace"
                      disabled={!sidebarReady || guest || isStartingConversation}
                      className={`group flex min-w-0 max-w-full items-center gap-4 rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${compact ? "flex-row" : "flex-col max-sm:[@media(max-height:500px)]:flex-row"}`}
                    >
                      {!selectedProject && <FolderOpen className="size-14" />}
                      <span className="flex max-w-full items-center gap-2 text-2xl font-semibold tracking-tight group-hover:text-primary sm:text-[1.75rem] sm:leading-8">
                        <span className="truncate">{workspaceName ?? (sidebarReady ? "Choose a workspace" : "Loading workspaces")}</span>
                        {!guest && <ChevronDown className="size-5 shrink-0 text-muted-foreground" />}
                      </span>
                    </button>
                  </PopoverTrigger>
                </div>
                <PopoverContent align="center" sideOffset={8} className="w-60 rounded-xl p-1 text-[13px] shadow-md">
                  <div className="max-h-64 overflow-y-auto" aria-label="Workspaces">
                    {projectGroups.map((group) => (
                      <button
                        key={group.groupKey}
                        type="button"
                        aria-pressed={selectedProject?.groupKey === group.groupKey}
                        onClick={() => { onSelectedProjectChange(group.groupKey); setProjectMenuOpen(false) }}
                        className="flex min-h-9 w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-muted focus-visible:bg-muted focus-visible:outline-none"
                      >
                        <WorkspaceAvatar workspaceId={group.groupKey} className="size-6 shrink-0" />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate">{group.sidebarTitle ?? group.title}</span>
                          {group.description && <span className="block truncate text-xs text-muted-foreground" title={group.description}>{group.description}</span>}
                        </span>
                        {selectedProject?.groupKey === group.groupKey ? <Check className="h-3.5 w-3.5 shrink-0" /> : null}
                      </button>
                    ))}
                  </div>
                  <div className="my-1 border-t border-border/70" />
                  {selectedProject ? (
                    <button
                      type="button"
                      onClick={() => {
                        onDefaultProjectChange(defaultProjectId === selectedProject.groupKey ? null : selectedProject.groupKey)
                        setProjectMenuOpen(false)
                      }}
                      className="flex min-h-9 w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-muted-foreground hover:bg-muted focus-visible:bg-muted focus-visible:outline-none"
                    >
                      <Star className="h-4 w-4" fill={defaultProjectId === selectedProject.groupKey ? "currentColor" : "none"} />
                      {defaultProjectId === selectedProject.groupKey ? "Clear default workspace" : "Set as default workspace"}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => { setProjectMenuOpen(false); onNewProjectOpenChange(true) }}
                    className="flex min-h-9 w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left hover:bg-muted focus-visible:bg-muted focus-visible:outline-none"
                  >
                    <Plus className="h-4 w-4" /> Open Workspace…
                  </button>
                </PopoverContent>
              </Popover>
              {selectedProject?.description && (!keyboard || keyboard.height >= 380) && <p className="line-clamp-2 max-w-lg break-words text-sm text-muted-foreground sm:text-base" title={selectedProject.description}>{selectedProject.description}</p>}
            </div>

            {sidebarReady && projectGroups.length === 0 ? (
              <p className="px-3 pb-3 text-sm text-muted-foreground">Open a workspace to start a conversation.</p>
            ) : null}
            <Suspense fallback={<div className="mx-3 h-16 animate-pulse rounded-[29px] border border-border bg-card" aria-label="Loading composer" />}>
              <ChatInput
                key={selectedProject?.groupKey}
                homeAccent={accent}
                placeholder={workspaceName ? `Message ${workspaceName}…` : "Choose a workspace"}
                inputElementRef={textarea}
                focusWhenReady
                ref={chatInputRef}
                reconnecting={requiresLiveConnection && connectionStatus !== "connected"}
                onDispatch={onDispatch}
                workspaceName={workspaceName}
                onSubmit={(content, options) => onSend(content, options, selectedProject?.groupKey)}
                disabled={!sidebarReady || !selectedProject || !preferencesReady || isStartingConversation}
                projectId={selectedProject?.groupKey ?? null}
                chatId={null}
                activeProvider={null}
                codexTransport={codexTransport}
                preferencesReady={preferencesReady}
                availableProviders={availableProviders}
              />
              <StartupPart name="composer" ready={preferencesReady} />
            </Suspense>
            {setupAction}
            {commandError ? (
              <div role="alert" className="text-sm text-destructive border border-destructive/20 bg-destructive/5 rounded-xl px-4 py-3 mt-4">
                {commandError}
              </div>
            ) : null}
          </div>
        </div>
      )}

      <FileDropOverlay active={isPageFileDragActive} />

      {newProjectOpen && !guest ? <Suspense fallback={<p role="status">Loading workspace picker… <button type="button" onClick={() => onNewProjectOpenChange(false)}>Cancel</button></p>}><NewProjectModal
        machineName={machineName}
        open={newProjectOpen}
        onOpenChange={onNewProjectOpenChange}
        onConfirm={onCreateProject}
        onListDirectories={onListDirectories}
        onResolveLocalPath={onResolveLocalPath}
      /></Suspense> : null}

      <div hidden={compact} className="py-4 text-center">
        <span className="text-xs text-muted-foreground/50">{RELEASE_EDITION} v{APP_VERSION}</span>
      </div>
    </div>
  )
}
