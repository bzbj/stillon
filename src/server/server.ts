import { needsWorkspaceEntry } from "./workspace-entry"
import { historyMaintenance } from "./history-maintenance"
import { browserSocket, directRequest } from "./storage-access"
import { storageHandler } from "./storage"
import { catalogEntry, workspaceCatalog } from "./workspace-description"
import { DelegationTools } from "./delegation-tools"
import { localAgent, taskText } from "./local-agent"
import { agentFiles } from "./agent-files"
import { WorkspaceEvents } from "./workspace-events"
import { normalizeQuickCommands } from "../shared/quick-commands"
import { browseInput } from "./conversation-api"
import { browseWorkspace, conversationSummary } from "./workspace-browse"
import { teamAt } from "./team-at"
import { handleWorkspaceSharing } from "./workspace-sharing"
import { workspaceHttpAllowed } from "./workspace-access"
import { ClaudeModelPolicyManager, type ClaudeModelDiscoveryOptions } from "./claude-model-policy-manager"
import { ProviderCliSettings } from "./provider-cli-settings"
import { createProviderSetup } from "./provider-setup"
import { ProviderAddons } from "./provider-addons"
import { handleProviderAddons } from "./provider-addons-http"
import { handleProviderSetupRequest } from "./provider-setup-http"
import { ProviderCliUpdates, type ProviderCliUpdatesOptions } from "./provider-cli-updates"
import { handleProviderCliUpdates } from "./provider-cli-updates-http"
import { CodexSources } from "./codex-sources"
import { createCliEnvironment } from "./cli-environment"
import { handleAppearanceRequest } from "./appearance-assets"
import { WorkspaceAvatarsManager, handleWorkspaceAvatars } from "./workspace-avatars"
import { isProjectTextPreviewPath } from "../shared/project-file-urls"
import { LOCAL_PREVIEW_ASSET_PREFIX, PreviewResources, projectPreviewTarget, localHtmlPreviewTarget } from "./preview-resources"
import path from "node:path"
import { realpath, stat } from "node:fs/promises"
import { APP_VERSION, getRuntimeProfile, LOG_PREFIX } from "../shared/branding"
import { createManagedAppControl } from "./updater/app-control"
import type { ManagedUpdateApi } from "./updater/api"
import { parseLocalFileContentUrl } from "../shared/local-file-urls"
import type { ChatAttachment } from "../shared/types"
import { createAuthManager } from "./auth"
import { EventStore } from "./event-store"
import { handleProjectArtifacts, removeOutput } from "./project-artifacts"
import { handleProjectTree } from "./project-tree"
import { AgentCoordinator } from "./agent"
import { CodexModelPolicyManager, type CodexModelDiscoveryOptions } from "./codex-model-policy-manager"
import { AppSettingsManager } from "./app-settings"
import { getAgentNetworkStatus, mergeAgentNetworkEnvironment } from "./agent-environment"
import { detectSystemProxy, testAgentNetworkConnection } from "./agent-network"
import {
  DEFAULT_PROJECT_DISCOVERY_ADAPTERS,
  discoverProjectsIncrementally,
  isProjectDiscoverySnapshotFresh,
  mergeIncrementalDiscoveryUpdate,
  type DiscoveredProject,
} from "./discovery"
import { KeybindingsManager } from "./keybindings"
import { readLlmProviderSnapshot, validateLlmProviderCredentials, writeLlmProviderSnapshot } from "./llm-provider"
import { getMachineDisplayName } from "./machine-name"
import { TerminalManager } from "./terminal-manager"
import { createWsRouter, type ClientState } from "./ws-router"
import { SOCKET_TRANSPORT_QUERY } from "../shared/socket-transport"
import { handleBrowserPreviewProxy, rewriteRootRelativeReferences } from "./browser-preview-proxy"
import { deleteProjectUpload, inferAttachmentContentType, inferProjectFileContentType, persistProjectUpload } from "./uploads"
import { ChunkedUploads, ChunkUploadError } from "./chunked-uploads"
import { ATTACHMENT_UPLOAD_CHUNK_BYTES, ATTACHMENT_UPLOAD_PROTOCOL, UPLOAD_HEADERS } from "../shared/attachment-upload"
import { resolveProjectUploadFilePath } from "./paths"
import { migrateLegacyBrandDataRoot } from "./brand-migration"
import { createLocalHtmlPreviewManager, isLoopbackBindHost } from "./local-html-preview"
import { PreviewTargets } from "./preview-targets"
import { PreviewFiles, FileAccessError, FILE_PREVIEW_PROTOCOL } from "./preview-files"
import { PreviewBrowser, isWithinPreviewDirectory } from "./preview-browser"
import { receiveWorkspaceTask } from "./workspace-receive"
import { REMOTE_TASK_HEADER, REMOTE_TASK_UPLOAD_HEADER, REMOTE_TASK_REPLY_MEMBER_HEADER, REMOTE_FILE_SOURCE_HEADER, REMOTE_SESSION_HEADER, REMOTE_EXPIRY_HEADER } from "./connect/adapter"
import { protectPreviewPort, protectedPreviewPorts, releasePreviewPort } from "./preview-ports"
import { generateTitleForChatDetailed } from "./generate-title"
import { QuickResponseAdapter } from "./quick-response"
import { readSubscriptionUsageSnapshot } from "./subscription-usage"
import { createSourceUpgradePromptGenerator } from "./source-upgrade-prompt"
import { serveStaticAsset } from "./static-assets"
import { checkWebUI, desktopWebUI } from "./distribution/web-ui"
import { appendHttpTiming } from "../shared/http-timing"
import { randomToken } from "./connect/crypto"
import { TaskResults } from "./task-results"
import { TaskFollowups } from "./task-followup"
import { asyncQuestionKey } from "../shared/types"
import { createConnector, type ConnectorOptions } from "./connect/connector"
import { validateIngress, remoteOperationOwner } from "./connect/ingress"
import { handleConnectLocal } from "./connect/local-api"
import { ScheduleService } from "./schedule-service"
import { ScheduleStore } from "./schedule-store"
import { ScheduleToolBridge } from "./schedule-tools"
import { RemoteOperations } from "./connect/operations"
import { stopConnectListener } from "./connect/stop-server"

const MAX_UPLOAD_FILES = 50
const MAX_UPLOAD_SIZE_BYTES = 100 * 1024 * 1024
const MAX_REQUEST_BODY_SIZE_BYTES = 110 * 1024 * 1024
const STALE_EMPTY_CHAT_PRUNE_INTERVAL_MS = 60 * 1000
const BACKGROUND_PROJECT_DISCOVERY_DELAY_MS = 1_000

export async function persistUploadedFiles(args: {
  projectId: string
  localPath: string
  files: File[]
  persistUpload?: typeof persistProjectUpload
}): Promise<ChatAttachment[]> {
  const persistUpload = args.persistUpload ?? persistProjectUpload
  const attachments: ChatAttachment[] = []

  try {
    for (const file of args.files) {
      const bytes = new Uint8Array(await file.arrayBuffer())
      const attachment = await persistUpload({
        projectId: args.projectId,
        localPath: args.localPath,
        fileName: file.name,
        bytes,
        fallbackMimeType: file.type || undefined,
      })
      attachments.push(attachment)
    }
  } catch (error) {
    await Promise.allSettled(
      attachments.map((attachment) => deleteProjectUpload({
        localPath: args.localPath,
        storedName: path.basename(attachment.absolutePath),
      }))
    )
    throw error
  }

  return attachments
}

export interface StartStillOnServerOptions {
  /** @deprecated Retained for older Connect test fixtures. Web updates are disabled. */
  managedUpdate?: ManagedUpdateApi
  providerCliUpdates?: Pick<ProviderCliUpdatesOptions, "inspect" | "release" | "install" | "verify">
  claudeModelDiscovery?: ClaudeModelDiscoveryOptions
  codexModelDiscovery?: CodexModelDiscoveryOptions
  port?: number
  host?: string
  openBrowser?: boolean
  dataDir?: string
  password?: string | null
  strictPort?: boolean
  /**
   * When true, the auth layer trusts X-Forwarded-Proto for CSRF origin
   * checks, redirect URLs, and the Secure cookie flag. The hostname still
   * comes from the request URL / Host header. Enable only when the server is
   * reachable solely through a trusted reverse proxy.
   */
  trustProxy?: boolean
  /** Explicit origins for an operator-managed reverse proxy. */
  allowedOrigins?: string[]
  connect?: Pick<ConnectorOptions, "origin" | "frpcPath" | "trustedCaFile" | "runtimeRoot" | "transportLocation" | "environment" | "now">
  /** Alternate provider-history root for isolated installations and tests. */
  discoveryHome?: string
  uploadLimits?: {
    maxUploadSizeBytes?: number
  }
  onMigrationProgress?: (message: string) => void
}

export async function startStillOnServer(options: StartStillOnServerOptions = {}) {
  const port = options.port ?? 3210
  const hostname = options.host ?? "127.0.0.1"
  const strictPort = options.strictPort ?? false
  const maxUploadSizeBytes = options.uploadLimits?.maxUploadSizeBytes ?? MAX_UPLOAD_SIZE_BYTES
  if (!Number.isSafeInteger(maxUploadSizeBytes) || maxUploadSizeBytes <= 0) {
    throw new Error("uploadLimits.maxUploadSizeBytes must be a positive safe integer")
  }
  const auth = options.password ? createAuthManager(options.password, { trustProxy: options.trustProxy ?? false }) : null
  const localSecret = randomToken()
  let connector: Awaited<ReturnType<typeof createConnector>> | null = null
  const allowedOrigins = options.allowedOrigins ?? process.env.STILLON_ALLOWED_ORIGINS?.split(",").map(value => value.trim()) ?? []
  if (!options.dataDir) {
    const migration = await migrateLegacyBrandDataRoot()
    if (migration.status === "migrated") {
      console.log(`${LOG_PREFIX} moved existing data from ${migration.from} to ${migration.to}`)
    }
  }
  const cliEnvironment = createCliEnvironment()
  const store = new EventStore(options.dataDir, () => appSettings.getStatisticsEpoch())
  const providerCliSettings = new ProviderCliSettings(store.dataDir)
  const remoteOperations = new RemoteOperations(store.dataDir)
  const workspaceEvents = new WorkspaceEvents(store.dataDir, chat => router?.pushWorkspaceChange(chat))
  const team = teamAt(workspaceEvents.db)
  const codexModelPolicy = new CodexModelPolicyManager(store.dataDir, {
    ...options.codexModelDiscovery,
    getEnvironment: () => getAgentEnvironment(),
  })
  await codexModelPolicy.initialize()
  const claudeModelPolicy = new ClaudeModelPolicyManager(store.dataDir, {
    ...options.claudeModelDiscovery, getEnvironment: () => getAgentEnvironment(),
  })
  await claudeModelPolicy.initialize()
  const machineDisplayName = getMachineDisplayName()
  const appSettings = new AppSettingsManager(path.join(store.dataDir, "settings.json"), {
    defaultMachineName: machineDisplayName,
  })
  let providerCliUpdates: ProviderCliUpdates
  let switchingSource = false
  const sources = new CodexSources(providerCliSettings, () => cliEnvironment.refresh(), () => !!providerCliUpdates?.busy || switchingSource,
    undefined, () => agent.hasActiveWork() || terminals.hasRunningSessions() || codexModelPolicy.busy || claudeModelPolicy.busy)
  const getUpdateEnvironment = () => mergeAgentNetworkEnvironment(sources.environment(cliEnvironment.get()), appSettings.getSnapshot().network)
  const getAgentEnvironment = () => {
    if (switchingSource || providerCliUpdates?.busy) throw new Error("A CLI update is in progress. Wait for verification before starting agent work.")
    return getUpdateEnvironment()
  }
  const getCodexApiTransport = () => appSettings.getSnapshot().codexApiTransport ?? "auto"
  const addons = new ProviderAddons(store.dataDir, getAgentEnvironment)
  await addons.initialize(path.resolve(import.meta.dir, "../../dist/integrations"))
  await appSettings.initialize()
  await store.initialize()
  await store.migrateLegacyTranscripts(options.onMigrationProgress)
  const savedDiscoveryProjects = () => store.listProjects().map((project) => ({
    localPath: project.localPath,
    title: project.title,
    modifiedAt: project.updatedAt,
  }))
  let discoveredProjects: DiscoveredProject[] = savedDiscoveryProjects()
  let discoveryRefresh: Promise<DiscoveredProject[]> | null = null
  let discoveryCompletedAt: number | null = null
  let forceDiscoveryRefreshPending = false
  const discoveryAbortController = new AbortController()
  let router: ReturnType<typeof createWsRouter>

  function refreshDiscovery(refreshOptions: { force?: boolean } = {}) {
    if (discoveryAbortController.signal.aborted) {
      return Promise.resolve(discoveredProjects)
    }
    discoveredProjects = mergeIncrementalDiscoveryUpdate({
      currentProjects: discoveredProjects,
      discoveredProjects: [],
      savedProjects: savedDiscoveryProjects(),
      complete: false,
    })
    if (discoveryRefresh) {
      if (refreshOptions.force) {
        forceDiscoveryRefreshPending = true
      }
      void router?.broadcastLocalProjectsSnapshots()
      return discoveryRefresh
    }
    if (!refreshOptions.force && isProjectDiscoverySnapshotFresh(discoveryCompletedAt)) {
      void router?.broadcastLocalProjectsSnapshots()
      return Promise.resolve(discoveredProjects)
    }

    discoveryRefresh = Promise.resolve().then(() => discoverProjectsIncrementally(
      options.discoveryHome,
      DEFAULT_PROJECT_DISCOVERY_ADAPTERS,
      {
        initialProjects: savedDiscoveryProjects(),
        signal: discoveryAbortController.signal,
        onUpdate: (projects, progress) => {
          // Keep already-visible projects stable during a refresh, then replace
          // them with the authoritative result once the scan completes.
          discoveredProjects = mergeIncrementalDiscoveryUpdate({
            currentProjects: discoveredProjects,
            discoveredProjects: projects,
            // Projects opened while this scan was running must survive its
            // final replacement snapshot.
            savedProjects: savedDiscoveryProjects(),
            complete: progress.complete,
          })
          void router?.broadcastLocalProjectsSnapshots()
        },
      }
    )).then((projects) => {
      discoveryCompletedAt = Date.now()
      return projects
    }).catch((error) => {
      if (!discoveryAbortController.signal.aborted) {
        console.warn(`${LOG_PREFIX} Failed to refresh local project history:`, error)
      }
      return discoveredProjects
    }).finally(() => {
      discoveryRefresh = null
      void router?.broadcastLocalProjectsSnapshots()
      if (forceDiscoveryRefreshPending && !discoveryAbortController.signal.aborted) {
        forceDiscoveryRefreshPending = false
        void refreshDiscovery({ force: true })
      }
    })

    void router?.broadcastLocalProjectsSnapshots()
    return discoveryRefresh
  }

  let server: ReturnType<typeof Bun.serve<ClientState>>
  const terminals = new TerminalManager()
  const keybindings = new KeybindingsManager()
  await keybindings.initialize()
  const sourceUpgradePrompt = createSourceUpgradePromptGenerator({
    getContext: () => ({
      currentVersion: APP_VERSION,
      platform: process.platform,
      runtimeDirectory: path.resolve(import.meta.dir, "..", ".."),
      dataDirectory: path.resolve(store.dataDir),
      host: hostname,
      port: server.port!,
    }),
  })
  let followups: TaskFollowups
  let scheduleBridge: ScheduleToolBridge | undefined
  let schedules: ScheduleService | undefined
  const agent = new AgentCoordinator({
    workspaceGrant: chat => delegation.selection.grant(chat),
    workspaceSession: chat => delegation.selection.session(chat)?.request,
    workspaceReplyContext: async chatId => {
      const text = followups.context(chatId)
      if (!text) return ""
      if (!connector) return ""
      if (connector.status().hostId) {
        const source = store.requireChat(chatId).projectId
        try {
          const current = await Promise.race([connector.workspaceSharing({ operation:"list" }, true),Bun.sleep(1500).then(()=>null)])
          if (!current || current.workspaces.some(w => w.workspaceId===source && w.members.length)) return ""
        } catch { return "" }
      }
      return text
    },
    getScheduleBridge: chatId => scheduleBridge?.forChat(chatId),
    onAnswerChange: chat => followups.changed(chat),
    onQueuedAnswer: (chat,key,id)=>followups.queuedAnswer(chat,key,id),
    onUserInstruction: (chat,run) => followups.userInstruction(chat,run),
    onQueuedTurn: (chat,id,run) => workspaceEvents.startQueuedTurn(chat,id,run),
    onScheduleRunState: (id, state) => schedules?.setState(id, state),
    store,
    addons,
    getEnvironment: getAgentEnvironment,
    codexPredictionsEnabled: () => appSettings.getSnapshot().codexPromptPredictions === true,
    getCodexTransport: () => appSettings.getSnapshot().codexTransport,
    getChatDefaults: () => { const { defaultProvider, providerDefaults } = appSettings.getSnapshot(); return { defaultProvider, providerDefaults } },
    getCodexApiTransport,
    generateTitle: (messageContent, cwd) => generateTitleForChatDetailed(
      messageContent,
      cwd,
      new QuickResponseAdapter({ getEnvironment: getAgentEnvironment, getCodexApiTransport }),
    ),
    onStateChange: (chatId?: string, options?: { immediate?: boolean }) => {
      followups?.idle(chatId)
      if (chatId) {
        if (options?.immediate) {
          void router.broadcastChatStateImmediately(chatId)
          return
        }
        router.scheduleChatStateBroadcast(chatId)
        return
      }
      router.scheduleBroadcast()
    },
  })
  store.onTranscriptAppend = (workspace, chat, entry, recordedRun) => {
    const run = recordedRun ?? agent.getActiveRunId(chat)
    if (run && ((entry.kind === "result" && entry.subtype === "success") ||
        (entry.kind === "interrupted" && entry.hidden))) {
      workspaceEvents.followQueue(chat, run, store.getQueuedMessages(chat).filter(message => message.asyncQuestionSubmissionId).map(message => message.id))
    }
    workspaceEvents.record(workspace, chat, entry, run)
    if(entry.kind==="assistant_text" && entry.asyncQuestion)followups.question(chat,asyncQuestionKey(entry.asyncQuestion),entry._id)
    if(entry.kind==="result" || entry.kind==="interrupted" ||
        (entry.kind==="assistant_text" && entry.asyncQuestion))
      followups.changed(chat)
  }
  try {
    schedules = new ScheduleService(new ScheduleStore(store.dataDir), { events: store, start: (schedule, run) => agent.tryStartScheduledTurn(schedule, run), changed: () => router?.scheduleBroadcast() })
  } catch {
    schedules?.close()
    schedules = undefined
    console.warn("[schedules] Scheduler unavailable; conversations remain available. Check schedules.sqlite compatibility and permissions.")
  }
  store.setStatisticsListener(chatId => router.scheduleChatStateBroadcast(chatId))
  let maintainingHistory = false
  const storage = storageHandler(store, !!options.dataDir, () => maintainingHistory || agent.hasActiveWork())
  const disposeStatisticsSettings = appSettings.onChange(() => store.syncStatisticsSettings())
  const localHtmlPreviews = createLocalHtmlPreviewManager()
  const previewFiles = new PreviewFiles(id => store.getProject(id)?.localPath)
  followups=new TaskFollowups(workspaceEvents,store,agent,(payload,valid)=>{
    if(!connector)throw Error("Connect unavailable")
    return connector.workspaceOperation(payload,valid)
  },()=>!shuttingDown && !managedUpdate.paused)
  const delegation = new DelegationTools(agent, store, workspaceEvents, previewFiles, remoteOperations, () => actualPort,
    (payload,valid,transfer) => {
      if (!connector) throw new Error("Connect unavailable")
      return connector.workspaceOperation(payload,valid,transfer)
    },followups,()=>connector?.supportsTaskDelivery() ?? false,()=>connector?.status().hostId)
  const results = new TaskResults(store,workspaceEvents,agent)
  followups.resultAccess = {results,selection:delegation.selection}
  try {
    scheduleBridge = new ScheduleToolBridge(schedules, chatId => agent.getScheduleContext(chatId), delegation, results)
  } catch {
    console.warn("[stillon] Local tool bridge unavailable")
  }
  const chunkedUploads = new ChunkedUploads(path.join(store.dataDir, "upload-staging"))
  const previewTargets = new PreviewTargets(path.join(store.dataDir, "preview-targets.json"), (address, owner) => localHtmlPreviews.resolveFile(address, owner), target => previewFiles.authorize(target))
  const previewBrowser = new PreviewBrowser({
    blockedPorts: protectedPreviewPorts,
    resolveFile: async (target, owner) => {
      if (target.kind === "host-html") {
        if (!target.filePath) return localHtmlPreviews.resolveFile(target.address, owner)
        const file = await realpath(target.filePath)
        if (!isWithinPreviewDirectory(path.dirname(target.filePath), file)) throw new Error("Outside HTML preview folder")
        return file
      }
      if (target.kind !== "project-file" || !/\.html?$/iu.test(target.filePath)) throw new Error("Unsupported preview file")
      const project = store.getProject(target.projectId)
      if (!project) throw new Error("Workspace unavailable")
      const root = await realpath(project.localPath)
      const file = await realpath(path.resolve(root, target.filePath))
      if (!isWithinPreviewDirectory(root, file)) throw new Error("Outside workspace")
      return file
    },
  })
  providerCliUpdates = new ProviderCliUpdates({
    ...options.providerCliUpdates,
    onCodexUpdated: () => { void codexModelPolicy.syncModels(true).catch(() => {}) },
    journalDirectory: path.join(store.dataDir, "cli-updates"),
    getEnvironment: async () => { await cliEnvironment.refresh(); return getUpdateEnvironment() },
    reserve: reserveEngine,
  })
  async function reserveEngine() {
    if (terminals.hasRunningSessions() || codexModelPolicy.busy || claudeModelPolicy.busy) throw new Error("Close running terminals and wait for model discovery before updating the CLI.")
    return agent.reserveCliUpdate()
  }
  async function changeSource(save: () => Promise<unknown>) {
    if (switchingSource || providerCliUpdates.busy || providerSetup.busy) throw new Error("Wait for CLI maintenance.")
    switchingSource = true
    try {
      const release = await reserveEngine()
      try { await save() } finally { release() }
    } finally { switchingSource = false }
    void codexModelPolicy.syncModels(true).catch(() => {})
  }
  const providerSetup = createProviderSetup({
    dataDir: store.dataDir, addons, reserve: reserveEngine,
    getEnvironment: async () => { await cliEnvironment.refresh(); return getAgentEnvironment() },
  })
  await providerCliUpdates.initialize()
  const workspaceAvatars = new WorkspaceAvatarsManager(store.dataDir)
  const previewResources = new PreviewResources(LOCAL_PREVIEW_ASSET_PREFIX)
  router = createWsRouter({
    store,
    agent,
    terminals,
    keybindings,
    appSettings,
    codexModelPolicy,
    claudeModelPolicy,
    agentNetwork: {
      readStatus: () => getAgentNetworkStatus(appSettings.getSnapshot().network),
      detect: detectSystemProxy,
      testConnection: (provider) => testAgentNetworkConnection({
        provider,
        settings: appSettings.getSnapshot().network,
      }),
    },
    subscriptionUsage: {
      read: async () => { await cliEnvironment.refresh(); return readSubscriptionUsageSnapshot({ environment: getAgentEnvironment() }) },
    },
    sourceUpgradePrompt,
    schedules,
    remoteOperations,
    llmProvider: {
      read: readLlmProviderSnapshot,
      write: writeLlmProviderSnapshot,
      validate: validateLlmProviderCredentials,
    },
    refreshDiscovery,
    getDiscoveredProjects: () => discoveredProjects,
    isDiscoveryInProgress: () => discoveryRefresh !== null,
    machineDisplayName: () => appSettings.getSnapshot().machineName,
    getBrowserPreviewBlockedPorts: () => [...protectedPreviewPorts()],
  })
  const staleEmptyChatPruneInterval = setInterval(() => {
    if (shuttingDown || managedUpdate.paused) return
    void router.pruneStaleEmptyChats()
      .then(() => router.broadcastSnapshots())
  }, STALE_EMPTY_CHAT_PRUNE_INTERVAL_MS)

  const distDir = path.join(import.meta.dir, "..", "..", "dist", "client")
  const pendingServerOperations = new Set<Promise<void>>()
  const serverOperationAbortController = new AbortController()
  const webUI = await desktopWebUI(distDir, APP_VERSION, serverOperationAbortController.signal)
  let shuttingDown = false

  function trackServerOperation<T>(operation: Promise<T>) {
    const settled = operation.then(
      () => undefined,
      () => undefined,
    )
    pendingServerOperations.add(settled)
    void settled.finally(() => {
      pendingServerOperations.delete(settled)
    })
    return operation
  }

  const MAX_PORT_ATTEMPTS = 20
  let actualPort = port
  function updateBlockers() {
    const reasons = agent.activeWorkReasons()
    if (terminals.hasRunningSessions()) reasons.push("terminal")
    if (pendingServerOperations.size) reasons.push("pending-operation")
    if (codexModelPolicy.busy || claudeModelPolicy.busy) reasons.push("model-policy")
    if (providerCliUpdates.busy) reasons.push("cli-update")
    if (switchingSource) reasons.push("source-switch")
    if (maintainingHistory) reasons.push("history-maintenance")
    return reasons
  }
  let backgroundDiscoveryTimer: ReturnType<typeof setTimeout> | undefined
  let backgroundStart: Promise<void> | undefined
  const managedUpdate = createManagedAppControl({
    instance: process.env.STILLON_UPDATE_INSTANCE,
    secret: process.env.STILLON_UPDATE_SECRET,
    verifying: process.env.STILLON_UPDATE_VERIFYING === "1",
    onResume: () => { void startBackgroundWork().catch(() => console.warn("[stillon] Connect startup failed. Local access remains available.")) },
    busy: updateBlockers,
    chatStatuses: () => agent.getActiveStatuses(),
    maintenanceBusy: () => switchingSource || maintainingHistory || providerCliUpdates.busy,
    shutdown: async interruptWork => { await shutdown(interruptWork); process.emit("SIGTERM") },
  })

  for (let attempt = 0; attempt < MAX_PORT_ATTEMPTS; attempt++) {
    try {
      server = Bun.serve<ClientState>({
        port: actualPort,
        hostname,
        maxRequestBodySize: MAX_REQUEST_BODY_SIZE_BYTES,
        // Keep local previews and reverse-proxy WebSocket connections alive.
        idleTimeout: 120,
        async fetch(req, serverInstance) {
          const requestStartedAt = performance.now()
          if (shuttingDown) {
            return new Response("Server is shutting down", {
              status: 503,
              headers: { Connection: "close" },
            })
          }

          return trackServerOperation((async () => {
            const url = new URL(req.url)
            const ingress = validateIngress(req, { port: serverInstance.port!, hostname, peer: serverInstance.requestIP(req)?.address, secret: localSecret, allowedOrigins })
            if (ingress instanceof Response) return ingress
            const sharedWorkspaceId = ingress.kind === "remote" ? ingress.workspaceId : undefined
            if (sharedWorkspaceId && !workspaceHttpAllowed(url, req.method, sharedWorkspaceId)) return Response.json({ error: "WORKSPACE_ONLY" }, { status: 403 })
            const updateResponse = managedUpdate.handle(req, serverInstance.requestIP(req)?.address)
            if (updateResponse) return updateResponse
            if (managedUpdate.paused && (url.pathname === "/ws" || !["GET", "HEAD"].includes(req.method))) {
              return new Response("StillOn is finishing an update. Reconnect shortly.", { status: 503 })
            }

            if (url.pathname === "/api/workspace-sharing") return await handleWorkspaceSharing(req, ingress, connector, store, team) ?? new Response(null, { status: 404 })
            if (url.pathname.startsWith(LOCAL_PREVIEW_ASSET_PREFIX)) {
              const resource = ["GET", "HEAD"].includes(req.method) ? previewResources.resolve(url.pathname) : null
              if (!resource) return new Response("Preview expired or unavailable", { status: 403 })
              const target = new URL(resource.path, url)
              target.searchParams.set("preview-root", resource.context.directory)
              const response = resource.context.projectId ? await handleProjectFilePreview(req, target, store)
                : await localHtmlPreviews.handleRequest(req, target, { allowCreate: false })
              return response ? previewResources.wrap(response, req, resource.context, resource.filePath) : new Response(null, { status: 404 })
            }
            if (url.pathname.startsWith("/api/connect-local/")) {
              const connectResponse = await handleConnectLocal(req, ingress, connector)
              if (connectResponse) return connectResponse
            }
            if (url.pathname.startsWith("/api/connect-operations/")) {
              if (ingress.kind !== "remote" || req.method !== "GET") return new Response("Forbidden", { status: 403 })
              try { const operation = remoteOperations.get(remoteOperationOwner(ingress), url.pathname.slice("/api/connect-operations/".length)); return Response.json(operation ?? { state: "not-received" }, { headers: { "Cache-Control": "no-store" } }) }
              catch { return Response.json({ error: "OPERATION_EXPIRED" }, { status: 410, headers: { "Cache-Control": "no-store" } }) }
            }
            if (url.pathname === "/auth/status") {
              return auth
                ? auth.handleStatus(req)
                : Response.json(
                    {
                      enabled: false,
                      authenticated: true,
                      cacheScope: "public",
                    },
                    {
                      headers: {
                        "Cache-Control": "no-store",
                      },
                    },
                  )
            }

          if (url.pathname === "/auth/logout") {
            if (req.method !== "POST") {
              return new Response(null, { status: 405, headers: { Allow: "POST" } })
            }

            previewResources.clear()
            previewFiles.clear()
            await previewBrowser.closeScope("local")
            return auth
              ? auth.handleLogout(req)
              : Response.json({ ok: true })
          }

          if (auth && ingress.kind !== "remote") {
            if (url.pathname === "/auth/login") {
              if (req.method === "GET") {
                return auth.redirectToApp(req)
              }
              if (req.method === "POST") {
                return auth.handleLogin(req, "/")
              }
              return new Response(null, { status: 405, headers: { Allow: "GET, POST" } })
            }

            if (url.pathname === "/ws") {
              if (!auth.validateOrigin(req)) {
                return new Response("Forbidden", { status: 403 })
              }
              if (!auth.isAuthenticated(req)) {
                return new Response("Unauthorized", { status: 401 })
              }
            } else if (url.pathname.startsWith("/api/") && !auth.isAuthenticated(req)) {
              return Response.json({ error: "Unauthorized" }, { status: 401 })
            }
          }

          if (url.pathname === "/api/web-ui/check") {
            return checkWebUI(req, ingress, webUI, options.trustProxy ?? false)
          }
          if (url.pathname === "/api/storage") {
            const peer = serverInstance.requestIP(req)
            if (!peer || options.trustProxy || !directRequest(req, ingress.kind, peer.address, serverInstance.port!) ||
                !await browserSocket(peer.port, serverInstance.port!)) return new Response("Forbidden", { status: 403 })
            return storage(req)
          }

          if (url.pathname === "/ws") {
            const upgraded = serverInstance.upgrade(req, {
              data: {
                chunkTransport: url.searchParams.get(SOCKET_TRANSPORT_QUERY) === "1",
                sharedTaskOperationId: ingress.kind === "remote" && ingress.workspaceId && ingress.actorId && ingress.actorId !== ingress.ownerId
                  ? req.headers.get(REMOTE_TASK_HEADER) ?? undefined : undefined,
                fileSource: ingress.kind === "remote" && ingress.workspaceId && ingress.actorId === ingress.ownerId
                  ? req.headers.get(REMOTE_FILE_SOURCE_HEADER) ?? undefined : undefined,
                canOpenHostFiles: ingress.kind === "local",
                canManageSchedules: ingress.kind === "local" || (ingress.kind === "remote" && !ingress.workspaceId),
                canReadWorkspaceInbox: ingress.kind === "local" || (ingress.kind === "remote" && !ingress.workspaceId),
                subscriptions: new Map(),
                snapshotSignatures: new Map(),
                ...(ingress.kind === "remote" ? { remoteOwnerId: remoteOperationOwner(ingress), workspaceId: ingress.workspaceId } : {}),
              },
            })
            return upgraded ? undefined : new Response("WebSocket upgrade failed", { status: 400 })
          }

          const scheduleDelete = /^\/api\/projects\/([^/]+)\/schedules\/([^/]+)$/.exec(url.pathname)
          if (scheduleDelete) {
            if (!(ingress.kind === "local" || (ingress.kind === "remote" && !ingress.workspaceId))) return Response.json({ error: "OWNER_ONLY" }, { status: 403 })
            if (req.method !== "DELETE") return new Response(null, { status: 405, headers: { Allow: "DELETE" } })
            if (!req.headers.has("origin") || (auth && ingress.kind !== "remote" && !auth.validateOrigin(req))) return new Response("Forbidden", { status: 403 })
            if (!schedules) return Response.json({ error: "Scheduler unavailable" }, { status: 503 })
            try {
              return Response.json(schedules.deleteFromWorkspace(decodeURIComponent(scheduleDelete[1]!), decodeURIComponent(scheduleDelete[2]!), await req.json()), { headers: { "Cache-Control": "no-store" } })
            } catch (error) {
              const message = error instanceof Error ? error.message : ""
              if (message.includes("Schedule changed")) return Response.json({ error: "任务已变化，请刷新后再删除。" }, { status: 409 })
              if (message.includes("not found")) return Response.json({ error: "任务不存在，请刷新列表。" }, { status: 404 })
              return Response.json({ error: "删除失败，请刷新后重试。" }, { status: 400 })
            }
          }

          const scheduleList = /^\/api\/projects\/([^/]+)\/schedules$/.exec(url.pathname)
          if (scheduleList) {
            if (!(ingress.kind === "local" || (ingress.kind === "remote" && !ingress.workspaceId))) return Response.json({ error: "OWNER_ONLY" }, { status: 403 })
            if (req.method === "GET" && url.searchParams.get("entry") === "1") {
              const project = store.getProject(decodeURIComponent(scheduleList[1]!))
              if (!project) return new Response(null, { status: 404 })
              return Response.json({ missing: await needsWorkspaceEntry(project.localPath) }, {headers:{"Cache-Control":"no-store"}})
            }
            // Old clients must not mistake a schedules snapshot for a list of Dreaming targets.
            if (url.searchParams.get("dreaming") === "1") return new Response(null, { status: 410 })
            if (req.method !== "GET") return new Response(null, { status: 405 })
            if (!schedules) return Response.json({ error: "Scheduler unavailable" }, { status: 503 })
            try { return Response.json(schedules.snapshot(decodeURIComponent(scheduleList[1]!)), { headers: { "Cache-Control": "no-store" } }) }
            catch { return Response.json({ error: "Schedules unavailable for this workspace" }, { status: 404 }) }
          }

          if (url.pathname.startsWith("/api/agent/v1/")) {
            if (ingress.kind !== "local") return new Response(null,{status:403})
            return await localAgent(req,url,store,agent,workspaceEvents,previewFiles,remoteOperations)
          }
          if(url.pathname==="/api/workspace-targets" && req.method==="GET"){
            if(!(ingress.kind==="local" || (ingress.kind==="remote" && !ingress.workspaceId)))return new Response(null,{status:403})
            try {
              const headers = { "Cache-Control": "no-store" }
              const valid = () => !shuttingDown && !req.signal.aborted
              const hostId = url.searchParams.get("hostId") ?? undefined
              if (url.searchParams.has("connected") || (hostId !== undefined && !/^[a-f0-9]{32}$/.test(hostId)))
                return new Response(null, {status:400})
              const recent = url.searchParams.get("recent")
              if (recent !== null) {
                if (!store.getProject(recent) || hostId || url.searchParams.has("computers"))
                  return new Response(null, {status:400})
                return Response.json(delegation.selection.recent(recent), { headers })
              }
              if (url.searchParams.has("computers")) {
                const data = connector?.status().hostId ? await delegation.selection.computers(valid) : { computers: [] }
                return Response.json(data, { headers })
              }
              return Response.json(await delegation.selection.targets(hostId, valid), { headers })
            }catch{return new Response(null,{status:503})}
          }
          const dispatchPath=/^\/api\/chats\/([^/]+)\/workspace-dispatch$/.exec(url.pathname)
          if(dispatchPath){
            const chat=dispatchPath[1]!
            if(!(ingress.kind==="local" || (ingress.kind==="remote" && !ingress.workspaceId)))return new Response(null,{status:403})
            const source=store.getChat(chat)
            if(!source || source.archivedAt)return new Response(null,{status:404})
            if(req.method==="GET") {
              // Only the owner endpoint may resolve a local parent. Remote notices
              // intentionally contain no project name or source conversation URL.
              const origins=workspaceEvents.origins(chat).map(({message,parent})=>{
                const source=parent ? store.getChat(parent) : null
                const project=source && !source.archivedAt ? store.getProject(source.projectId) : null
                return {message, label:project ? catalogEntry(project).title : (parent ? "Another workspace" : "Remote workspace"),
                  url:project && parent ? "/chat/"+encodeURIComponent(parent) : undefined}
              })
              const activity = workspaceEvents.activity(chat)
              return Response.json({changeEvents:1,origins,...(activity.length ? {activity} : {}),connection:delegation.selection.connection(chat),proposal:delegation.selection.proposal(chat),cards:followups.cards(chat),
                links:workspaceEvents.delegationLinks(chat).filter(l=>!followups.tracked(chat,l.task)).map(({url,label,task})=>({url,label,task}))},
                {headers:{"Cache-Control":"no-store"}})
            }
            if(req.method!=="POST" || !req.headers.has("origin") || !req.headers.get("content-type")?.startsWith("application/json") ||
               Number(req.headers.get("content-length")??Infinity)>65536 || managedUpdate.paused)return new Response(null,{status:403})
            try{
              const body=await req.json()
              if (typeof body?.disconnect === "string") {
                delegation.disconnect(chat, body)
                return Response.json({ok:true})
              }
              if(typeof body?.proposal==="string" && typeof body.allow==="boolean"){
                delegation.selection.answer(chat,body.proposal,body.allow)
                return Response.json({ok:true})
              }
              if (body?.select === true) {
                if (!scheduleBridge) return Response.json({error:"Workspace tools unavailable."},{status:503})
                return Response.json(await delegation.choose(chat, body))
              }
              if (body?.session === true) return Response.json(await delegation.authorize(chat,body))
              return Response.json(await delegation.sendSelection(chat,body))
            }catch(error){
              const reason=error instanceof Error?error.message:""
              return Response.json({error:reason==="INVALID_ATTACHMENTS"?"Files changed or exceed 10 MiB. Attach them again before sharing.":reason==="CONVERSATION_BUSY"?"Workspace is busy. Try again later.":reason==="WORKSPACE_CHANGED" ? "Could not authorize this workspace. Select it again." : "Could not confirm delivery. Check the destination before retrying."},{status:409})
            }
          }
          const taskCards=/^\/api\/chats\/([^/]+)\/task-deliveries$/.exec(url.pathname)
          if(taskCards){
            if(!(ingress.kind==="local" || (ingress.kind==="remote" && !ingress.workspaceId)))return new Response(null,{status:403})
            const parent=taskCards[1]!
            if(!store.getChat(parent))return new Response(null,{status:404})
            if(req.method==="POST"){
              if(!req.headers.has("origin") || !req.headers.get("content-type")?.startsWith("application/json") ||
                Number(req.headers.get("content-length")??Infinity)>65536 || managedUpdate.paused)return new Response(null,{status:403})
              try{await followups.control(parent,await req.json())}catch{return new Response(null,{status:409})}
              workspaceEvents.inboxChanged(parent)
            }else if(req.method!=="GET")return new Response(null,{status:405})
            return Response.json(followups.cards(parent),{headers:{"Cache-Control":"no-store"}})
          }
          const delegationLinks = /^\/api\/chats\/([^/]+)\/delegations$/.exec(url.pathname)
          if (delegationLinks && req.method === "GET") {
            if (!(ingress.kind === "local" || (ingress.kind === "remote" && !ingress.workspaceId)))
              return new Response(null,{status:403})
            const parent = delegationLinks[1]!
            if (!store.getChat(parent)) return new Response(null,{status:404})
            const links = workspaceEvents.delegationLinks(parent).map(({url,label,turns}) => ({url,label,turns}))
            return Response.json(links,{headers:{"Cache-Control":"no-store"}})
          }
          const attachmentTask=/^\/api\/projects\/([^/]+)\/agent-task$/.exec(url.pathname)
          if (attachmentTask) {
            const workspace=attachmentTask[1]!
            const digest=req.headers.get(REMOTE_TASK_UPLOAD_HEADER)
            const host=connector?.status().hostId
            if (req.method!=="POST" || ingress.kind!=="remote" || !ingress.actorId || !host ||
                ingress.workspaceId!==workspace || !digest || managedUpdate.paused) return new Response(null,{status:403})
            const shared=ingress.actorId!==ingress.ownerId
            return receiveWorkspaceTask(req,digest,workspace,remoteOperationOwner(ingress),shared,
              (member,epoch,requireFull)=>connector?.status().hostId===host &&
                Number(req.headers.get(REMOTE_EXPIRY_HEADER))>Date.now() && !managedUpdate.paused &&
                (!shared || (!!member && team.epoch(host,workspace,member)===epoch && (!requireFull || team.full(host,workspace,member)))),store,agent,remoteOperations)
          }
          const agentFile = /^\/api\/projects\/([^/]+)\/agent-(files|download)$/.exec(url.pathname)
          if (agentFile && req.method==="GET") {
            if (ingress.kind!=="remote" || !ingress.actorId || ingress.workspaceId!==agentFile[1])
              return new Response(null,{status:403})
            return await agentFiles(req,url,store,previewFiles,agentFile[1]!,JSON.stringify([ingress.ownerId,ingress.actorId,url.searchParams.get("grant")]),agentFile[2]==="download")
          }
          if (url.pathname === "/api/workspace-catalog" && req.method === "GET") {
            return Response.json(workspaceCatalog(store).map(w=>({...w,taskUploads:1})), { headers: { "Cache-Control": "no-store" } })
          }
          const workspaceRead = /^\/api\/projects\/([^/]+)\/agent-read\/(conversations|messages|presets|events|introduction|browse)$/.exec(url.pathname)
          if (workspaceRead && req.method === "GET") {
            const projectId = decodeURIComponent(workspaceRead[1]!)
            const project = store.getProject(projectId)
            if (!project) return new Response(null, { status: 404 })
            const response = (data: unknown) => Response.json(data, { headers: { "Cache-Control": "no-store" } })
            if (workspaceRead[2] === "introduction") {
              const member = url.searchParams.get("teamMember")
              const host = connector?.status().hostId
              const allowed = host && member && ingress.kind === "remote" && ingress.workspaceId === projectId &&
                ingress.actorId !== ingress.ownerId && team.allows(host,projectId,member)
              const entry = catalogEntry(project)
              const duplicate = url.searchParams.has("checkName") && workspaceCatalog(store)
                .some(other => other.id !== projectId && other.title === entry.title)
              return response({...entry, ...(duplicate ? {duplicate:true} : {}), taskUploads:1, browse:1,
                ...(allowed && team.full(host,projectId,member) ? {teamBrowse:1} : {}), ...(allowed ? {teamAt:1, teamDelivery:1, consentEpoch:team.epoch(host,projectId,member)} : {})})
            }
            if (workspaceRead[2] === "browse") {
              if (ingress.kind !== "remote" || !ingress.actorId || ingress.workspaceId !== projectId)
                return new Response(null,{status:403})
              const host = connector?.status().hostId
              const member = req.headers.get(REMOTE_TASK_REPLY_MEMBER_HEADER)
              const epoch = url.searchParams.get("epoch")
              const grant = url.searchParams.get("grant")
              const valid = () => host && connector?.status().hostId === host && !req.signal.aborted &&
                (ingress.actorId === ingress.ownerId || (member && team.full(host,projectId,member) &&
                  team.epoch(host,projectId,member) === epoch))
              if (!valid() || !grant) return new Response(null,{status:403})
              let input
              try { input = browseInput.parse(JSON.parse(url.searchParams.get("input") ?? "")) }
              catch { return new Response(null,{status:400}) }
              const result = await browseWorkspace(req,input,projectId,store,agent,previewFiles,
                JSON.stringify([host,ingress.ownerId,ingress.actorId,member,epoch,grant]))
              if (valid()) return result
              await result.body?.cancel()
              return new Response(null,{status:403})
            }
            if (workspaceRead[2] === "events") {
              const taskRun = url.searchParams.get("taskRun")
              if (taskRun) {
                const chat = url.searchParams.get("chat") ?? ""
                if (store.getChat(chat)?.projectId !== projectId) return new Response(null,{status:404})
                if (url.searchParams.has("resultGrant")) {
                  const scope=url.searchParams.get("resultGrant")!
                  const index=url.searchParams.get("attachmentId")
                  const host=connector?.status().hostId
                  const member=req.headers.get(REMOTE_TASK_REPLY_MEMBER_HEADER)
                  const epoch=url.searchParams.get("epoch")
                  if (ingress.kind!=="remote" || !ingress.actorId || ingress.workspaceId!==projectId ||
                      (ingress.actorId!==ingress.ownerId && (!host || !member || !epoch || !team.full(host,projectId,member) ||
                        team.epoch(host,projectId,member)!==epoch)) ||
                      !/^[0-9a-f]{64}$/.test(scope) ||
                      (index!==null && !/^(0|[1-9][0-9]?)$/.test(index)) || req.signal.aborted || managedUpdate.paused)
                    return new Response(null,{status:403})
                  return results.read(projectId,chat,taskRun,scope,index===null ? undefined : Number(index))
                }
                if(url.searchParams.get("follow")==="1"){
                  if (ingress.kind !== "remote" || ingress.workspaceId !== projectId) return new Response(null, {status:403})
                  if (ingress.actorId === ingress.ownerId) return response(await followups.read(projectId,chat,taskRun))
                  const member = req.headers.get(REMOTE_TASK_REPLY_MEMBER_HEADER)
                  const host = connector?.status().hostId
                  if (!member || !host || !team.allows(host, projectId, member)) return new Response(null, {status:403})
                  const snapshot = await followups.read(projectId, chat, taskRun)
                  if (connector?.status().hostId !== host || !team.allows(host, projectId, member)) return new Response(null, {status:403})
                  return response(snapshot)
                }
                const pending = store.getQueuedMessages(chat).map(message => message.id)
                const progress = workspaceEvents.progress(projectId,chat,taskRun,pending)
                if (url.searchParams.get("result") === "1" && progress.last?.type.startsWith("run.")) {
                  const text = await taskText(store,chat,progress.last,progress.answer)
                  if (store.getChat(chat)?.projectId !== projectId) return new Response(null,{status:404})
                  return response({progress,text})
                }
                return response({progress})
              }
              const raw = url.searchParams.get("after")
              if (raw !== null && (!/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw)))) return new Response(null,{status:400})
              return response({...workspaceEvents.page(projectId,raw === null ? null : Number(raw)),taskDelivery:1,taskUploads:1,taskResults:1,browse:1})
            }
            if (workspaceRead[2] === "conversations") {
              const id = url.searchParams.get("chat")
              if (id !== null) {
                const match = conversationSummary(store,agent,projectId,id)
                return response(match ? [match] : [])
              }
              return response(store.listChatsByProject(projectId).map(({ id, title, provider, updatedAt }) =>
                ({ id, title, provider, updatedAt, runId:agent.getActiveRunId(id) })))
            }
            if (workspaceRead[2] === "presets") {
              const presets = normalizeQuickCommands(appSettings.getSnapshot().quickCommands)
              return response({ global: presets.global, workspace: presets.workspaces[projectId] ?? [] })
            }
            const chat = store.getChat(url.searchParams.get("chat") ?? "")
            if (!chat || chat.archivedAt || chat.projectId !== projectId) return new Response(null, { status: 404 })
            const before = url.searchParams.get("before")
            return response(before ? await store.getMessagesPageBefore(chat.id, before, 20)
              : await store.getRecentMessagesPage(chat.id, 20, 256 * 1024))
          }

          if (url.pathname === "/api/sidebar-view") {
            if (req.method !== "GET") return new Response(null, { status: 405, headers: { Allow: "GET" } })
            const settings = appSettings.getSnapshot()
            return Response.json({
              machineName: settings.machineName,
              workspaceCollapsed: sharedWorkspaceId ? Object.fromEntries(Object.entries(settings.workspaceCollapsed ?? {}).filter(([id]) => id === sharedWorkspaceId)) : settings.workspaceCollapsed,
              workspaceCollapseVersions: sharedWorkspaceId ? Object.fromEntries(Object.entries(settings.workspaceCollapseVersions ?? {}).filter(([id]) => id === sharedWorkspaceId)) : settings.workspaceCollapseVersions,
            }, { headers: { "Cache-Control": "no-store" } })
          }

          if (url.pathname === "/health") {
            return Response.json({ ok: true, port: actualPort,
              ...(url.searchParams.get("update-setup") === "1" ? { managedUpdateProtocol: 1,
                runtimeProfile: getRuntimeProfile(),
                busy: updateBlockers().length > 0 } : {}),
              ...(managedUpdate.instance ? { updateInstance: managedUpdate.instance, updateProtocol: 1, updateReady: !managedUpdate.paused, version: APP_VERSION } : {}),
            })
          }

          if (["/api/claude/model-policy", "/api/claude/model-policy/discover", "/api/claude/model-policy/apply"].includes(url.pathname)) {
            const reading = url.pathname === "/api/claude/model-policy"
            const method = reading ? "GET" : "POST"
            if (req.method !== method) return new Response(null, { status: 405, headers: { Allow: method } })
            // validateIngress has already checked the remote owner and signed adapter identity.
            if (!reading && ingress.kind !== "remote" && (auth ? !auth.validateOrigin(req)
              : req.headers.has("origin") && req.headers.get("origin") !== url.origin)) {
              await req.arrayBuffer().catch(() => undefined)
              return Response.json({ error: "Forbidden" }, { status: 403 })
            }
            try {
              const result = reading ? claudeModelPolicy.getSnapshot()
                : url.pathname.endsWith("/discover") ? await claudeModelPolicy.discover()
                  : await claudeModelPolicy.apply(await req.json())
              return Response.json(result, { headers: { "Cache-Control": "no-store" } })
            } catch (error) {
              return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 400, headers: { "Cache-Control": "no-store" } })
            }
          }

          if (["/api/codex/model-policy", "/api/codex/model-policy/refresh", "/api/codex/model-policy/restore", "/api/codex/model-policy/discover", "/api/codex/model-policy/apply"].includes(url.pathname)) {
            const reading = url.pathname === "/api/codex/model-policy"
            const method = reading ? "GET" : "POST"
            if (req.method !== method) return new Response(null, { status: 405, headers: { Allow: method } })
            if (!reading && (auth ? !auth.validateOrigin(req)
              : req.headers.has("origin") && req.headers.get("origin") !== url.origin)) {
              return Response.json({ error: "Forbidden" }, { status: 403 })
            }
            try {
              const snapshot = reading ? codexModelPolicy.getSnapshot()
                : url.pathname.endsWith("/discover") ? await codexModelPolicy.discover()
                  : url.pathname.endsWith("/apply") ? await codexModelPolicy.applySelection(await req.json())
                  : url.pathname.endsWith("/refresh") ? await codexModelPolicy.refresh()
                  : await codexModelPolicy.restore((await req.json()).target)
              return Response.json(snapshot, { headers: { "Cache-Control": "no-store" } })
            } catch (error) {
              return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 400 })
            }
          }

          if (url.pathname === "/api/addons/gemini/models" || url.pathname === "/api/addons/agy/models") {
            if (req.method !== "POST") return new Response(null, { status: 405 })
            if (sharedWorkspaceId || (ingress.kind !== "remote" && (ingress.kind !== "local" ||
                !req.headers.has("origin") || (auth ? !auth.validateOrigin(req) : req.headers.get("origin") !== url.origin))))
              return new Response(null, { status: 403 })
            try {
              await addons.refreshAcpModels(url.pathname.includes("/agy/") ? "agy" : "gemini", url.searchParams.get("force") === "1")
              return Response.json({ ok: true })
            } catch {
              return Response.json({ error: "Check CLI sign-in and retry." }, { status: 409 })
            }
          }
          const addonResponse = await handleProviderAddons(req, url, addons, ingress.kind === "local")
          if (addonResponse) return addonResponse
          if (url.pathname === "/api/codex-sources") {
            if (ingress.kind !== "local" && !(ingress.kind === "remote" && !ingress.workspaceId))
              return new Response(null, { status: 403 })
            const headers = { "Cache-Control": "no-store" }
            if (req.method === "GET") {
              try { return Response.json(await sources.list(), { headers }) }
              catch { return Response.json({ error: "Unable to inspect Codex sources." }, { status: 409 }) }
            }
            if (req.method !== "POST") return new Response(null, { status: 405 })
            const body = await req.text()
            if (!(auth ? auth.validateOrigin(req) && req.headers.has("origin") : req.headers.get("origin") === url.origin))
              return new Response(null, { status: 403 })
            let input
            try { input = body.length < 200 && JSON.parse(body) } catch { return new Response(null, { status: 400 }) }
            if (typeof input?.id !== "string" || !/^[a-f0-9]{64}$/u.test(input.id) || Object.keys(input).length !== 1)
              return Response.json({ error: "Choose a listed CLI." }, { status: 400 })
            try {
              await sources.select(input.id, changeSource)
              return Response.json({ saved: true }, { headers })
            } catch { return Response.json({ error: "Check that the source is available, finish active work and close terminals, then refresh and retry." }, { status: 409 }) }
          }
          const cliUpdateResponse = await handleProviderCliUpdates(req, url, providerCliUpdates,
            request => request.headers.has("origin") && (!auth || auth.validateOrigin(request)))
          if (cliUpdateResponse) return cliUpdateResponse
          if (providerCliUpdates.busy && req.method === "POST" && url.pathname.startsWith("/api/provider-setup/")) {
            await req.arrayBuffer().catch(() => undefined)
            return Response.json({ error: "Wait for the CLI update to finish before changing provider setup." }, { status: 409 })
          }
          if (ingress.kind === "local" && req.method === "POST" && /^\/api\/provider-setup\/codex\/(managed|mirror|browser)$/.test(url.pathname)) {
            serverInstance.timeout(req, 300)
          }
          const providerSetupResponse = await handleProviderSetupRequest(req, url, {
            local: ingress.kind === "local", setup: providerSetup, settings: {
              set: (provider, file) => provider === "codex" && url.pathname.endsWith("/executable")
                ? changeSource(() => providerCliSettings.set(provider, file)) : providerCliSettings.set(provider, file),
            },
            validateOrigin: request => auth ? auth.validateOrigin(request) : request.headers.get("origin") === url.origin,
          })
          if (providerSetupResponse) return providerSetupResponse

          if (sharedWorkspaceId && url.pathname === "/api/appearance/avatars") {
            const snapshot = await workspaceAvatars.snapshot()
            return Response.json({ ...snapshot, config: { ...snapshot.config, workspaces: Object.fromEntries(Object.entries(snapshot.config.workspaces).filter(([id]) => id === sharedWorkspaceId)) } }, { headers: { "Cache-Control": "no-store" } })
          }
          const avatarsResponse = await handleWorkspaceAvatars(req, workspaceAvatars, {
            workspaceExists: id => Boolean(store.getProject(id)),
            // Ingress already validated the browser origin against the declared
            // origins. An HTTPS proxy legitimately uses an HTTP upstream URL.
            validateOrigin: request => Boolean(request.headers.get("origin")) && (!auth || auth.validateOrigin(request)),
          })
          if (avatarsResponse) return avatarsResponse
          const appearanceResponse = await handleAppearanceRequest(req, url, {
            dataDir: store.dataDir,
            getAppearance: () => appSettings.getSnapshot().appearance,
            // Ingress has already checked the declared browser origin, including
            // HTTPS proxies and authenticated Connect requests.
            validateOrigin: request => Boolean(request.headers.get("origin")) && (!auth || auth.validateOrigin(request)),
          })
          if (appearanceResponse) return appearanceResponse

          const previewOwner = ingress.kind === "remote" ? sharedWorkspaceId ? `${ingress.ownerId}:workspace:${sharedWorkspaceId}` : ingress.ownerId : "local"
          if ((url.pathname.startsWith("/api/preview-targets") || url.pathname.startsWith("/api/preview-browser") || url.pathname.startsWith("/api/file-previews")) && ingress.kind === "external" && !auth) {
            return Response.json({ error: "Preview access requires local access, Connect or application authentication." }, { status: 403 })
          }
          if (url.pathname.startsWith("/api/preview-browser") && ingress.kind === "remote"
            && (!req.headers.get(REMOTE_SESSION_HEADER) || !req.headers.get(REMOTE_EXPIRY_HEADER))) {
            return Response.json({ error: "Update the StillOn remote adapter before using isolated previews." }, { status: 409 })
          }
          const previewScope = ingress.kind === "remote" ? previewOwner + ":" + req.headers.get(REMOTE_SESSION_HEADER) : "local"
          const targetResponse = await previewTargets.handle(req, url, previewOwner, id => (!sharedWorkspaceId || id === sharedWorkspaceId) && Boolean(store.getProject(id)), id => store.getProject(id)?.localPath)
          if (targetResponse) return targetResponse
          if (url.pathname === "/api/link-capabilities" && req.method === "GET") return Response.json({
            local: ingress.kind === "local", isMac: process.platform === "darwin", filePreviewProtocol: FILE_PREVIEW_PROTOCOL,
          }, { headers: { "Cache-Control": "no-store" } })
          const fileRequest = /^\/api\/(?:preview-targets|file-previews)\/([\w-]{32})\/(content|action|entry|resource|link)(\/.*)?$/u.exec(url.pathname)
          if (fileRequest) {
            // A rejected POST must not leave unread bytes on a reused frp stream.
            // Read once even when authorization prevents parsing or execution.
            const payload = req.method === "POST" ? await req.text().catch(() => undefined) : undefined
            const entry = previewTargets.get(fileRequest[1]!, previewOwner)
            if (!entry) return Response.json({ error: "File authorization expired. Reopen the original link." }, { status: 410 })
            const operation = fileRequest[2]
            if (operation === "link" && req.method === "POST") {
              try {
                const body = JSON.parse(payload ?? "")
                if (typeof body?.address !== "string") return Response.json({ error: "Invalid file link." }, { status: 400 })
                const linked = await previewFiles.linkedAddress(entry.target, body.address, entry.projectId)
                const registration = new Request(new URL("/api/preview-targets", url), { method: "POST", body: JSON.stringify({ address: linked.address, projectId: entry.projectId }) })
                const result = await previewTargets.handle(registration, new URL(registration.url), previewOwner, id => Boolean(store.getProject(id)), undefined, linked.directory)
                if (!result?.ok) return result ?? new Response("Link unavailable", { status: 403 })
                return Response.json({ address: linked.address })
              } catch (error) { return Response.json({ error: (error as Error).message }, { status: error instanceof FileAccessError ? error.status : 403 }) }
            }
            if (operation === "content" && ["GET", "HEAD"].includes(req.method)) return previewFiles.content(req, entry.target, url.searchParams.get("download") === "1")
            if (operation === "action" && req.method === "POST") {
              if (ingress.kind !== "local") return Response.json({ error: "Host actions are available only on this computer." }, { status: 403 })
              try { await previewFiles.action(entry.target, JSON.parse(payload ?? "").action); return Response.json({ ok: true }) }
              catch (error) { return Response.json({ error: (error as Error).message }, { status: 400 }) }
            }
            if (operation === "entry" && req.method === "POST") {
              if (ingress.kind === "external") return Response.json({ error: "Direct HTML file previews require loopback access or an updated Connect gateway with an isolated file origin." }, { status: 409 })
              try {
                const file = await previewFiles.resolve(entry.target)
                if (!/\.html?$/iu.test(file)) return Response.json({ error: "An HTML document is required." }, { status: 415 })
                if (ingress.kind === "remote") return Response.json({ protocol: FILE_PREVIEW_PROTOCOL, path: previewFiles.entryPath(entry.target, file), scopeKey: previewFiles.scopeKey(file, previewFiles.directory(entry.target, file)) })
                const previewUrl = await previewFiles.localEntry(entry.target, previewOwner, url.origin, () => !shuttingDown && (!auth || auth.isAuthenticated(req)))
                return Response.json({ protocol: FILE_PREVIEW_PROTOCOL, url: previewUrl })
              } catch (error) { return Response.json({ error: (error as Error).message }, { status: error instanceof FileAccessError ? error.status : 403 }) }
            }
            if (operation === "resource" && ingress.kind === "remote") {
              try { const file = await previewFiles.resolve(entry.target); if (!/\.html?$/iu.test(file)) return new Response("Only HTML documents authorize a resource directory.", { status: 403 }); return previewFiles.resource(req, previewFiles.directory(entry.target, file), fileRequest[3] ?? "/", url.origin) }
              catch (error) { return Response.json({ error: (error as Error).message }, { status: 403 }) }
            }
            return new Response("Method not allowed", { status: 405 })
          }
          const previewBrowserResponse = await previewBrowser.handle(req, url, { owner: previewOwner, scope: previewScope,
            expiresAt: ingress.kind === "remote" ? Number(req.headers.get(REMOTE_EXPIRY_HEADER)) : undefined,
            target: id => previewTargets.get(id, previewOwner) })
          if (previewBrowserResponse) return previewBrowserResponse

          const browserPreviewProxyResponse = await handleBrowserPreviewProxy(req, url, {
            blockedPorts: [actualPort],
            signal: serverOperationAbortController.signal,
          })
          if (browserPreviewProxyResponse) {
            return browserPreviewProxyResponse
          }

          const uploadOwner = ingress.kind === "remote" ? remoteOperationOwner(ingress) : "local"
          const uploadResponse = await handleProjectUpload(req, url, store, { maxUploadSizeBytes }, chunkedUploads, uploadOwner)
          if (uploadResponse) {
            return uploadResponse
          }

          const deleteUploadResponse = await handleProjectUploadDelete(req, url, store)
          if (deleteUploadResponse) {
            return deleteUploadResponse
          }

          const attachmentContentResponse = await handleAttachmentContent(req, url, store)
          if (attachmentContentResponse) {
            return attachmentContentResponse
          }

          const projectTreeResponse = await handleProjectTree(req, url, store)
          if (projectTreeResponse) return projectTreeResponse

          const removal = /^\/api\/projects\/([a-zA-Z0-9_-]+)\/artifacts\/remove$/.exec(url.pathname)
          if (removal) {
            if (req.method !== "POST" || sharedWorkspaceId || !req.headers.has("origin") ||
                (ingress.kind !== "remote" && (auth ? !auth.validateOrigin(req) : req.headers.get("origin") !== url.origin)))
              return new Response(null, { status: 403 })
            return removeOutput(req, store, removal[1]!)
          }
          const projectArtifactsResponse = await handleProjectArtifacts(req, url, store)
          if (projectArtifactsResponse) return projectArtifactsResponse

          const projectFilePreviewResponse = await handleProjectFilePreview(req, url, store)
          if (projectFilePreviewResponse) {
            const target = projectPreviewTarget(url.pathname)
            if (ingress.kind !== "remote" && target && projectFilePreviewResponse.ok
              && projectFilePreviewResponse.headers.get("content-type")?.includes("text/html")) {
              return previewResources.wrap(projectFilePreviewResponse, req, previewResources.create(target.projectId, target.filePath), target.filePath)
            }
            return projectFilePreviewResponse
          }

          const projectFileContentResponse = await handleProjectFileContent(req, url, store)
          if (projectFileContentResponse) {
            return projectFileContentResponse
          }

          const localHtmlPreviewResponse = await localHtmlPreviews.handleRequest(req, url, {
            allowCreate: Boolean(auth) || isLoopbackBindHost(url.hostname),
            owner: previewOwner,
          })
          if (localHtmlPreviewResponse) {
            const target = localHtmlPreviewTarget(url.pathname)
            if (ingress.kind !== "remote" && target && localHtmlPreviewResponse.ok && localHtmlPreviewResponse.headers.get("content-type")?.includes("text/html")) {
              return previewResources.wrap(localHtmlPreviewResponse, req, previewResources.createLocalHtml(target.prefix, target.filePath), target.filePath)
            }
            return localHtmlPreviewResponse
          }

          const localFileContentResponse = await handleLocalFileContent(req, url, {
            allowRead: Boolean(auth) || isLoopbackBindHost(url.hostname),
          })
          if (localFileContentResponse) {
            return localFileContentResponse
          }

          return (!managedUpdate.paused && webUI?.serve(req, url)) || serveStaticAsset(distDir, req, url.pathname)
          })()).then(response => appendHttpTiming(response, "host", requestStartedAt))
        },
        websocket: {
          open(ws) {
            router.handleOpen(ws)
          },
          message(ws, raw) {
            if (shuttingDown) return
            if (managedUpdate.paused) { ws.close(1012, "StillOn is updating"); return }
            void trackServerOperation(router.handleMessage(ws, raw))
          },
          close(ws) {
            router.handleClose(ws)
          },
        },
      })
      actualPort = server.port!
      protectPreviewPort(actualPort)
      break
    } catch (err: unknown) {
      const isAddrInUse =
        err instanceof Error && "code" in err && (err as NodeJS.ErrnoException).code === "EADDRINUSE"
      if (!isAddrInUse || strictPort || attempt === MAX_PORT_ATTEMPTS - 1) {
        throw err
      }
      console.log(`Port ${actualPort} is in use, trying ${actualPort + 1}...`)
      actualPort++
    }
  }

  // Verification permits health and static resources only. The authenticated
  // resume after the durable commit releases scheduled work and Connect once.
  function startBackgroundWork() {
    return backgroundStart ??= (async () => {
      if (shuttingDown) return
      void providerCliUpdates.recoverInterrupted()
      backgroundDiscoveryTimer = setTimeout(() => { void refreshDiscovery() }, BACKGROUND_PROJECT_DISCOVERY_DELAY_MS)
      schedules?.start()
      connector = await createConnector({ ...options.connect, followups, collaboration: delegation.selection.retired,
        origin: options.connect?.origin ?? process.env.STILLON_CONNECT_ORIGIN,
        dataDir: store.dataDir, localSecret, targetOrigin: `http://${hostname === "::" ? "[::1]" : hostname === "0.0.0.0" ? "127.0.0.1" : hostname}:${actualPort}`,
        name: () => appSettings.getSnapshot().machineName,
        workspaces: () => [...store.state.projectsById.values()].filter(p => !p.deletedAt).map(p => ({ id: p.id, title: (p.sidebarTitle ?? p.title).replace(/[\u0000-\u001f]/g, " ").trim().slice(0, 256) || "Workspace" })) })
      if (!shuttingDown) followups.schedule()
    })()
  }
  if (!managedUpdate.paused) await startBackgroundWork()

  const idleHistory = !options.dataDir && managedUpdate.instance
    ? historyMaintenance(store, managedUpdate.instance, () =>
        shuttingDown || managedUpdate.paused || agent.hasActiveWork() || terminals.hasRunningSessions() ||
        pendingServerOperations.size > 1 || providerCliUpdates.busy)
    : undefined
  const historyTimer = idleHistory && setInterval(() => {
    if (maintainingHistory || shuttingDown || managedUpdate.paused || pendingServerOperations.size) return
    maintainingHistory = true
    // A missing or inconsistent record defers optional maintenance. Tracking
    // the operation prevents the updater pausing the service during a write.
    void trackServerOperation(idleHistory().catch(() => {}).finally(() => { maintainingHistory = false }))
  }, 60_000)
  historyTimer?.unref()

  let shutdownPromise: Promise<void> | null = null
  const shutdown = (interruptWork = false) => {
    if (shutdownPromise) return shutdownPromise

    shutdownPromise = (async () => {
      shuttingDown = true
      clearInterval(historyTimer)
      // Stop interactive work before waiting for handlers that depend on it.
      const closingListener = interruptWork ? stopConnectListener(server) : undefined
      if (interruptWork) {
        serverOperationAbortController.abort()
        terminals.closeAll()
      }
      const stoppingAgent = interruptWork ? agent.shutdown() : undefined
      await schedules?.stop()
      clearTimeout(backgroundDiscoveryTimer)
      clearInterval(staleEmptyChatPruneInterval)
      discoveryAbortController.abort()
      serverOperationAbortController.abort()
      forceDiscoveryRefreshPending = false
      await backgroundStart?.catch(() => {})
      await connector?.stop()
      await followups.stop()
      results.close()
      await previewBrowser.close()
      await previewFiles.close()

      // Stop new network work first, then let handlers that already entered
      // the server unwind before compacting EventStore or returning to callers
      // that may remove the data directory.
      await (closingListener ?? stopConnectListener(server))
      await chunkedUploads.close()
      await codexModelPolicy.close()
      await claudeModelPolicy.close()
      await Promise.allSettled([...pendingServerOperations])
      await providerCliUpdates.close()
      await discoveryRefresh
      // Stop every run and wait for its processes, so none outlives the service.
      await (stoppingAgent ?? agent.shutdown())
      await scheduleBridge?.close()
      schedules?.close()
      router.dispose()
      remoteOperations.close()
      localHtmlPreviews.dispose()
      previewTargets.clear()
      releasePreviewPort(actualPort)
      previewResources.clear()
      appSettings.dispose()
      keybindings.dispose()
      terminals.closeAll()
      disposeStatisticsSettings()
      await store.closeStatistics()
      await store.compact()
      workspaceEvents.close()
    })()

    return shutdownPromise
  }

  return {
    port: actualPort,
    store,
    stop: shutdown,
  }
}

async function handleProjectUpload(
  req: Request,
  url: URL,
  store: EventStore,
  limits: { maxUploadSizeBytes: number },
  chunks: ChunkedUploads,
  owner: string,
) {
  if (req.method !== "POST" && req.method !== "GET") {
    return null
  }

  const match = url.pathname.match(/^\/api\/projects\/([^/]+)\/uploads$/)
  if (!match) {
    return null
  }

  const project = store.getProject(match[1])
  if (!project) {
    return Response.json({ error: "Workspace not found" }, { status: 404 })
  }

  if (req.method === "GET") return Response.json({ protocol: ATTACHMENT_UPLOAD_PROTOCOL,
    chunkBytes: ATTACHMENT_UPLOAD_CHUNK_BYTES, maxFileBytes: limits.maxUploadSizeBytes }, { headers: { "Cache-Control": "no-store" } })

  const formData = await req.formData()
  const files = formData
    .getAll("files")
    .filter((value): value is File => value instanceof File)

  if (files.length === 0) {
    return Response.json({ error: "No files uploaded" }, { status: 400 })
  }

  if (req.headers.has(UPLOAD_HEADERS.protocol)) {
    if (req.headers.get(UPLOAD_HEADERS.protocol) !== String(ATTACHMENT_UPLOAD_PROTOCOL) || files.length !== 1) return Response.json({ error: "Unsupported upload chunk request." }, { status: 400 })
    try { return Response.json(await chunks.upload(req, files[0]!, project, owner, limits.maxUploadSizeBytes), { headers: { "Cache-Control": "no-store" } }) }
    catch (error) { return Response.json({ error: error instanceof ChunkUploadError ? error.message : "Upload chunk could not be saved. Retry this attachment." }, { status: error instanceof ChunkUploadError ? error.status : 500 }) }
  }

  if (files.length > MAX_UPLOAD_FILES) {
    return Response.json({ error: `You can upload up to ${MAX_UPLOAD_FILES} files at a time.` }, { status: 400 })
  }

  for (const file of files) {
    if (file.size > limits.maxUploadSizeBytes) {
      return Response.json(
        { error: `File "${file.name}" exceeds the ${Math.floor(limits.maxUploadSizeBytes / (1024 * 1024))} MB limit.` },
        { status: 413 }
      )
    }
  }

  const totalUploadSize = files.reduce((total, file) => total + file.size, 0)
  if (totalUploadSize > limits.maxUploadSizeBytes) {
    return Response.json(
      { error: `Combined uploads exceed the ${Math.floor(limits.maxUploadSizeBytes / (1024 * 1024))} MB limit.` },
      { status: 413 },
    )
  }

  try {
    const attachments = await persistUploadedFiles({
      projectId: project.id,
      localPath: project.localPath,
      files,
    })
    return Response.json({ attachments })
  } catch (error) {
    console.error("[uploads] Upload failed:", error)
    return Response.json({ error: "Upload failed" }, { status: 500 })
  }
}

async function handleAttachmentContent(req: Request, url: URL, store: EventStore) {
  const match = url.pathname.match(/^\/api\/projects\/([^/]+)\/uploads\/([^/]+)\/content$/)
  if (!match) {
    return null
  }

  if (req.method !== "GET") {
    return new Response(null, {
      status: 405,
      headers: {
        Allow: "GET",
      },
    })
  }

  const project = store.getProject(match[1])
  if (!project) {
    return Response.json({ error: "Workspace not found" }, { status: 404 })
  }

  const storedName = decodeURIComponent(match[2])
  if (!storedName || storedName.includes("/") || storedName.includes("\\") || storedName === "." || storedName === "..") {
    return Response.json({ error: "Invalid attachment path" }, { status: 400 })
  }

  const filePath = await resolveProjectUploadFilePath(project.localPath, storedName)
  if (!filePath) {
    return Response.json({ error: "Attachment not found" }, { status: 404 })
  }
  const file = Bun.file(filePath)
  try {
    const info = await stat(filePath)
    if (!info.isFile()) {
      return Response.json({ error: "Attachment not found" }, { status: 404 })
    }
  } catch {
    return Response.json({ error: "Attachment not found" }, { status: 404 })
  }

  const headers = new Headers({
    "Content-Type": inferAttachmentContentType(storedName, file.type),
  })
  applyDownloadHeader(headers, storedName, url)

  return new Response(file, { headers })
}

async function resolveProjectFileFromUrl(store: EventStore, projectId: string, rawRelativePath: string) {
  const project = store.getProject(projectId)
  if (!project) {
    return { error: Response.json({ error: "Workspace not found" }, { status: 404 }) }
  }

  let decodedPath: string
  try {
    decodedPath = decodeURIComponent(rawRelativePath)
  } catch {
    return { error: Response.json({ error: "Invalid project file path" }, { status: 400 }) }
  }

  const relativePath = path.posix.normalize(decodedPath.replaceAll("\\", "/"))
  if (!relativePath || relativePath === "." || relativePath.startsWith("../") || relativePath.includes("/../") || path.posix.isAbsolute(relativePath)) {
    return { error: Response.json({ error: "Invalid project file path" }, { status: 400 }) }
  }

  const filePath = path.resolve(project.localPath, relativePath)
  const projectRoot = path.resolve(project.localPath)
  if (filePath !== projectRoot && !filePath.startsWith(`${projectRoot}${path.sep}`)) {
    return { error: Response.json({ error: "Invalid project file path" }, { status: 400 }) }
  }

  let canonicalProjectRoot: string
  let canonicalFilePath: string
  try {
    [canonicalProjectRoot, canonicalFilePath] = await Promise.all([
      realpath(projectRoot),
      realpath(filePath),
    ])
  } catch {
    return { error: Response.json({ error: "File not found" }, { status: 404 }) }
  }

  const canonicalRelativePath = path.relative(canonicalProjectRoot, canonicalFilePath)
  if (
    canonicalRelativePath === ".."
    || canonicalRelativePath.startsWith(`..${path.sep}`)
    || path.isAbsolute(canonicalRelativePath)
  ) {
    return { error: Response.json({ error: "Project file path escapes the project root" }, { status: 403 }) }
  }

  return { project, relativePath, filePath: canonicalFilePath }
}

async function readProjectFile(projectFilePath: string) {
  const file = Bun.file(projectFilePath)
  try {
    const info = await stat(projectFilePath)
    if (!info.isFile()) {
      return { error: Response.json({ error: "File not found" }, { status: 404 }) }
    }
  } catch {
    return { error: Response.json({ error: "File not found" }, { status: 404 }) }
  }

  return { file }
}

async function handleProjectFilePreview(req: Request, url: URL, store: EventStore) {
  const match = url.pathname.match(/^\/api\/projects\/([^/]+)\/preview\/(.+)$/)
  if (!match) {
    return null
  }

  if (req.method !== "GET" && req.method !== "HEAD") {
    return new Response(null, {
      status: 405,
      headers: {
        Allow: "GET, HEAD",
      },
    })
  }

  const resolved = await resolveProjectFileFromUrl(store, match[1], match[2])
  if ("error" in resolved) return resolved.error

  const previewRoot = url.searchParams.get("preview-root")
  if (previewRoot !== null) {
    try {
      const root = await realpath(path.resolve(resolved.project.localPath, previewRoot))
      const projectRoot = await realpath(resolved.project.localPath)
      const within = (parent: string, child: string) => { const relative = path.relative(parent, child); return relative === "" || (!relative.startsWith(".." + path.sep) && relative !== ".." && !path.isAbsolute(relative)) }
      if (!within(projectRoot, root) || !within(root, resolved.filePath)) return new Response("Outside preview folder", { status: 403 })
    } catch { return new Response("Preview folder unavailable", { status: 404 }) }
  }

  const readResult = await readProjectFile(resolved.filePath)
  if ("error" in readResult) return readResult.error

  const body = req.method === "HEAD"
    ? null
    : isRewritableProjectPreviewFile(resolved.relativePath)
      ? rewriteRootRelativeReferences(
          await readResult.file.text(),
          `/api/projects/${match[1]}/preview`,
        )
      : readResult.file

  return new Response(body, {
    headers: getProjectFilePreviewHeaders(resolved.relativePath, readResult.file.type),
  })
}

async function handleProjectFileContent(req: Request, url: URL, store: EventStore) {
  const match = url.pathname.match(/^\/api\/projects\/([^/]+)\/files\/([^/]+)\/content$/)
  if (!match) {
    return null
  }

  if (req.method !== "GET" && req.method !== "HEAD") {
    return new Response(null, {
      status: 405,
      headers: {
        Allow: "GET, HEAD",
      },
    })
  }

  const resolved = await resolveProjectFileFromUrl(store, match[1], match[2])
  if ("error" in resolved) return resolved.error

  const readResult = await readProjectFile(resolved.filePath)
  if ("error" in readResult) return readResult.error

  const headers = new Headers({
    "Content-Type": inferProjectFileContentType(resolved.relativePath, readResult.file.type),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  })
  applyDownloadHeader(headers, path.basename(resolved.relativePath), url)

  return new Response(req.method === "HEAD" ? null : readResult.file, { headers })
}

async function handleLocalFileContent(req: Request, url: URL, options: { allowRead: boolean }) {
  if (!url.pathname.startsWith("/api/local-files/content/")) {
    return null
  }

  const target = parseLocalFileContentUrl(url.pathname)
  if (!target) {
    return Response.json({ error: "Invalid local Markdown content path" }, { status: 400 })
  }

  if (!options.allowRead) {
    return Response.json(
      { error: "Project-external Markdown previews require password protection during remote access." },
      { status: 403 },
    )
  }

  if (req.method !== "GET") {
    return new Response(null, {
      status: 405,
      headers: {
        Allow: "GET",
      },
    })
  }

  const readResult = await readProjectFile(target.filePath)
  if ("error" in readResult) return readResult.error

  const headers = new Headers({
    "Content-Type": inferProjectFileContentType(target.filePath, readResult.file.type),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  })
  if (path.extname(target.filePath).toLowerCase() === ".svg") {
    headers.set("Content-Security-Policy", "default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox")
  }
  applyDownloadHeader(headers, path.basename(target.filePath), url)

  return new Response(readResult.file, { headers })
}

function applyDownloadHeader(headers: Headers, fileName: string, url: URL) {
  if (url.searchParams.get("download") !== "1") return
  headers.set("Content-Disposition", buildAttachmentContentDisposition(fileName))
}

function buildAttachmentContentDisposition(fileName: string) {
  // Keep the legacy filename ASCII; filename* carries the original UTF-8 name.
  const fallbackName = path.basename(fileName).replaceAll("\\", "-").replace(/[^\x20-\x7e]|"/g, "_") || "download"
  return `attachment; filename="${fallbackName}"; filename*=UTF-8''${encodeRfc5987ValueChars(fileName)}`
}

function encodeRfc5987ValueChars(value: string) {
  return encodeURIComponent(value)
    .replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)
}

function getProjectFilePreviewHeaders(relativePath: string, fallbackType?: string) {
  const headers = new Headers({
    "Content-Type": inferProjectFilePreviewContentType(relativePath, fallbackType),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  })

  if (isHtmlFile(relativePath)) {
    headers.set(
      "Content-Security-Policy",
      "sandbox allow-downloads allow-forms allow-modals allow-popups allow-scripts"
    )
  } else if (path.extname(relativePath).toLowerCase() === ".svg") {
    headers.set("Content-Security-Policy", "sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline'")
  }

  return headers
}

function inferProjectFilePreviewContentType(fileName: string, fallbackType?: string) {
  const extension = path.extname(fileName).toLowerCase()
  switch (extension) {
    case ".html":
    case ".htm":
      return "text/html; charset=utf-8"
    case ".css":
      return "text/css; charset=utf-8"
    case ".js":
    case ".mjs":
    case ".cjs":
      return "text/javascript; charset=utf-8"
    case ".svg":
      return "image/svg+xml"
    case ".webmanifest":
      return "application/manifest+json; charset=utf-8"
    default:
      if (isProjectTextPreviewPath(fileName)) {
        return extension === ".json" ? "application/json; charset=utf-8" : "text/plain; charset=utf-8"
      }
      return inferProjectFileContentType(fileName, fallbackType)
  }
}

function isHtmlFile(fileName: string) {
  const extension = path.extname(fileName).toLowerCase()
  return extension === ".html" || extension === ".htm"
}

function isRewritableProjectPreviewFile(fileName: string) {
  const extension = path.extname(fileName).toLowerCase()
  return extension === ".html"
    || extension === ".htm"
    || extension === ".css"
    || extension === ".js"
    || extension === ".mjs"
    || extension === ".cjs"
}

async function handleProjectUploadDelete(req: Request, url: URL, store: EventStore) {
  if (req.method !== "DELETE") {
    return null
  }

  const match = url.pathname.match(/^\/api\/projects\/([^/]+)\/uploads\/([^/]+)$/)
  if (!match) {
    return null
  }

  const project = store.getProject(match[1])
  if (!project) {
    return Response.json({ error: "Workspace not found" }, { status: 404 })
  }

  const storedName = decodeURIComponent(match[2])
  if (!storedName || storedName.includes("/") || storedName.includes("\\") || storedName === "." || storedName === "..") {
    return Response.json({ error: "Invalid attachment path" }, { status: 400 })
  }

  const deleted = await deleteProjectUpload({
    localPath: project.localPath,
    storedName,
  })

  return Response.json({ ok: deleted })
}
