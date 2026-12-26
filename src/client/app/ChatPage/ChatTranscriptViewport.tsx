import { DelegationOrigin, WorkspaceReply,useWorkspaceReplies } from "../../components/chat-ui/DelegatedConversations"
import { LegendList, type LegendListRef } from "@legendapp/list/react"
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react"
import { ArrowDown, Ban, Download, Eye } from "lucide-react"
import { AnimatedShinyText } from "../../components/ui/animated-shiny-text"
import { DrainingIndicator } from "../../components/messages/DrainingIndicator"
import { QueuedUserMessage } from "../../components/messages/QueuedUserMessage"
import { OpenLocalLinkProvider, type OpenLocalLinkTarget } from "../../components/messages/shared"
import { ProcessingMessage } from "../../components/messages/ProcessingMessage"
import { isStoppingStatus } from "../derived"
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from "../../components/ui/context-menu"
import { OpenExternalContextMenuContent, fileActionItems } from "../../components/open-external-menu"
import { resolveTranscriptLocalFileDisposition, type LocalFileLinkAction } from "../../lib/transcriptLocalLinkPolicy"
import { cn } from "../../lib/utils"
import { getProjectRelativeFilePath, parseProjectRelativeFileLink } from "../../lib/pathUtils"
import {
  buildResolvedTranscriptRows,
  foldWorkRows,
  StillOnTranscriptRow,
  type ResolvedTranscriptRow,
  useStableResolvedRows,
} from "../StillOnTranscript"
import type { StillOnState } from "../useStillOnState"
import {
  CHAT_NAVBAR_OFFSET_PX,
  EMPTY_STATE_TEXT,
} from "./utils"

interface ChatTranscriptViewportProps {
  workspaceInbox?: Parameters<typeof useWorkspaceReplies>[0]
  projectId?: string | null
  activeChatId: string | null
  outputTarget?: string
  outputNavigationKey?: string
  listRef: React.RefObject<LegendListRef | null>
  messages: StillOnState["messages"]
  queuedMessages: StillOnState["queuedMessages"]
  transcriptPaddingBottom: number
  localPath: string | null | undefined
  latestToolIds: StillOnState["latestToolIds"]
  isHistoryLoading: boolean
  hasOlderHistory: boolean
  isProcessing: boolean
  runtimeStatus: string | null
  isDraining: boolean
  commandError: string | null
  loadOlderHistory: () => Promise<void>
  loadToolDetails: StillOnState["loadToolDetails"]
  onStopDraining: () => void
  onUpdateQueuedMessage?: StillOnState["handleUpdateQueuedMessage"]
  onSteerQueuedMessage: (queuedMessageId: string) => Promise<void>
  onRemoveQueuedMessage: (queuedMessageId: string) => Promise<void>
  onOpenLocalLink: (target: OpenLocalLinkTarget, action?: LocalFileLinkAction) => Promise<void>
  onOpenBrowserLink?: (address: string) => void
  canOpenHostFiles?: boolean
  asyncQuestionResponses: StillOnState["asyncQuestionResponses"]
  asyncQuestionsReadOnly?: boolean
  onAskUserQuestionSubmit: StillOnState["handleAskUserQuestion"]
  onAnswerAsyncQuestion: StillOnState["handleAnswerAsyncQuestion"]
  onExitPlanModeConfirm: StillOnState["handleExitPlanMode"]
  showScrollButton: boolean
  onIsAtEndChange: (isAtEnd: boolean) => void
  scrollToBottom: () => void
  typedEmptyStateText: string
  isEmptyStateTypingComplete: boolean
  showEmptyState: boolean
  platform?: NodeJS.Platform
  headerOffsetPx?: number
}

export interface HistoryAutoLoadGate {
  previousScrollTop: number | null
  armed: boolean
}

export function updateHistoryAutoLoadGate(
  gate: HistoryAutoLoadGate,
  scrollTop: number,
  canArm = true,
): HistoryAutoLoadGate {
  const movedTowardHistory = (
    canArm
    && gate.previousScrollTop !== null
    && scrollTop < gate.previousScrollTop - 1
  )
  return {
    previousScrollTop: scrollTop,
    armed: canArm && (gate.armed || movedTowardHistory),
  }
}

export function consumeHistoryAutoLoadGate(
  gate: HistoryAutoLoadGate,
  options: { hasOlderHistory: boolean; isHistoryLoading: boolean },
) {
  const shouldLoad = (
    gate.armed
    && options.hasOlderHistory
    && !options.isHistoryLoading
  )
  return {
    gate: shouldLoad ? { ...gate, armed: false } : gate,
    shouldLoad,
  }
}

export const ChatTranscriptViewport = memo(function ChatTranscriptViewport({
  projectId,
  activeChatId,
  outputTarget, outputNavigationKey,
  listRef,
  messages:originalMessages, workspaceInbox,
  queuedMessages,
  transcriptPaddingBottom,
  localPath,
  latestToolIds,
  isHistoryLoading,
  hasOlderHistory,
  isProcessing,
  runtimeStatus,
  isDraining,
  commandError,
  loadOlderHistory,
  loadToolDetails,
  onStopDraining,
  onUpdateQueuedMessage, onSteerQueuedMessage,
  onRemoveQueuedMessage,
  onOpenLocalLink,
  onOpenBrowserLink,
  canOpenHostFiles = false,
  asyncQuestionResponses,
  asyncQuestionsReadOnly = false,
  onAskUserQuestionSubmit,
  onAnswerAsyncQuestion,
  onExitPlanModeConfirm,
  showScrollButton,
  onIsAtEndChange,
  scrollToBottom,
  typedEmptyStateText,
  isEmptyStateTypingComplete,
  showEmptyState,
  platform = "darwin",
  headerOffsetPx = CHAT_NAVBAR_OFFSET_PX,
}: ChatTranscriptViewportProps) {
  const {items:messages,deliveries,origins}=useWorkspaceReplies(workspaceInbox,originalMessages)
  const previousRowCountRef = useRef(0)
  const historyAutoLoadGateRef = useRef<HistoryAutoLoadGate>({
    previousScrollTop: null,
    armed: false,
  })
  const localLinkMenuTriggerRef = useRef<HTMLSpanElement | null>(null)
  const [toolGroupExpanded, setToolGroupExpanded] = useState<Record<string, boolean>>({})
  const [localLinkMenuTarget, setLocalLinkMenuTarget] = useState<OpenLocalLinkTarget | null>(null)
  const isMac = platform === "darwin"

  const rawRows = useMemo(() => buildResolvedTranscriptRows(messages, {
    isLoading: isProcessing,
    localPath: localPath ?? undefined,
    latestToolIds,
  }), [isProcessing, latestToolIds, localPath, messages])
  const stableRows = useStableResolvedRows(rawRows)
  const resolvedRows = useMemo(() => foldWorkRows(stableRows, messages, isProcessing, toolGroupExpanded),
    [stableRows, messages, isProcessing, toolGroupExpanded])

  useEffect(() => {
    setToolGroupExpanded({})
    historyAutoLoadGateRef.current = {
      previousScrollTop: null,
      armed: false,
    }
  }, [activeChatId])

  useEffect(() => {
    const previousRowCount = previousRowCountRef.current
    previousRowCountRef.current = resolvedRows.length

    if (previousRowCount > 0 || resolvedRows.length === 0) {
      return
    }

    onIsAtEndChange(true)
    const frameId = window.requestAnimationFrame(() => {
      void listRef.current?.scrollToEnd?.({ animated: false })
    })
    return () => window.cancelAnimationFrame(frameId)
  }, [listRef, onIsAtEndChange, resolvedRows.length])

  // The source may precede the initial transcript window. Page through the
  // existing authorized history and let the virtual list mount the target.
  const located = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (!outputTarget || !outputNavigationKey || located.current === outputNavigationKey || isHistoryLoading) return
    const index = resolvedRows.findIndex(row => row.kind === "single" && row.message.id === outputTarget)
    if (index < 0) {
      if (hasOlderHistory && !commandError) void loadOlderHistory()
      return
    }
    let tries = 0
    const locate = () => {
      const node = document.getElementById("msg-" + outputTarget)
      if (node) {
        node.scrollIntoView({ block: "center" })
        node.animate([{ backgroundColor: "rgba(100,160,255,0.28)" }, { backgroundColor: "transparent" }], 2000)
        located.current = outputNavigationKey
        clearInterval(timer)
      } else if (++tries > 20) clearInterval(timer)
      else void listRef.current?.scrollToIndex({ index, animated: false, viewPosition: 0.5 })
    }
    const timer = setInterval(locate, 100)
    return () => clearInterval(timer)
  }, [outputTarget, outputNavigationKey, resolvedRows, isHistoryLoading, hasOlderHistory, commandError, loadOlderHistory, listRef])

  const handleToolGroupExpandedChange = useCallback((groupId: string, next: boolean) => {
    setToolGroupExpanded((current) => (
      current[groupId] === next
        ? current
        : {
            ...current,
            [groupId]: next,
          }
    ))
    if (next) {
      const row = resolvedRows.find((candidate) => candidate.id === groupId)
      if (row?.kind === "tool-group") {
        const toolIds = row.messages
          .filter((message) => message.kind === "tool_summary")
          .filter((message) => !message.summaryOnly)
          .map((message) => message.toolId)
        if (toolIds.length > 0) void loadToolDetails(toolIds)
      }
    }
  }, [loadToolDetails, resolvedRows])

  const handleScroll = useCallback((event?: unknown) => {
    const currentTarget = (
      typeof event === "object"
      && event !== null
      && "currentTarget" in event
      && event.currentTarget instanceof HTMLElement
    )
      ? event.currentTarget
      : listRef.current?.getScrollableNode?.()

    if (currentTarget instanceof HTMLElement) {
      historyAutoLoadGateRef.current = updateHistoryAutoLoadGate(
        historyAutoLoadGateRef.current,
        currentTarget.scrollTop,
        !isHistoryLoading,
      )
      const distanceFromEnd = currentTarget.scrollHeight - currentTarget.clientHeight - currentTarget.scrollTop
      onIsAtEndChange(distanceFromEnd <= 4)
      return
    }

    const state = listRef.current?.getState?.()
    if (state) {
      onIsAtEndChange(state.isAtEnd)
    }
  }, [isHistoryLoading, listRef, onIsAtEndChange])

  useEffect(() => {
    let cleanup: (() => void) | undefined
    const frameId = window.requestAnimationFrame(() => {
      const scrollNode = listRef.current?.getScrollableNode?.()
      if (!(scrollNode instanceof HTMLElement)) {
        return
      }

      const handleNativeScroll = () => {
        handleScroll({ currentTarget: scrollNode })
      }

      scrollNode.addEventListener("scroll", handleNativeScroll, { passive: true })
      handleNativeScroll()
      cleanup = () => {
        scrollNode.removeEventListener("scroll", handleNativeScroll)
      }
    })

    return () => {
      window.cancelAnimationFrame(frameId)
      cleanup?.()
    }
  }, [activeChatId, handleScroll, listRef, resolvedRows.length])

  const handleStartReached = useCallback(() => {
    const result = consumeHistoryAutoLoadGate(historyAutoLoadGateRef.current, {
      hasOlderHistory,
      isHistoryLoading,
    })
    historyAutoLoadGateRef.current = result.gate
    if (result.shouldLoad) {
      void loadOlderHistory()
    }
  }, [hasOlderHistory, isHistoryLoading, loadOlderHistory])

  const handleExplicitLoadOlderHistory = useCallback(() => {
    historyAutoLoadGateRef.current = {
      ...historyAutoLoadGateRef.current,
      armed: false,
    }
    void loadOlderHistory()
  }, [loadOlderHistory])

  const handleOpenLocalLinkClick = useCallback((target: OpenLocalLinkTarget) => {
    if (target.trigger !== "contextmenu") {
      void onOpenLocalLink(target)
      return
    }

    setLocalLinkMenuTarget(target)
    window.requestAnimationFrame(() => {
      const trigger = localLinkMenuTriggerRef.current
      if (!trigger) return
      const clientX = target.clientX ?? window.innerWidth / 2
      const clientY = target.clientY ?? window.innerHeight / 2
      trigger.dispatchEvent(new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        clientX,
        clientY,
        view: window,
      }))
    })
  }, [onOpenLocalLink])

  const resolveProjectFileLink = useCallback((href: string | undefined | null) => (
    parseProjectRelativeFileLink(href, localPath)
  ), [localPath])

  const asyncQuestionResponseByKey = useMemo(
    () => new Map(asyncQuestionResponses.map((entry) => [entry.questionKey, entry])),
    [asyncQuestionResponses],
  )

  const renderItem = useCallback(({ item }: { item: ResolvedTranscriptRow }) => (
    <div data-stillon-part="chat-column" className="mx-auto w-full max-w-[800px] pb-5" data-transcript-row-id={item.id}>
      {item.kind === "single" && item.message.kind === "user_prompt" && <DelegationOrigin origin={origins.get(item.message.id)} sharedAgentTask={item.message.sharedAgentTask} />}
      {deliveries.has(item.id) ? <WorkspaceReply key={item.id} chat={activeChatId!} item={deliveries.get(item.id)!}/> : <StillOnTranscriptRow
        row={item}
        toolGroupExpanded={item.kind !== "single" ? (toolGroupExpanded[item.id] ?? false) : undefined}
        onToolGroupExpandedChange={handleToolGroupExpandedChange}
        asyncQuestionResponses={asyncQuestionResponseByKey}
        asyncQuestionsReadOnly={asyncQuestionsReadOnly}
        onAskUserQuestionSubmit={onAskUserQuestionSubmit}
        onAnswerAsyncQuestion={onAnswerAsyncQuestion}
        onExitPlanModeConfirm={onExitPlanModeConfirm}
      />}
    </div>
  ), [activeChatId,deliveries,origins,handleToolGroupExpandedChange, asyncQuestionResponseByKey, asyncQuestionsReadOnly, onAskUserQuestionSubmit, onAnswerAsyncQuestion, onExitPlanModeConfirm, toolGroupExpanded])

  const rowState = useMemo(() => ({toolGroupExpanded, deliveries, origins}), [toolGroupExpanded, deliveries, origins])
  const listHeader = (
    <div data-stillon-part="chat-column" className="mx-auto w-full max-w-[800px]" style={{ paddingTop: `${headerOffsetPx}px` }}>
      {isHistoryLoading ? (
        <div className="flex justify-center pb-4">
          <span className="text-sm translate-y-[-0.5px]">
            <AnimatedShinyText
              animate
              shimmerWidth={Math.max(20, "Loading more messages...".length * 3)}
            >
              Loading more messages...
            </AnimatedShinyText>
          </span>
        </div>
      ) : hasOlderHistory ? (
        <div className="flex justify-center pb-4">
          <button
            type="button"
            className="rounded-full border border-border/70 bg-background/80 px-3 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            onClick={handleExplicitLoadOlderHistory}
          >
            Load earlier messages
          </button>
        </div>
      ) : null}
    </div>
  )

  const listFooter = (
    <div data-stillon-part="chat-column" className="mx-auto w-full max-w-[800px]">
      {isProcessing || isStoppingStatus(runtimeStatus ?? undefined) ? (
        <ProcessingMessage
          key={activeChatId}
          latest={originalMessages.at(-1)}
          status={runtimeStatus ?? undefined}
          beforeQueue={resolvedRows.length > 0 && queuedMessages.length > 0}
        />
      ) : null}
      {queuedMessages.map((message, index) => (
        <QueuedUserMessage
          key={message.id}
          message={message}
          onRemove={() => void onRemoveQueuedMessage(message.id)}
          onUpdate={onUpdateQueuedMessage}
          canMoveUp={index > 0}
          canMoveDown={index < queuedMessages.length - 1}
          onSendNow={() => void onSteerQueuedMessage(message.id)}
        />
      ))}
      {!isProcessing && isDraining ? (
        <DrainingIndicator onStop={() => void onStopDraining()} />
      ) : null}
      {commandError ? (
        <div className="rounded-xl border border-destructive/20 bg-destructive/5 px-4 py-3 text-sm text-destructive">
          {commandError}
        </div>
      ) : null}
    </div>
  )

  return (
    <>
      <OpenLocalLinkProvider
        onOpenLocalLink={handleOpenLocalLinkClick}
        onOpenBrowserLink={onOpenBrowserLink}
        resolveLocalLink={resolveProjectFileLink}
        projectId={projectId}
        localPath={localPath}
      >
        <LegendList<ResolvedTranscriptRow>
          ref={listRef}
          data={resolvedRows}
          extraData={rowState}
          keyExtractor={keyExtractor}
          renderItem={renderItem}
          estimatedItemSize={96}
          initialScrollAtEnd
          maintainScrollAtEnd
          maintainScrollAtEndThreshold={0.1}
          maintainVisibleContentPosition
          onScroll={handleScroll}
          onStartReached={handleStartReached}
          onStartReachedThreshold={0.1}
          className="h-full flex-1 overflow-x-hidden overscroll-y-contain px-3 scroll-pt-[72px] [scrollbar-gutter:auto]"
          contentContainerStyle={{ paddingBottom: transcriptPaddingBottom + 10 }}
          ListHeaderComponent={listHeader}
          ListFooterComponent={listFooter}
        />
      </OpenLocalLinkProvider>

      <ContextMenu onOpenChange={(open) => {
        if (!open) {
          setLocalLinkMenuTarget(null)
        }
      }}>
        <ContextMenuTrigger asChild>
          <span
            ref={localLinkMenuTriggerRef}
            aria-hidden="true"
            className="pointer-events-none fixed size-px opacity-0"
            style={{
              left: localLinkMenuTarget?.clientX ?? 0,
              top: localLinkMenuTarget?.clientY ?? 0,
            }}
          />
        </ContextMenuTrigger>
        {localLinkMenuTarget && canOpenHostFiles ? (
          <OpenExternalContextMenuContent
            isMac={isMac}
            onPreview={resolveTranscriptLocalFileDisposition({hostname: window.location.hostname, filePath: localLinkMenuTarget.path, isProjectFile: Boolean(getProjectRelativeFilePath(localLinkMenuTarget.path, localPath))}) === "preview"
              ? () => { void onOpenLocalLink({ ...localLinkMenuTarget, trigger: "click" }) } : undefined}
            onDownload={getProjectRelativeFilePath(localLinkMenuTarget.path, localPath)
              ? () => { void onOpenLocalLink(localLinkMenuTarget, "download") } : undefined}
            onOpenExternal={(action) => {
              void onOpenLocalLink(localLinkMenuTarget, action)
            }}
          />
        ) : localLinkMenuTarget ? (
          <RemoteFileContextMenuContent
            target={localLinkMenuTarget}
            localPath={localPath}
            onActivate={() => {
              void onOpenLocalLink({ ...localLinkMenuTarget, trigger: "click" })
            }}
            onDownload={() => { void onOpenLocalLink(localLinkMenuTarget, "download") }}
          />
        ) : null}
      </ContextMenu>

      {showEmptyState && !deliveries.size ? (
        <div
          className="pointer-events-none absolute inset-x-4 animate-fade-in"
          style={{
            top: headerOffsetPx,
            bottom: transcriptPaddingBottom,
          }}
        >
          <div className="mx-auto flex h-full max-w-[800px] items-center justify-center">
            <div className="flex flex-col items-center justify-center gap-4 text-muted-foreground opacity-70">
              <img
                src="/stillon-mark.svg"
                alt=""
                className="stillon-empty-state-flower size-8 rounded-lg object-contain opacity-80"
                draggable={false}
              />
              <div
                className="stillon-empty-state-text flex max-w-xs items-center text-center text-base font-normal text-muted-foreground"
                aria-label={EMPTY_STATE_TEXT}
              >
                <span className="relative inline-grid place-items-start">
                  <span className="invisible col-start-1 row-start-1 flex items-center whitespace-pre">
                    <span>{EMPTY_STATE_TEXT}</span>
                    <span className="stillon-typewriter-cursor-slot" aria-hidden="true" />
                  </span>
                  <span className="col-start-1 row-start-1 flex items-center whitespace-pre">
                    <span>{typedEmptyStateText}</span>
                    <span className="stillon-typewriter-cursor-slot" aria-hidden="true">
                      <span
                        className="stillon-typewriter-cursor"
                        data-typing-complete={isEmptyStateTypingComplete ? "true" : "false"}
                      />
                    </span>
                  </span>
                </span>
              </div>
            </div>
          </div>
        </div>
      ) : null}

      <div
        style={{ bottom: transcriptPaddingBottom - 20 }}
        className={cn(
          "absolute left-1/2 z-10 -translate-x-1/2 transition-all",
          showScrollButton
            ? "scale-100 duration-300 ease-[cubic-bezier(0.34,1.56,0.64,1)]"
            : "pointer-events-none scale-60 opacity-0 blur-sm duration-300 ease-out",
        )}
      >
        <button
          onClick={scrollToBottom}
          className="flex aspect-square cursor-pointer items-center gap-1.5 rounded-full border border-border bg-white px-2 text-sm text-primary transition-colors hover:bg-muted hover:text-foreground dark:border-slate-600 dark:bg-slate-700 dark:text-slate-100 dark:hover:bg-slate-600"
        >
          <ArrowDown className="h-5 w-5" />
        </button>
      </div>
    </>
  )
})

function RemoteFileContextMenuContent({
  target,
  localPath,
  onActivate,
  onDownload,
}: {
  target: OpenLocalLinkTarget
  localPath: string | null | undefined
  onActivate: () => void
  onDownload: () => void
}) {
  const canDownload = true
  const canPreview = resolveTranscriptLocalFileDisposition({hostname: "remote.invalid", filePath: target.path, isProjectFile: canDownload}) === "preview"
  const items = fileActionItems({local:false,isMac:false,preview:canPreview,download:canDownload})

  return (
    <ContextMenuContent className="rounded-lg p-1">
      {items.map(({action,label}) => <ContextMenuItem key={action}
        className="rounded-md text-sm font-normal focus:bg-accent focus:text-accent-foreground hover:bg-accent hover:text-accent-foreground"
        onSelect={(event) => {
          event.preventDefault()
          if (action === "download") onDownload()
          else onActivate()
        }}
      >
        <span className="flex items-center gap-3">
          {action === "download" ? <Download className="size-5" /> : <Eye className="size-5" />}
          <span>{label}</span>
        </span>
      </ContextMenuItem>)}
      {!items.length && <ContextMenuItem disabled><Ban className="size-4" />Unavailable outside workspace</ContextMenuItem>}
    </ContextMenuContent>
  )
}

function keyExtractor(item: ResolvedTranscriptRow) {
  return item.id
}
