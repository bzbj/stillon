import { SessionStatistics } from "../../components/chat-ui/SessionStatistics"
import { memo, type RefObject } from "react"
import { ChatInput, type ChatInputHandle } from "../../components/chat-ui/ChatInput"
import type { StillOnState } from "../useStillOnState"
import type { CodexTransport } from "../../../shared/types"

interface ChatInputDockProps {
  onDispatch?: React.ComponentProps<typeof ChatInput>["onDispatch"]
  workspaceConnection?: React.ComponentProps<typeof ChatInput>["workspaceConnection"]
  workspaceName?: string
  workspaceBusy: boolean
  workspaceTasks: boolean
  planMode?: boolean
  reconnecting: boolean
  statistics?: import("../../../shared/session-statistics").SessionStatistics | null
  inputRef: RefObject<HTMLDivElement | null>
  onLayoutChange: () => void
  chatInputRef: RefObject<ChatInputHandle | null>
  chatInputElementRef: RefObject<HTMLTextAreaElement | null>
  activeChatId: string | null
  previousPrompt: string | null
  promptPrediction?: StillOnState["promptPrediction"]
  hasSelectedProject: boolean
  runtimeStatus: string | null
  onSteerFirst?: () => void
  canCancel: boolean
  projectId: string | null
  activeProvider: "claude" | "codex" | "deepseek" | "gemini" | "agy" | null
  codexTransport: CodexTransport | null
  focusWhenReady?: boolean
  preferencesReady: boolean
  availableProviders: StillOnState["availableProviders"]
  onSubmit: StillOnState["handleSend"]
  onCancel: () => void
}

export const ChatInputDock = memo(function ChatInputDock({
  reconnecting,
  statistics,
  inputRef,
  onLayoutChange,
  chatInputRef,
  chatInputElementRef,
  activeChatId,
  previousPrompt,
  promptPrediction,
  hasSelectedProject,
  runtimeStatus,
  onSteerFirst, canCancel,
  projectId,
  activeProvider,
  codexTransport,
  focusWhenReady,
  preferencesReady,
  availableProviders,
  onSubmit, onDispatch, workspaceConnection, workspaceName, workspaceBusy, workspaceTasks, planMode,
  onCancel,
}: ChatInputDockProps) {
  return (
    <div className="absolute bottom-0 left-0 right-0 z-20 pointer-events-none">
      <div className="bg-gradient-to-t from-background via-background pointer-events-auto" ref={inputRef}>
        <SessionStatistics
          key={`statistics:${activeChatId ?? "new-chat"}`}
          statistics={statistics ?? null}
          timingUnavailable={activeProvider === "codex" && codexTransport === "exec"}
          onLayoutChange={onLayoutChange}
        />
        <ChatInput
          reconnecting={reconnecting}
          ref={chatInputRef}
          inputElementRef={chatInputElementRef}
          onLayoutChange={onLayoutChange}
          key={`input:${activeChatId ?? "new-chat"}`}
          onSubmit={onSubmit} onDispatch={onDispatch}
          workspaceConnection={workspaceConnection}
          workspaceName={workspaceName}
          workspaceBusy={workspaceBusy}
          workspaceTasks={workspaceTasks}
          planMode={planMode}
          onCancel={onCancel}
          disabled={!hasSelectedProject || !preferencesReady}
          onSteerFirst={onSteerFirst}
          canCancel={canCancel}
          chatId={activeChatId}
          projectId={projectId}
          activeProvider={activeProvider}
          codexTransport={codexTransport}
          focusWhenReady={focusWhenReady}
          preferencesReady={preferencesReady}
          availableProviders={availableProviders}
          previousPrompt={previousPrompt}
          promptPrediction={promptPrediction}
        />
      </div>
    </div>
  )
})
