import { GEMINI_MEDIA_LIMIT, isGeminiMedia } from "../../../shared/gemini-models"
import type { WorkspaceDispatch } from "../../app/useWorkspaceDispatch"
import { WorkspaceMention } from "./WorkspaceMention"
import { useWebUIUpdate, webUICommand } from "./WebUIUpdate"
import { WorkspacePicker } from "./WorkspacePicker"
import { WORKSPACE_FILE_LIMIT, type WorkspaceConnection, type WorkspaceTarget } from "../../../shared/workspace-target"
import { useAppSettingsStore } from "../../stores/appSettingsStore"
import type { SendOptions } from "../../app/useStillOnState"
import { isChatSendKey } from "../../lib/chatSendShortcut"
import { isAddonProvider } from "../../../shared/types"
import { downloadUrl } from "../../lib/download"
import { forwardRef, memo, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from "react"
import { ArrowUp, CircleAlert, CircleDashed, ListPlus, Paperclip, RefreshCw } from "lucide-react"
import {
  type AgentProvider,
  type ChatAttachment,
  type ClaudeContextWindow,
  type ClaudePermissionMode,
  type ClaudeReasoningEffort,
  type CodexPermissionMode,
  type CodexReasoningEffort,
  type CodexTransport,
  DEFAULT_CLAUDE_PERMISSION_MODE,
  DEFAULT_CODEX_PERMISSION_MODE,
  type ModelOptions,
  type ProviderCatalogEntry,
  normalizeClaudeContextWindow,
} from "../../../shared/types"
import { Button, buttonVariants } from "../ui/button"
import { Textarea } from "../ui/textarea"
import { ScrollArea } from "../ui/scroll-area"
import { cn, generateUUID } from "../../lib/utils"
import { useIsStandalone } from "../../hooks/useIsStandalone"
import { useChatInputStore } from "../../stores/chatInputStore"
import { composerFromProviderDefaults, NEW_CHAT_COMPOSER_ID, type ComposerState, useChatPreferencesStore } from "../../stores/chatPreferencesStore"
import { CHAT_INPUT_ATTRIBUTE, focusNextChatInput } from "../../app/chatFocusPolicy"
import { usePromptPrediction, type PromptPredictionSource } from "./usePromptPrediction"
import { ChatPreferenceControls } from "./ChatPreferenceControls"
import { AttachmentFileCard, AttachmentImageCard } from "../messages/AttachmentCard"
import { AttachmentPreviewModal } from "../messages/DeferredAttachmentPreviewModal"
import { classifyAttachmentPreview } from "../messages/attachmentPreview"
import { uploadAttachmentWithRecovery, type AttachmentUploadArgs } from "../../lib/attachmentUpload"

const MAX_FILES_PER_DROP = 50
const MAX_CONCURRENT_UPLOADS = 3

const CLIPBOARD_EXTENSION_BY_MIME_TYPE: Record<string, string> = {
  "image/gif": "gif",
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
}

export function willExceedAttachmentLimit(args: {
  currentAttachmentCount: number
  queuedAttachmentCount: number
  incomingAttachmentCount: number
  maxAttachments?: number
}) {
  const maxAttachments = args.maxAttachments ?? MAX_FILES_PER_DROP
  return args.currentAttachmentCount + args.queuedAttachmentCount + args.incomingAttachmentCount > maxAttachments
}

export async function getUploadResponseError(response: Response) {
  if (response.type === "opaqueredirect") {
    return "The upload was redirected to sign-in. Reload this page and sign in again."
  }

  return getUploadXhrResponseError({
    status: response.status,
    contentType: response.headers.get("content-type") ?? "",
    responseText: await response.text(),
    requestId: response.headers.get("x-request-id") ?? response.headers.get("cf-ray"),
    challenged: response.headers.get("cf-mitigated") === "challenge",
  })
}

export function getUploadProgress(event: { lengthComputable: boolean; loaded: number; total: number }) {
  if (!event.lengthComputable || event.total <= 0) return undefined
  return Math.min(100, Math.max(0, Math.round((event.loaded / event.total) * 100)))
}

export function getUploadXhrResponseError(args: {
  status: number
  contentType: string
  responseText: string
  requestId?: string | null
  challenged?: boolean
}) {
  const requestIdSuffix = args.requestId ? ` Request ID: ${args.requestId}.` : ""
  let payload: { error?: unknown } = {}

  try {
    payload = JSON.parse(args.responseText || "{}") as { error?: unknown }
  } catch {
    payload = {}
  }

  if (typeof payload.error === "string") {
    return payload.error
  }

  if (args.challenged) {
    return `Cloudflare requires verification before uploading. Reload this page and try again (HTTP ${args.status}).${requestIdSuffix}`
  }
  if (args.status === 401) {
    return `Your session has expired. Reload this page and sign in again.${requestIdSuffix}`
  }
  if (args.status === 403) {
    return `Upload access was denied (HTTP 403). Reload this page and check your access.${requestIdSuffix}`
  }
  if (args.status === 404) {
    return `The upload endpoint is unavailable (HTTP 404). Check that the computer is online, then try again.${requestIdSuffix}`
  }
  if (args.contentType.includes("text/html")) {
    return `The upload returned an unexpected page (HTTP ${args.status}). Reload this page and try again.${requestIdSuffix}`
  }

  return `Upload failed (HTTP ${args.status}).${requestIdSuffix}`
}

export function uploadProjectAttachment(args: AttachmentUploadArgs): Promise<ChatAttachment> {
  return uploadAttachmentWithRecovery(args, uploadWholeProjectAttachment, getUploadXhrResponseError)
}
function uploadWholeProjectAttachment(args: AttachmentUploadArgs): Promise<ChatAttachment> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest()
    args.signal?.throwIfAborted()
    const abort = () => request.abort()
    args.signal?.addEventListener("abort", abort, { once: true })
    request.addEventListener("loadend", () => args.signal?.removeEventListener("abort", abort))
    const formData = new FormData()
    formData.append("files", args.file)

    request.open("POST", `/api/projects/${args.projectId}/uploads`)
    request.upload.addEventListener("progress", (event) => {
      const progress = getUploadProgress(event)
      if (progress !== undefined) args.onProgress?.(progress)
    })
    request.addEventListener("load", () => {
      const contentType = request.getResponseHeader("content-type") ?? ""
      let payload: { attachments?: ChatAttachment[] }

      try {
        payload = JSON.parse(request.responseText || "{}") as { attachments?: ChatAttachment[] }
      } catch {
        payload = {}
      }

      const uploaded = payload.attachments?.[0]
      if (request.status >= 200 && request.status < 300 && contentType.includes("application/json") && uploaded) {
        resolve(uploaded)
        return
      }

      reject(new Error(getUploadXhrResponseError({
        status: request.status,
        contentType,
        challenged: request.getResponseHeader("cf-mitigated") === "challenge",
        responseText: request.responseText,
        requestId: request.getResponseHeader("x-request-id") ?? request.getResponseHeader("cf-ray"),
      })))
    })
    request.addEventListener("error", () => reject(new TypeError("Failed to fetch")))
    request.addEventListener("timeout", () => reject(new TypeError("Network request failed")))
    request.addEventListener("abort", () => reject(new DOMException("The upload was aborted.", "AbortError")))

    try {
      request.send(formData)
    } catch (error) {
      reject(error)
    }
  })
}

export function getUploadNetworkError(error: unknown) {
  const message = error instanceof Error ? error.message : String(error)
  if (/failed to fetch|networkerror|network request failed|load failed/i.test(message)) {
    return "The browser could not reach the upload endpoint. In Edge, reload this page, sign in again, and check cookie/privacy settings."
  }
  return message
}

type ClipboardFileItem = Pick<DataTransferItem, "kind" | "type" | "getAsFile">

function hasClipboardTextPayload(clipboardData: DataTransfer | null | undefined) {
  if (!clipboardData) return false
  return clipboardData.types.includes("text/plain") || clipboardData.types.includes("text/html")
}

function getClipboardImageExtension(file: File) {
  return CLIPBOARD_EXTENSION_BY_MIME_TYPE[file.type] ?? "bin"
}

function isGenericClipboardImageName(file: File) {
  const normalized = file.name.trim().toLowerCase()
  if (!normalized) return true

  const expectedExtension = getClipboardImageExtension(file)
  return normalized === `image.${expectedExtension}` || normalized === "image.png"
}

function normalizeClipboardImageFile(file: File, index: number, timestamp: number) {
  if (file.name && !isGenericClipboardImageName(file)) return file

  const extension = getClipboardImageExtension(file)
  const suffix = index === 0 ? "" : `-${index}`
  const fileName = `clipboard-${timestamp}${suffix}.${extension}`
  Object.defineProperty(file, "name", {
    configurable: true,
    value: fileName,
  })
  return file
}

export function getClipboardImageFiles(items: Iterable<ClipboardFileItem>, timestamp: number) {
  const files: File[] = []

  for (const item of items) {
    if (item.kind !== "file" || !item.type.startsWith("image/")) continue
    const file = item.getAsFile()
    if (!file) continue
    files.push(normalizeClipboardImageFile(file, files.length, timestamp))
  }

  return files
}

export function trimTrailingPastedNewlines(text: string) {
  return text.replace(/[\r\n]+$/, "")
}

export function isDesktopLikeInputDevice(capabilities?: {
  matchMedia?: (query: string) => { matches: boolean }
  hasTouchStart?: boolean
  maxTouchPoints?: number
}) {
  const matchMedia = capabilities?.matchMedia
    ?? (typeof window !== "undefined" && typeof window.matchMedia === "function" ? window.matchMedia.bind(window) : undefined)

  if (matchMedia) {
    return matchMedia("(any-pointer: fine)").matches || matchMedia("(any-hover: hover)").matches
  }

  const hasTouchStart = capabilities?.hasTouchStart ?? (typeof window !== "undefined" && "ontouchstart" in window)
  const maxTouchPoints = capabilities?.maxTouchPoints ?? (typeof navigator !== "undefined" ? navigator.maxTouchPoints : 0)
  return !hasTouchStart && maxTouchPoints === 0
}

// Soft keyboards may insert text without a usable keydown. Only the first
// typed space qualifies, never a paste, replacement or IME composition.
export function isPredictionSpace(value: string, event: Pick<InputEvent, "inputType" | "isComposing">) {
  return value === " " && event.inputType === "insertText" && !event.isComposing
}

export function PromptPredictionOverlay({ text }: { text: string }) {
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute inset-y-0 left-0 flex max-w-[calc(100%-0.5rem)] select-none items-center text-left text-base text-foreground/25 md:left-6 md:max-w-[calc(100%-2rem)] dark:text-foreground/40"
    >
      <span className="truncate">{text}</span>
    </div>
  )
}

function replaceTextSelection(args: {
  value: string
  insertedText: string
  selectionStart: number
  selectionEnd: number
}) {
  return `${args.value.slice(0, args.selectionStart)}${args.insertedText}${args.value.slice(args.selectionEnd)}`
}

type ComposerAttachmentStatus = "uploading" | "uploaded" | "failed"

interface ComposerAttachment extends ChatAttachment {
  status: ComposerAttachmentStatus
  previewUrl?: string
  uploadProgress?: number
  uploadRetrying?: boolean
}

export function createPendingComposerAttachment(file: File) {
  const isImage = file.type.startsWith("image/")

  return {
    id: generateUUID(),
    kind: isImage ? "image" as const : "file" as const,
    displayName: file.name,
    absolutePath: "",
    relativePath: "",
    contentUrl: "",
    mimeType: file.type || "application/octet-stream",
    size: file.size,
    status: "uploading" as const,
    uploadProgress: 0,
    previewUrl: isImage ? URL.createObjectURL(file) : undefined,
  }
}

export function getComposerUploadState(args: {
  pendingUploadCount: number
  attachmentStatuses: Iterable<ComposerAttachmentStatus>
}) {
  let attachmentUploadCount = 0
  let hasFailedUploads = false

  for (const status of args.attachmentStatuses) {
    if (status === "uploading") attachmentUploadCount += 1
    if (status === "failed") hasFailedUploads = true
  }

  const visiblePendingUploadCount = Math.max(0, args.pendingUploadCount, attachmentUploadCount)
  const hasPendingUploads = visiblePendingUploadCount > 0

  return {
    visiblePendingUploadCount,
    hasPendingUploads,
    hasFailedUploads,
    hasBlockingUploads: hasPendingUploads || hasFailedUploads,
  }
}

export function getComposerUploadActivityNotice(args: {
  pendingUploadCount: number
  attachmentStates: Iterable<Pick<ComposerAttachment, "status" | "uploadProgress">>
}) {
  let uploadingAttachmentCount = 0
  let processingAttachmentCount = 0

  for (const attachment of args.attachmentStates) {
    if (attachment.status !== "uploading") continue
    uploadingAttachmentCount += 1
    if (attachment.uploadProgress === 100) processingAttachmentCount += 1
  }

  const visiblePendingUploadCount = Math.max(0, args.pendingUploadCount, uploadingAttachmentCount)
  if (visiblePendingUploadCount === 0) return null

  const attachmentLabel = visiblePendingUploadCount === 1 ? "attachment" : "attachments"
  if (
    uploadingAttachmentCount > 0
    && processingAttachmentCount === uploadingAttachmentCount
    && processingAttachmentCount === visiblePendingUploadCount
  ) {
    return {
      state: "processing" as const,
      message: "Processing " + visiblePendingUploadCount + " " + attachmentLabel + ". Sending is disabled while we confirm the upload.",
    }
  }

  return {
    state: "uploading" as const,
    message: "Uploading " + visiblePendingUploadCount + " " + attachmentLabel + ". Sending is disabled until upload finishes.",
  }
}

interface Props {
  homeAccent?: string
  placeholder?: string
  workspaceConnection?: WorkspaceConnection & { disconnect: () => Promise<void> }
  workspaceName?: string
  workspaceBusy?: boolean
  workspaceTasks?: boolean
  planMode?: boolean
  onDispatch?: WorkspaceDispatch
  onSubmit: (value: string, options: SendOptions) => Promise<void>
  onLayoutChange?: () => void
  onCancel?: () => void
  reconnecting?: boolean
  disabled: boolean
  onSteerFirst?: () => void
  canCancel?: boolean
  chatId?: string | null
  projectId?: string | null
  inputElementRef?: React.Ref<HTMLTextAreaElement>
  activeProvider: AgentProvider | null
  codexTransport?: CodexTransport | null
  focusWhenReady?: boolean
  preferencesReady?: boolean
  availableProviders: ProviderCatalogEntry[]
  previousPrompt?: string | null
  promptPrediction?: PromptPredictionSource
}

export interface ChatInputHandle {
  prefillDraft: (text: string) => void
  enqueueFiles: (files: File[]) => void
}

function FollowUpIcon({ action }: { action: "Steer" | "Queue" }) {
  return action === "Steer"
    ? <ArrowUp aria-hidden="true" size={22} />
    : <ListPlus aria-hidden="true" size={19} strokeWidth={1.8} />
}

function withNormalizedContextWindow(
  state: ComposerState,
  model: string
): ComposerState {
  if (state.provider !== "claude") return { ...state, model }
  return {
    ...state,
    model,
    modelOptions: {
      ...state.modelOptions,
      ...(state.model !== model ? { fastMode: undefined } : {}),
      contextWindow: normalizeClaudeContextWindow(model, state.modelOptions.contextWindow),
    },
  }
}

function getEffectiveComposerState(
  composerState: ComposerState,
  activeProvider: AgentProvider | null,
  providerDefaults: ReturnType<typeof useChatPreferencesStore.getState>["providerDefaults"]
): ComposerState {
  if (!activeProvider || composerState.provider === activeProvider) {
    return composerState
  }

  if (isAddonProvider(activeProvider)) return composerFromProviderDefaults(activeProvider, providerDefaults)
  return activeProvider === "claude"
    ? {
      provider: "claude",
      model: providerDefaults.claude.model,
      modelOptions: { ...providerDefaults.claude.modelOptions },
      permissionMode: providerDefaults.claude.permissionMode ?? DEFAULT_CLAUDE_PERMISSION_MODE,
    }
    : {
      provider: "codex",
      model: providerDefaults.codex.model,
      modelOptions: { ...providerDefaults.codex.modelOptions },
      permissionMode: providerDefaults.codex.permissionMode ?? DEFAULT_CODEX_PERMISSION_MODE,
    }
}

const ChatInputInner = forwardRef<ChatInputHandle, Props>(function ChatInput({
  homeAccent,
  placeholder = "Build something...",
  workspaceConnection,
  workspaceName,
  workspaceBusy,
  workspaceTasks,
  planMode,
  onDispatch,
  onSubmit,
  onLayoutChange,
  onCancel,
  reconnecting = false,
  disabled,
  onSteerFirst, canCancel,
  chatId,
  projectId,
  inputElementRef,
  activeProvider,
  codexTransport,
  focusWhenReady = false,
  preferencesReady = true,
  availableProviders,
  previousPrompt = null,
  promptPrediction,
}, forwardedRef) {
  const {
    getDraft,
    setDraft,
    clearDraft,
    getAttachmentDrafts,
    setAttachmentDrafts,
    clearAttachmentDrafts,
  } = useChatInputStore()
  const {
    providerDefaults,
    getComposerState,
    initializeComposerForChat,
    setChatComposerModel,
    setChatComposerPermissionMode,
    resetChatComposerFromProvider,
  } = useChatPreferencesStore()
  const composerChatId = chatId ?? NEW_CHAT_COMPOSER_ID
  const storedComposerState = useChatPreferencesStore((state) => state.chatStates[composerChatId])
  const composerState = storedComposerState ?? getComposerState(composerChatId)
  const chatSendShortcut = useAppSettingsStore((store) => store.settings?.chatSendShortcut ?? "enter")
  // Home drafts belong to a workspace, without changing the conversation or transport ID.
  const draftId = chatId ?? (projectId ? `home:${projectId}` : null)
  const [value, setValue] = useState(() => (draftId ? getDraft(draftId) : ""))
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const isStandalone = useIsStandalone()
  const [attachments, setAttachments] = useState<ComposerAttachment[]>(() => hydrateComposerAttachments(draftId ? getAttachmentDrafts(draftId) : []))
  const [selectedAttachmentId, setSelectedAttachmentId] = useState<string | null>(null)
  const [uploadError, setUploadError] = useState<string | null>(null)
  const [pendingUploadCount, setPendingUploadCount] = useState(0)
  const uploadQueueRef = useRef<{ file: File; attachmentId?: string }[]>([])
  const uploadFilesRef = useRef(new Map<string, File>())
  const activeUploadsRef = useRef(0)
  const pendingUploadCountRef = useRef(0)
  const attachmentsRef = useRef<ComposerAttachment[]>([])
  const uploadGenerationRef = useRef(0)
  const removedAttachmentIdsRef = useRef<Set<string>>(new Set())
  const previousProjectIdRef = useRef<string | null>(projectId ?? null)
  const latestChatIdRef = useRef<string | null>(chatId ?? null)

  const providerLocked = activeProvider !== null
  const providerPrefs = getEffectiveComposerState(composerState, activeProvider, providerDefaults)
  const selectedProvider = providerLocked ? activeProvider : composerState.provider
  const uploadedAttachments = attachments.filter((attachment) => attachment.status === "uploaded")
  const {
    hasPendingUploads,
    hasFailedUploads,
    hasBlockingUploads,
  } = getComposerUploadState({
    pendingUploadCount,
    attachmentStatuses: attachments.map((attachment) => attachment.status),
  })
  const uploadActivityNotice = getComposerUploadActivityNotice({
    pendingUploadCount,
    attachmentStates: attachments,
  })
  const hasTextToSend = value.trim().length > 0
  const providerAvailable = availableProviders.some(provider => provider.id === selectedProvider)
  const addonModelAvailable = !isAddonProvider(selectedProvider) || availableProviders.find(p => p.id === selectedProvider)?.models.some(m => m.id === providerPrefs.model)
  const mediaOverLimit = (selectedProvider === "gemini" || selectedProvider === "agy") &&
    uploadedAttachments.filter(isGeminiMedia).reduce((bytes, file) => bytes + file.size, 0) > GEMINI_MEDIA_LIMIT
  const orderedAttachments = [...attachments].sort((left, right) => {
    if (left.kind === right.kind) return 0
    return left.kind === "image" ? -1 : 1
  })
  const selectedAttachment = attachments.find((attachment) => attachment.id === selectedAttachmentId) ?? null

  const cleanupAttachmentPreview = useCallback((attachment: ComposerAttachment) => {
    if (attachment.previewUrl) {
      URL.revokeObjectURL(attachment.previewUrl)
    }
  }, [])

  const resetPendingUploads = useCallback(() => {
    pendingUploadCountRef.current = 0
    setPendingUploadCount(0)
  }, [])

  const beginPendingUploads = useCallback((count: number) => {
    if (count <= 0) return
    pendingUploadCountRef.current += count
    setPendingUploadCount(pendingUploadCountRef.current)
  }, [])

  const finishPendingUpload = useCallback((generation: number) => {
    if (generation !== uploadGenerationRef.current) return
    pendingUploadCountRef.current = Math.max(0, pendingUploadCountRef.current - 1)
    setPendingUploadCount(pendingUploadCountRef.current)
  }, [])

  function hasBlockingUploadsInFlight() {
    return pendingUploadCountRef.current > 0 || attachmentsRef.current.some((attachment) => attachment.status !== "uploaded")
  }

  const clearAttachments = useCallback((options?: { cleanupPreviews?: boolean }) => {
    const cleanupPreviews = options?.cleanupPreviews ?? true
    uploadGenerationRef.current += 1
    removedAttachmentIdsRef.current.clear()
    setAttachments((current) => {
      if (cleanupPreviews) {
        current.forEach(cleanupAttachmentPreview)
      }
      return []
    })
    uploadQueueRef.current = []
    uploadFilesRef.current.clear()
    activeUploadsRef.current = 0
    resetPendingUploads()
    setSelectedAttachmentId(null)
    setUploadError(null)
  }, [cleanupAttachmentPreview, resetPendingUploads])

  const autoResize = useCallback(() => {
    const element = textareaRef.current
    if (!element) return
    if (element.value.length === 0) {
      element.style.height = ""
      return
    }
    element.style.height = "auto"
    element.style.height = `${element.scrollHeight}px`
  }, [])

  const setTextareaRefs = useCallback((node: HTMLTextAreaElement | null) => {
    textareaRef.current = node

    if (inputElementRef) {
      if (typeof inputElementRef === "function") {
        inputElementRef(node)
      } else {
        inputElementRef.current = node
      }
    }
  }, [inputElementRef])

  useLayoutEffect(() => {
    autoResize()
    onLayoutChange?.()
  }, [autoResize, onLayoutChange, value])

  useEffect(() => {
    const handleResize = () => {
      autoResize()
      onLayoutChange?.()
    }

    window.addEventListener("resize", handleResize)
    return () => window.removeEventListener("resize", handleResize)
  }, [autoResize, onLayoutChange])

  useLayoutEffect(() => {
    onLayoutChange?.()
  }, [attachments.length, hasFailedUploads, hasPendingUploads, onLayoutChange, uploadError])

  const focusedWhenReady = useRef(false)
  useEffect(() => {
    if (!focusWhenReady || disabled || focusedWhenReady.current) return
    const frame = requestAnimationFrame(() => {
      textareaRef.current?.focus()
      focusedWhenReady.current = true
    })
    return () => cancelAnimationFrame(frame)
  }, [focusWhenReady, disabled])

  useEffect(() => {
    textareaRef.current?.focus()
  }, [chatId])

  useEffect(() => {
    latestChatIdRef.current = chatId ?? null
  }, [chatId])

  useEffect(() => {
    if (!preferencesReady) return
    initializeComposerForChat(composerChatId)
  }, [composerChatId, initializeComposerForChat, preferencesReady])

  useEffect(() => {
    uploadGenerationRef.current += 1
    uploadQueueRef.current = []
    uploadFilesRef.current.clear()
    activeUploadsRef.current = 0
    resetPendingUploads()
    removedAttachmentIdsRef.current.clear()
    setSelectedAttachmentId(null)
    setUploadError(null)
    setAttachments((current) => {
      current.forEach(cleanupAttachmentPreview)
      return hydrateComposerAttachments(draftId ? getAttachmentDrafts(draftId) : [])
    })
  }, [draftId, cleanupAttachmentPreview, getAttachmentDrafts, resetPendingUploads])

  useEffect(() => {
    const previousProjectId = previousProjectIdRef.current
    previousProjectIdRef.current = projectId ?? null

    if (previousProjectId === null || projectId === previousProjectId) {
      return
    }

    clearAttachments()
    if (chatId) {
      clearAttachmentDrafts(chatId)
    }
  }, [projectId, chatId, clearAttachments, clearAttachmentDrafts])

  useEffect(() => {
    attachmentsRef.current = attachments
  }, [attachments])

  useEffect(() => {
    if (!draftId) return

    const persistedAttachments = attachments
      .filter((attachment) => attachment.status === "uploaded")
      .map(({ previewUrl: _previewUrl, status: _status, uploadProgress: _uploadProgress, ...attachment }) => attachment)

    if (persistedAttachments.length === 0) {
      clearAttachmentDrafts(draftId)
      return
    }

    setAttachmentDrafts(draftId, persistedAttachments)
  }, [attachments, draftId, clearAttachmentDrafts, setAttachmentDrafts])

  useEffect(() => () => {
    attachmentsRef.current.forEach(cleanupAttachmentPreview)
  }, [cleanupAttachmentPreview])

  function updateComposerState(transform: (state: ComposerState) => ComposerState) {
    useChatPreferencesStore.getState().setComposerState(composerChatId, transform(providerPrefs))
  }

  function setReasoningEffort(reasoningEffort: string) {
    updateComposerState((state) => ({
      ...state,
      modelOptions: { ...state.modelOptions, reasoningEffort: reasoningEffort as ClaudeReasoningEffort & CodexReasoningEffort },
    } as ComposerState))
  }

  function setClaudeContextWindow(contextWindow: ClaudeContextWindow) {
    updateComposerState(
      (state) => state.provider !== "claude"
        ? state
        : withNormalizedContextWindow(
            { ...state, modelOptions: { ...state.modelOptions, contextWindow } },
            state.model
          )
    )
  }

  function setEffectivePermissionMode(permissionMode: ClaudePermissionMode | CodexPermissionMode) {
    setChatComposerPermissionMode(composerChatId, permissionMode)
  }

  const processUploadQueue = useCallback(() => {
    if (!projectId) return

    while (activeUploadsRef.current < MAX_CONCURRENT_UPLOADS && uploadQueueRef.current.length > 0) {
      const queued = uploadQueueRef.current.shift()
      if (!queued) break
      const { file } = queued

      activeUploadsRef.current += 1
      const pendingAttachment = queued.attachmentId ? attachmentsRef.current.find(item => item.id === queued.attachmentId) : createPendingComposerAttachment(file)
      if (!pendingAttachment) { activeUploadsRef.current -= 1; finishPendingUpload(uploadGenerationRef.current); continue }
      const tempId = pendingAttachment.id
      const previewUrl = pendingAttachment.previewUrl
      const generation = uploadGenerationRef.current

      uploadFilesRef.current.set(tempId, file)
      setAttachments((current) => queued.attachmentId
        ? current.map(item => item.id === tempId ? { ...item, status: "uploading", uploadRetrying: false } : item)
        : [...current, pendingAttachment])

      void (async () => {
        try {
          let previousProgress = -1
          const uploaded = await uploadProjectAttachment({
            projectId,
            file,
            uploadId: tempId,
            onRetry: () => {
              if (generation === uploadGenerationRef.current) setAttachments(current => current.map(item => item.id === tempId ? { ...item, uploadRetrying: true } : item))
            },
            onProgress: (uploadProgress) => {
              if (uploadProgress === previousProgress || generation !== uploadGenerationRef.current) return
              previousProgress = uploadProgress
              setAttachments((current) => current.map((attachment) => (
                attachment.id === tempId ? { ...attachment, uploadProgress, uploadRetrying: false } : attachment
              )))
            },
          })

          if (generation !== uploadGenerationRef.current) {
            void deleteUploadedAttachment(uploaded)
            if (previewUrl) URL.revokeObjectURL(previewUrl)
            return
          }

          if (removedAttachmentIdsRef.current.has(tempId)) {
            removedAttachmentIdsRef.current.delete(tempId)
            if (previewUrl) URL.revokeObjectURL(previewUrl)
            void deleteUploadedAttachment(uploaded)
            return
          }

          uploadFilesRef.current.delete(tempId)

          setAttachments((current) => current.map((attachment) => (
            attachment.id !== tempId
              ? attachment
              : {
                  ...attachment,
                  ...uploaded,
                  previewUrl: attachment.previewUrl,
                  status: "uploaded",
                  uploadProgress: undefined,
                  uploadRetrying: undefined,
                }
          )))
          setUploadError(null)
        } catch (error) {
          if (generation !== uploadGenerationRef.current) {
            if (previewUrl) URL.revokeObjectURL(previewUrl)
            return
          }
          if (removedAttachmentIdsRef.current.delete(tempId)) return
          setAttachments((current) => current.map((attachment) => (
            attachment.id === tempId ? { ...attachment, status: "failed" } : attachment
          )))
          setUploadError(getUploadNetworkError(error))
        } finally {
          if (generation !== uploadGenerationRef.current) return
          activeUploadsRef.current = Math.max(0, activeUploadsRef.current - 1)
          finishPendingUpload(generation)
          processUploadQueue()
        }
      })()
    }
  }, [finishPendingUpload, projectId])

  const enqueueFiles = useCallback((files: File[]) => {
    if (disabled) return
    if (!projectId) {
      setUploadError("Open a workspace before uploading files.")
      return
    }

    if (willExceedAttachmentLimit({
      currentAttachmentCount: attachmentsRef.current.length,
      queuedAttachmentCount: uploadQueueRef.current.length,
      incomingAttachmentCount: files.length,
    })) {
      setUploadError(`You can upload up to ${MAX_FILES_PER_DROP} files at a time.`)
      return
    }

    beginPendingUploads(files.length)
    uploadQueueRef.current.push(...files.map(file => ({ file })))
    setUploadError(null)
    processUploadQueue()
  }, [beginPendingUploads, disabled, processUploadQueue, projectId])

  useImperativeHandle(forwardedRef, () => ({
    enqueueFiles,
    prefillDraft(text) {
      const next = value.trim() ? `${value}\n\n${text}` : text
      setValue(next)
      if (draftId) setDraft(draftId, next)
      requestAnimationFrame(() => { textareaRef.current?.focus(); textareaRef.current?.setSelectionRange(next.length, next.length) })
    },
  }), [enqueueFiles, value, draftId, setDraft])

  const [picker,setPicker]=useState(false)
  const mention = workspaceConnection
  const chatBusy = !!workspaceBusy || !!canCancel
  const canChoose = !!onDispatch && !!projectId && !mention && !planMode && !chatBusy && !hasPendingUploads
  const [fileChoice,setFileChoice]=useState("")
  const fileKey=JSON.stringify([projectId,chatId,mention?.requestId,attachments.map(a=>a.id)])
  const totalBytes=uploadedAttachments.reduce((n,a)=>n+a.size,0)
  const fileLimit=totalBytes>WORKSPACE_FILE_LIMIT
  const canShare=!!mention?.authorizedUntil && !isAddonProvider(selectedProvider)
  const shareFiles=!!onDispatch && !!mention && attachments.length>0 && fileChoice===fileKey
  useEffect(()=>setFileChoice(""),[fileKey])
  const [dispatching,setDispatching]=useState(false)
  const [dispatchError,setDispatchError]=useState("")
  const dispatchId=useRef<{key:string; id:string}|undefined>(undefined)
  useEffect(()=>{dispatchId.current=undefined;setDispatching(false);setPicker(false);setDispatchError("")},[projectId,chatId,onDispatch===undefined])
  useEffect(() => { if (!canChoose) setPicker(false) }, [canChoose])
  function closePicker(){setPicker(false);requestAnimationFrame(()=>textareaRef.current?.focus())}
  async function chooseWorkspace(target: WorkspaceTarget) {
    if (!canChoose || dispatching || !onDispatch) return
    const key = JSON.stringify([projectId,chatId,target])
    if (dispatchId.current?.key !== key) dispatchId.current = { key, id: crypto.randomUUID() }
    const request = dispatchId.current
    setPicker(false)
    setDispatching(true)
    setDispatchError("")
    try {
      await onDispatch({ target, requestId: request.id })
    } catch (error) {
      if (dispatchId.current === request)
        setDispatchError(error instanceof Error ? error.message : "Could not select this workspace.")
    } finally {
      if (dispatchId.current === request) {
        setDispatching(false)
        requestAnimationFrame(() => textareaRef.current?.focus())
      }
    }
  }
  async function removeMention() {
    setDispatchError("")
    dispatchId.current = undefined
    if (workspaceConnection) {
      setDispatching(true)
      try {
        await workspaceConnection.disconnect()
      } catch (error) {
        setDispatchError(error instanceof Error ? error.message : "Could not disconnect this workspace.")
      } finally {
        setDispatching(false)
      }
    }
    requestAnimationFrame(() => textareaRef.current?.focus())
  }
  const newChatSubmittingRef = useRef(false)

  const updateCommand = webUICommand(value, attachments.length > 0 || hasPendingUploads, picker)
  const uiUpdate = useWebUIUpdate(updateCommand)
  // The check button turns into Stop as soon as its text clears. A second
  // tap must not interrupt the turn. Typing a follow-up remains available.
  const [updateTap, setUpdateTap] = useState<number>()
  useEffect(() => {
    if (updateTap === undefined) return
    const timer = setTimeout(() => setUpdateTap(undefined), 750)
    return () => clearTimeout(timer)
  }, [updateTap])
  const canSubmit = !!updateCommand || (!mediaOverLimit && providerAvailable && addonModelAvailable && (hasTextToSend || uploadedAttachments.length > 0))
  const nativeFollowUp = !updateCommand && canCancel && activeProvider === "codex" && codexTransport === "app-server" && !picker

  const { prediction, dismissPrediction } = usePromptPrediction(
    promptPrediction,
    disabled || reconnecting || !providerAvailable || !!canCancel || picker || !!mention || dispatching,
    value.length > 0 || attachments.length > 0 || hasBlockingUploads,
  )
  const touchPrediction = !!prediction && !isDesktopLikeInputDevice()
  function acceptPrediction(expectedValue: "" | " " = "") {
    const field = textareaRef.current
    if (!prediction || !field || field.value !== expectedValue || !draftId || hasBlockingUploadsInFlight()) return false
    dismissPrediction()
    setValue(prediction)
    setDraft(draftId, prediction)
    field.focus({ preventScroll: true })
    requestAnimationFrame(() => {
      if (field.value === prediction) field.setSelectionRange(prediction.length, prediction.length)
    })
    return true
  }

  const defaultSteer = useAppSettingsStore(store => store.settings?.codexFollowUp !== "queue")
  const [alternateHeld, setAlternateHeld] = useState(false)
  const previewSteer = alternateHeld ? !defaultSteer : defaultSteer
  const followUpAction = previewSteer ? "Steer" : "Queue"
  const otherAction = previewSteer ? "Queue" : "Steer"
  useEffect(() => {
    if (!nativeFollowUp) return
    const update = (event: KeyboardEvent) => setAlternateHeld((event.metaKey || event.ctrlKey) &&
      event.altKey === (chatSendShortcut === "ctrl-enter") && !event.shiftKey)
    const clear = () => setAlternateHeld(false)
    window.addEventListener("keydown", update)
    window.addEventListener("keyup", update)
    window.addEventListener("blur", clear)
    return () => {
      window.removeEventListener("keydown", update)
      window.removeEventListener("keyup", update)
      window.removeEventListener("blur", clear)
      clear()
    }
  }, [nativeFollowUp, chatSendShortcut])

  async function handleSubmit(steer = defaultSteer) {
    if (reconnecting || disabled || (!chatId && newChatSubmittingRef.current) || !canSubmit || hasBlockingUploads || hasBlockingUploadsInFlight()) return
    if (dispatching || picker) return
    if (updateCommand) {
      setValue("")
      if (draftId) clearDraft(draftId)
      if (textareaRef.current) textareaRef.current.style.height = "auto"
      await uiUpdate.submit(updateCommand)
      return
    }
    if (shareFiles) {
      if (!onDispatch || !mention || !value.trim()) {
        setDispatchError("Describe what you want your agent to do with these files.")
        return
      }
      if (planMode || chatBusy) {
        setDispatchError(chatBusy ? "Wait for this chat and its queue to finish." : "Leave plan mode to share files.")
        return
      }
      if (shareFiles && (fileLimit || !canShare)) {
        setDispatchError("Check the file limit and wait until the conversation is idle.")
        return
      }
      const options = {
        text: value.trim(), attachments: uploadedAttachments,
        provider:selectedProvider, model:providerPrefs.model, permissionMode:providerPrefs.permissionMode,
        modelOptions:{[selectedProvider]:providerPrefs.modelOptions},
      }
      const key=JSON.stringify([projectId,chatId,fileKey,value,options])
      if(dispatchId.current?.key!==key)dispatchId.current={key,id:crypto.randomUUID()}
      const request = dispatchId.current
      setDispatching(true)
      setDispatchError("")
      try{
        await onDispatch({resume: mention.requestId, requestId: request.id, message: options})
        if(dispatchId.current!==request)return
        dispatchId.current=undefined
        setDispatching(false)
        setFileChoice("")
        clearAttachments()
        if (draftId) clearAttachmentDrafts(draftId)
        setValue("")
        if (draftId) clearDraft(draftId)
      }catch(e){if(dispatchId.current===request)setDispatchError(e instanceof Error?e.message:"Unable to send.")}
      finally{if(dispatchId.current===request)setDispatching(false)}
      return
    }
    if (!chatId) newChatSubmittingRef.current = true

    const nextValue = value
    const previousAttachments = attachmentsRef.current
    const previousSelectedAttachmentId = selectedAttachmentId
    const previousUploadError = uploadError
    const attachmentsForSubmit = uploadedAttachments.map(({ previewUrl: _previewUrl, status: _status, uploadProgress: _uploadProgress, ...attachment }) => attachment)
    let modelOptions: ModelOptions
    if (providerPrefs.provider === "claude") {
      modelOptions = { claude: { ...providerPrefs.modelOptions } }
    } else if (providerPrefs.provider === "deepseek" || (providerPrefs.provider === "gemini" || providerPrefs.provider === "agy")) {
      modelOptions = { [providerPrefs.provider]: { ...providerPrefs.modelOptions } }
    } else {
      modelOptions = { codex: { ...providerPrefs.modelOptions } }
    }
    const submitOptions = {
      steer: nativeFollowUp ? steer : undefined,
      provider: selectedProvider,
      model: providerPrefs.model,
      modelOptions,
      permissionMode: providerPrefs.permissionMode,
      attachments: attachmentsForSubmit,
    }
    // Existing conversations clear immediately for optimistic transcript/queue display.
    // A new conversation keeps its composer intact until the parent navigates away.
    if (chatId) {
      setValue("")
      clearDraft(chatId)
      if (textareaRef.current) textareaRef.current.style.height = "auto"
      clearAttachments({ cleanupPreviews: false })
      clearAttachmentDrafts(chatId)
    }

    try {
      await onSubmit(nextValue, submitOptions)
      if (chatId) previousAttachments.forEach(cleanupAttachmentPreview)
      else if (draftId) {
        clearDraft(draftId)
        clearAttachmentDrafts(draftId)
      }
      // New-conversation previews are released by the unmount cleanup.
    } catch (error) {
      console.error("[ChatInput] Submit failed:", error)
      if (chatId) {
        setValue(nextValue)
        setDraft(chatId, nextValue)
        setAttachments(previousAttachments)
        setSelectedAttachmentId(previousSelectedAttachmentId)
        setUploadError(previousUploadError)
      }
    } finally {
      newChatSubmittingRef.current = false
    }
  }

  function handleKeyDown(event: React.KeyboardEvent) {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
    if (prediction) {
      const modified = event.shiftKey || event.metaKey || event.ctrlKey || event.altKey
      const acceptKey = touchPrediction ? " " : "Tab"
      if (!modified && (event.key === "Escape" || event.key === acceptKey)) {
        event.preventDefault()
        event.stopPropagation()
        if (event.key === "Escape") dismissPrediction()
        else acceptPrediction()
        return
      }
      // A modified Space may also produce a plain insertText event.
      if (touchPrediction && event.key === " " && modified) dismissPrediction()
    }
    if (event.key === "Tab" && !event.shiftKey) {
      event.preventDefault()
      focusNextChatInput(textareaRef.current, document)
      return
    }

    if (event.key === "ArrowUp" && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey && value.length === 0 && previousPrompt) {
      event.preventDefault()
      setValue(previousPrompt)
      if (draftId) setDraft(draftId, previousPrompt)
      return
    }

    const isModifiedEnter = event.ctrlKey || event.metaKey
    const isDesktopLikeDevice = isDesktopLikeInputDevice()
    const alternate = nativeFollowUp && isModifiedEnter && event.key === "Enter" &&
      event.altKey === (chatSendShortcut === "ctrl-enter") && !event.shiftKey
    if (alternate && !value && !attachments.length && onSteerFirst && !disabled && !reconnecting && !hasBlockingUploadsInFlight()) {
      event.preventDefault()
      onSteerFirst()
      return
    }
    if (
      (alternate || isChatSendKey(event, chatSendShortcut, isDesktopLikeDevice))
      && !disabled
      && !hasBlockingUploadsInFlight()
      && (isModifiedEnter || nativeFollowUp ? canSubmit : hasTextToSend)
    ) {
      event.preventDefault()
      void handleSubmit(alternate ? !defaultSteer : defaultSteer)
    }
  }

  function handlePaste(event: React.ClipboardEvent<HTMLTextAreaElement>) {
    const files = getClipboardImageFiles(event.clipboardData.items, Date.now())
    const pastedText = event.clipboardData.getData("text/plain")
    const trimmedText = trimTrailingPastedNewlines(pastedText)
    const shouldTrimTrailingNewlines = pastedText.length > 0 && trimmedText !== pastedText

    if (files.length === 0 && !shouldTrimTrailingNewlines) return

    if (files.length > 0) {
      enqueueFiles(files)
    }

    if (shouldTrimTrailingNewlines) {
      event.preventDefault()
      const textarea = event.currentTarget
      const nextValue = replaceTextSelection({
        value,
        insertedText: trimmedText,
        selectionStart: textarea.selectionStart,
        selectionEnd: textarea.selectionEnd,
      })
      const nextCaretPosition = textarea.selectionStart + trimmedText.length
      setValue(nextValue)
      if (draftId) setDraft(draftId, nextValue)
      autoResize()
      requestAnimationFrame(() => {
        textarea.selectionStart = nextCaretPosition
        textarea.selectionEnd = nextCaretPosition
      })
      return
    }

    if (!hasClipboardTextPayload(event.clipboardData)) {
      event.preventDefault()
    }
  }

  function handleAttachmentPreview(attachment: ComposerAttachment) {
    const target = classifyAttachmentPreview(attachment)
    if (target.openInNewTab) {
      downloadUrl(attachment.contentUrl, attachment.displayName)
      return
    }

    setSelectedAttachmentId(attachment.id)
  }

  function removeAttachment(attachment: ComposerAttachment) {
    uploadFilesRef.current.delete(attachment.id)
    removedAttachmentIdsRef.current.add(attachment.id)
    setAttachments((current) => {
      const removed = current.find((item) => item.id === attachment.id)
      if (removed) cleanupAttachmentPreview(removed)
      return current.filter((item) => item.id !== attachment.id)
    })
    if (selectedAttachmentId === attachment.id) {
      setSelectedAttachmentId(null)
    }

    if (attachment.status === "uploaded") {
      removedAttachmentIdsRef.current.delete(attachment.id)
      void deleteUploadedAttachment(attachment)
    }

    if (attachment.status === "failed") {
      setUploadError(null)
    }
  }

  function retryFailedAttachments() {
    if (disabled || pendingUploadCountRef.current > 0) return
    const retry = attachmentsRef.current.filter(item => item.status === "failed" && uploadFilesRef.current.has(item.id))
    for (const attachment of retry) uploadQueueRef.current.push({ file: uploadFilesRef.current.get(attachment.id)!, attachmentId: attachment.id })
    pendingUploadCountRef.current += retry.length
    setPendingUploadCount(pendingUploadCountRef.current)
    setUploadError(null)
    processUploadQueue()
  }

  const actionClass = "shrink-0 h-10 md:h-11 mb-1 md:mb-1.5"
  const sendButtonClass = cn(actionClass, "w-10 md:w-11 rounded-full")
  const stopReply = workspaceTasks && canCancel && !canSubmit && !hasBlockingUploads
  const messageLabel = workspaceName ? "Message " + workspaceName : "Message this chat"
  const preferences = (
    <div data-stillon-part="composer-column" className={homeAccent ? cn(actionClass, "min-w-0 flex-1 flex flex-col justify-center max-sm:h-auto max-sm:mb-0 max-sm:order-last max-sm:basis-full max-sm:border-t max-sm:pt-1") : cn("relative py-3 max-w-[840px] mx-auto", isStandalone && "p-5 pt-3")}>
      <fieldset disabled={disabled} className="m-0 min-w-0 border-0 p-0 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden flex flex-row">
        <div className="min-w-3" />
        {preferencesReady ? <ChatPreferenceControls
          availableProviders={availableProviders}
          selectedProvider={selectedProvider}
          showExecIndicator={codexTransport === "exec"}
          providerLocked={providerLocked}
          model={providerPrefs.model}
          modelOptions={providerPrefs.modelOptions}
          onProviderChange={(provider) => {
            if (providerLocked) return
            resetChatComposerFromProvider(composerChatId, provider)
          }}
          onModelChange={(_, model) => {
            if (providerPrefs.provider === "agy") {
              updateComposerState(() => ({ ...providerPrefs, model, modelOptions: { reasoningEffort: "default" } }))
              return
            }
            if (providerLocked) {
              updateComposerState((state) => withNormalizedContextWindow(state, model))
              return
            }
            setChatComposerModel(composerChatId, model)
          }}
          onModelOptionChange={(change) => {
            switch (change.type) {
              case "claudeReasoningEffort":
                setReasoningEffort(change.effort)
                break
              case "addonReasoningEffort":
              case "deepseekReasoningEffort":
              case "codexReasoningEffort":
                setReasoningEffort(change.effort)
                break
              case "contextWindow":
                setClaudeContextWindow(change.contextWindow)
                break
              case "fastMode":
                updateComposerState(
                  (state) => {
                    if (state.provider === "deepseek" || (state.provider === "gemini" || state.provider === "agy")) return state
                    const next = structuredClone(state)
                    next.modelOptions.fastMode = change.fastMode
                    return next
                  }
                )
                break
            }
          }}
          permissionMode={providerPrefs.permissionMode}
          onPermissionModeChange={(change) => {
            if (change.provider !== providerPrefs.provider) return
            setEffectivePermissionMode(change.permissionMode)
          }}
          compactOnMobile={!!homeAccent}
          className={homeAccent ? "mx-0 max-sm:w-full max-sm:justify-between max-sm:[&>button]:min-h-9" : "max-w-[840px] mx-auto"}
        /> : (
          <div
            aria-label="Loading chat preferences"
            className="h-8 w-56 shrink-0 animate-pulse rounded-full bg-muted"
          />
        )}
        <div className="min-w-3" />
      </fieldset>
    </div>
  )

  return (
    <div>
      <div className={cn("px-3 pt-0", isStandalone && "px-5")}>
        <div data-stillon-part="composer-column" className="relative max-w-[840px] mx-auto rounded-[32px]">
          {reconnecting && <p role="status" className="mb-2 text-sm text-muted-foreground">Reconnecting to your computer…</p>}
          {mediaOverLimit && <p role="alert" className="mb-3 text-sm text-destructive">Images, audio, videos and PDFs are limited to 12 MiB combined. Remove an attachment to send.</p>}
          {!providerAvailable && <p role="status" className="mb-3 text-sm text-muted-foreground">This provider is unavailable. Your chat history is preserved. <a href="/settings/integrations" className="underline">Enable its integration</a> to continue.</p>}
          {providerAvailable && !addonModelAvailable && <p role="status" className="mb-3 text-sm text-muted-foreground">{(selectedProvider === "gemini" || selectedProvider === "agy")
            ? "This CLI model is unavailable. Open the model menu to refresh or choose another model."
            : <>This chat's model is no longer enabled. Select a model below, or enable it in <a href="/settings/providers" className="underline">model settings</a>.</>}</p>}
          {uploadActivityNotice || hasFailedUploads || uploadError ? (
            <div className="mb-2 space-y-1.5 px-1 text-sm">
              {uploadActivityNotice ? (
                <div
                  role="status"
                  aria-live="polite"
                  className="flex items-center gap-2 rounded-xl border border-border bg-muted/60 px-3 py-2 text-muted-foreground"
                >
                  <CircleDashed
                    aria-hidden="true"
                    className="h-4 w-4 shrink-0 animate-spin motion-reduce:animate-none"
                  />
                  <span>{attachments.some(item => item.uploadRetrying) ? "Reconnecting upload… Confirmed progress is kept." : uploadActivityNotice.message}</span>
                </div>
              ) : null}
              {hasFailedUploads || uploadError ? (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-xl border border-destructive/35 bg-destructive/10 px-3 py-2 text-destructive"
                >
                  <CircleAlert aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
                  <div>
                    <div>{uploadError ?? "An attachment upload failed."}</div>
                    {hasFailedUploads ? (
                      <div className="mt-0.5 text-xs text-muted-foreground">
                        {attachments.some(item => item.status === "failed" && uploadFilesRef.current.has(item.id))
                          ? <button type="button" className="underline" disabled={disabled || hasPendingUploads} onClick={retryFailedAttachments}>Retry failed uploads</button>
                          : "Remove the failed attachment to re-enable sending."}
                      </div>
                    ) : null}
                  </div>
                </div>
              ) : null}
            </div>
          ) : null}

          {attachments.length > 0 ? (
            <ScrollArea className="overflow-x-auto overflow-y-hidden whitespace-nowrap px-2 pb-2">
              <fieldset disabled={disabled} className="m-0 min-w-0 border-0 p-0 flex items-end gap-2 pt-2">
                {orderedAttachments.map((attachment) => (
                  <div
                    key={attachment.id}
                    className={cn("flex shrink-0 flex-col justify-end", attachment.status === "failed" && "text-destructive")}
                  >
                    {attachment.kind === "image" ? (
                      <AttachmentImageCard
                        attachment={attachment}
                        previewUrl={attachment.previewUrl}
                        uploadState={attachment.status === "uploaded" ? undefined : attachment.status}
                        uploadProgress={attachment.uploadProgress}
                        size="composer"
                        onClick={attachment.status === "uploaded" ? () => handleAttachmentPreview(attachment) : undefined}
                        onRemove={() => removeAttachment(attachment)}
                      />
                    ) : (
                      <AttachmentFileCard
                        attachment={attachment}
                        uploadState={attachment.status === "uploaded" ? undefined : attachment.status}
                        uploadProgress={attachment.uploadProgress}
                        onClick={attachment.status === "uploaded" ? () => handleAttachmentPreview(attachment) : undefined}
                        onRemove={() => removeAttachment(attachment)}
                      />
                    )}
                  </div>
                ))}
              </fieldset>
            </ScrollArea>
          ) : null}

          {picker && canChoose && projectId && <WorkspacePicker projectId={projectId} close={closePicker}
            choose={target => void chooseWorkspace(target)} />}
          {onDispatch && mention && <WorkspaceMention target={mention} disabled={dispatching}
            onRemove={() => void removeMention()} />}
          {onDispatch && mention && attachments.length>0 && <div className="px-4 py-1 text-sm">
            {canShare && !fileLimit && uploadedAttachments.every(a=>!!a.uploadDigest) ?
              <label className="flex cursor-pointer items-start gap-2 break-words">
                <input type="checkbox" checked={shareFiles} disabled={dispatching||hasBlockingUploads||chatBusy||planMode}
                  className="mt-1 shrink-0" onChange={e=>{setFileChoice(e.target.checked?fileKey:"");setDispatchError("")}}/>
                <span className="min-w-0 [overflow-wrap:anywhere]">Include {attachments.length===1?"this file":"these "+attachments.length+" files"} with the first task to {mention.name} this turn
                  <span className="block text-xs text-muted-foreground">
                    {chatBusy ? "Wait for this chat to finish to share files." : shareFiles ?
                      "The workspace keeps a copy. Members may see it." : "Files stay here. Your agent can still share relevant text."}
                  </span>
                </span>
              </label>
              : <span className="text-muted-foreground">{!canShare?"Text only. File sharing needs a compatible workspace and 30-day access.":
                fileLimit?"Files stay here. Workspace transfers allow up to 10 MiB total.":"Files stay here. Reattach the files to share them."}</span>}
          </div>}
          {dispatchError && <p role="alert" className="px-4 text-sm text-destructive">{dispatchError}</p>}
          {uiUpdate.feedback}
          <div data-stillon-part="composer" className={cn("flex items-end max-w-[840px] mx-auto border bg-background border-border rounded-[29px] pr-1.5",
            homeAccent && "flex-wrap rounded-3xl p-1 shadow-sm focus-within:shadow-md sm:p-2")}>
            <label
              aria-label="Add attachment"
              className={cn(
                buttonVariants({ variant: "ghost", size: "icon" }),
                actionClass,
                "relative ml-1 w-10 overflow-hidden md:w-11 rounded-full text-muted-foreground hover:text-foreground",
                disabled && "pointer-events-none opacity-50",
              )}
            >
              <Paperclip className="h-5 w-5" />
              <input
                type="file"
                multiple
                disabled={disabled||dispatching}
                aria-label="Add attachment"
                className="absolute inset-0 h-full w-full min-w-0 cursor-pointer opacity-0"
                onChange={(event) => {
                  const files = [...(event.target.files ?? [])]
                  if (files.length > 0) {
                    enqueueFiles(files)
                  }
                  event.target.value = ""
                }}
              />
            </label>
            {onDispatch && !planMode && !mention && <button className={cn(actionClass, "inline-flex w-10 items-center justify-center rounded-full font-sans text-[22px] md:w-11 font-medium text-muted-foreground hover:bg-muted disabled:opacity-50")}
              type="button" aria-label="Collaborate with..." aria-haspopup="dialog" aria-expanded={picker}
              disabled={disabled || dispatching || !canChoose} onClick={()=>setPicker(true)}>
              @
            </button>}
            {homeAccent && preferences}
            <div className={prediction ? "relative min-w-0 flex-1" : "contents"}>
              <Textarea
                ref={setTextareaRefs}
                placeholder={prediction ? "" : mention || workspaceTasks ? messageLabel + "…" : placeholder}
                aria-label={mention || workspaceTasks ? messageLabel : undefined}
                onCompositionStart={dismissPrediction}
                aria-description={prediction ? prediction + (touchPrediction ? "，按空格键接受" : " — Tab to accept, Escape to dismiss.") : undefined}
                value={value}
                autoFocus
                {...{ [CHAT_INPUT_ATTRIBUTE]: "" }}
                rows={homeAccent ? 2 : 1}
                onChange={(event) => {
                  if (touchPrediction && isPredictionSpace(event.target.value, event.nativeEvent as InputEvent)
                    && acceptPrediction(" ")) return
                  dismissPrediction()
                  if(canChoose && event.nativeEvent.isTrusted && event.target.value==="@" && !value && (event.nativeEvent as InputEvent).inputType==="insertText" && !(event.nativeEvent as InputEvent).isComposing){
                    setPicker(true)
                    return
                  }
                  setValue(event.target.value)
                  if (draftId) setDraft(draftId, event.target.value)
                  autoResize()
                }}
                onPaste={handlePaste}
                onKeyDown={handleKeyDown}
                disabled={disabled||dispatching}
                className={cn("text-base resize-none max-h-[200px] outline-none bg-transparent border-0 shadow-none",
                  homeAccent ? "order-first basis-full min-h-16 p-3" : "flex-1 p-3 md:p-4 !pr-2 pl-0 md:pl-6")}
              />
              {prediction && <PromptPredictionOverlay text={prediction} />}
            </div>
            {nativeFollowUp && canSubmit && (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className={cn(sendButtonClass, "mr-1 text-muted-foreground hover:bg-muted")}
                aria-label={otherAction}
                title={otherAction}
                disabled={disabled || reconnecting || hasBlockingUploads}
                onPointerDown={event => event.preventDefault()}
                onClick={() => void handleSubmit(!previewSteer)}
              >
                <FollowUpIcon action={otherAction} />
              </Button>
            )}
            <Button
              type="button"
              onPointerDown={(event) => {
                // Keep the composer focused without suppressing native click activation.
                event.preventDefault()
              }}
              onClick={event => {
                if (!disabled && (nativeFollowUp ? canSubmit : hasTextToSend) && !hasBlockingUploadsInFlight()) {
                  if (updateCommand && event.detail > 0) setUpdateTap(event.timeStamp)
                  void handleSubmit(previewSteer)
                } else if (canCancel) {
                  onCancel?.()
                } else if (!disabled && canSubmit && !hasBlockingUploadsInFlight()) {
                  void handleSubmit()
                }
              }}
              disabled={disabled || reconnecting || (!canSubmit && (!canCancel || updateTap !== undefined)) || hasBlockingUploads}
              title={updateCommand ? uiUpdate.action : nativeFollowUp && canSubmit && !hasBlockingUploads ? followUpAction : stopReply ? "Stop this reply. Workspace tasks continue." : undefined}
              aria-label={
                hasPendingUploads
                  ? "Uploading attachments"
                  : hasFailedUploads
                    ? "An attachment upload failed. Retry or remove it before sending."
                    : updateCommand ? uiUpdate.action
                    : nativeFollowUp && canSubmit ? followUpAction
                    : hasTextToSend || !canCancel
                      ? "Send message"
                      : stopReply ? "Stop this reply" : "Stop generating"
              }
              size="icon"
              style={homeAccent ? { backgroundColor: `color-mix(in srgb, ${homeAccent} 83%, black)`, color: "white" } : undefined}
              className={cn(sendButtonClass, "bg-slate-600 text-white dark:bg-white dark:text-slate-900 cursor-pointer -mr-0.5 md:mr-0 touch-manipulation disabled:bg-white/60 disabled:text-slate-700",
                stopReply && "w-auto gap-1.5 px-3 text-xs md:w-auto", homeAccent && "max-sm:ml-auto max-sm:mr-1")}
            >
              {hasPendingUploads ? (
                <CircleDashed aria-hidden="true" className="h-5 w-5 animate-spin motion-reduce:animate-none md:h-6 md:w-6" />
              ) : hasFailedUploads ? (
                <CircleAlert aria-hidden="true" className="h-5 w-5 md:h-6 md:w-6" />
              ) : updateCommand ? (
                <RefreshCw className="size-5" aria-hidden="true" />
              ) : nativeFollowUp && canSubmit ? (
                <FollowUpIcon action={followUpAction} />
              ) : hasTextToSend ? (
                <ArrowUp className="h-5 w-5 md:h-6 md:w-6" />
              ) : stopReply ? (
                <><span className="size-2.5 rounded-xs bg-current" />Stop reply</>
              ) : canCancel ? (
                <div className="w-3 h-3 md:w-4 md:h-4 rounded-xs bg-current" />
              ) : (
                <ArrowUp className="h-5 w-5 md:h-6 md:w-6" />
              )}
            </Button>
          </div>
        </div>
      </div>

      {!homeAccent && preferences}

      <AttachmentPreviewModal attachment={selectedAttachment} onOpenChange={(open) => !open && setSelectedAttachmentId(null)} />
    </div>
  )
})

export const ChatInput = memo(ChatInputInner)

async function deleteUploadedAttachment(attachment: ChatAttachment) {
  if (!attachment.contentUrl) return
  const deleteUrl = attachment.contentUrl.replace(/\/content$/, "")
  await fetch(deleteUrl, {
    method: "DELETE",
    credentials: "same-origin",
  }).catch(() => undefined)
}

function hydrateComposerAttachments(attachments: ChatAttachment[]): ComposerAttachment[] {
  return attachments.map((attachment) => ({
    ...attachment,
    status: "uploaded" as const,
  }))
}
