import { notifyAddonsChanged } from "../../hooks/useProviderCatalog"
import { codexEffortLabel } from "../../../shared/codex-model-policy"
import { useState, type ComponentType, type SVGProps } from "react"
import { Bot, Box, Brain, Gauge, LockOpen, Shield, ShieldCheck, ShieldQuestion, ShieldX, SquareMenu, SquareMinus, Wrench, Zap } from "lucide-react"
import {
  DEEPSEEK_PERMISSION_OPTIONS,
  isAddonProvider,
  type AddonProvider,
  type DeepSeekModelOptions,
  type DeepSeekReasoningEffort,
  type DeepSeekPermissionMode,
  CLAUDE_CONTEXT_WINDOW_OPTIONS,
  CLAUDE_PERMISSION_OPTIONS,
  CLAUDE_REASONING_OPTIONS,
  CODEX_PERMISSION_OPTIONS,
  DEFAULT_CLAUDE_PERMISSION_MODE,
  DEFAULT_CODEX_PERMISSION_MODE,
  getCodexReasoningOptions,
  getProviderCatalog,
  supportsCodexFastMode,
  type AgentProvider,
  type ClaudeContextWindow,
  type ClaudeModelOptions,
  type ClaudePermissionMode,
  type ClaudeReasoningEffort,
  type CodexModelOptions,
  type CodexPermissionMode,
  type CodexReasoningEffort,
  type ProviderCatalogEntry,
  supportsClaudeMaxReasoningEffort,
} from "../../../shared/types"
import { cn } from "../../lib/utils"
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover"

type IconComponent = ComponentType<SVGProps<SVGSVGElement>>

function AnthropicIcon({ className, ...props }: SVGProps<SVGSVGElement>) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
      className={cn("shrink-0", className)}
      {...props}
    >
      <path d="M17.3041 3.541h-3.6718l6.696 16.918H24Zm-10.6082 0L0 20.459h3.7442l1.3693-3.5527h7.0052l1.3693 3.5528h3.7442L10.5363 3.5409Zm-.3712 10.2232 2.2914-5.9456 2.2914 5.9456Z" />
    </svg>
  )
}

function OpenAIIcon({ className, ...props }: SVGProps<SVGSVGElement>) {
  return (
    <svg
      viewBox="0 0 158.7128 157.296"
      fill="currentColor"
      aria-hidden="true"
      className={cn("shrink-0", className)}
      {...props}
    >
      <path d="M60.8734 57.2556V42.3124c0-1.2586.4722-2.2029 1.5728-2.8314l30.0443-17.3023c4.0899-2.3593 8.9662-3.4599 13.9988-3.4599 18.8759 0 30.8307 14.6289 30.8307 30.2006 0 1.1007 0 2.3593-.158 3.6178l-31.1446-18.2467c-1.8872-1.1006-3.7754-1.1006-5.6629 0L60.8734 57.2556Zm70.1542 58.2005V79.7487c0-2.2028-.9446-3.7756-2.8318-4.8763l-39.481-22.9651 12.8982-7.3934c1.1007-.6285 2.0453-.6285 3.1458 0l30.0441 17.3024c8.6523 5.0341 14.4708 15.7296 14.4708 26.1107 0 11.9539-7.0769 22.965-18.2461 27.527ZM51.593 83.9964l-12.8982-7.5497c-1.1007-.6285-1.5728-1.5728-1.5728-2.8314V39.0105c0-16.8303 12.8982-29.5722 30.3585-29.5722 6.607 0 12.7403 2.2029 17.9324 6.1349l-30.987 17.9324c-1.8871 1.1007-2.8314 2.6735-2.8314 4.8764v45.6159ZM79.3562 100.0403 60.8733 89.6592V67.6383l18.4829-10.3811 18.4812 10.3811v22.0209l-18.4812 10.3811Zm11.8757 47.8188c-6.607 0-12.7403-2.2031-17.9324-6.1344l30.9866-17.9333c1.8872-1.1005 2.8318-2.6728 2.8318-4.8759v-45.616l13.0564 7.5498c1.1005.6285 1.5723 1.5728 1.5723 2.8314v34.6051c0 16.8297-13.0564 29.5723-30.5147 29.5723ZM53.9522 112.7822 23.9079 95.4798c-8.652-5.0343-14.471-15.7296-14.471-26.1107 0-12.1119 7.2356-22.9652 18.403-27.5272v35.8634c0 2.2028.9443 3.7756 2.8314 4.8763l39.3248 22.8068-12.8982 7.3938c-1.1007.6287-2.045.6287-3.1456 0ZM52.2229 138.5791c-17.7745 0-30.8306-13.3713-30.8306-29.8871 0-1.2585.1578-2.5169.3143-3.7754l30.987 17.9323c1.8871 1.1005 3.7757 1.1005 5.6628 0l39.4811-22.807v14.9435c0 1.2585-.4721 2.2021-1.5728 2.8308l-30.0443 17.3025c-4.0898 2.359-8.9662 3.4605-13.9989 3.4605h.0014ZM91.2319 157.296c19.0327 0 34.9188-13.5272 38.5383-31.4594 17.6164-4.562 28.9425-21.0779 28.9425-37.908 0-11.0112-4.719-21.7066-13.2133-29.4143.7867-3.3035 1.2595-6.607 1.2595-9.909 0-22.4929-18.2471-39.3247-39.3251-39.3247-4.2461 0-8.3363.6285-12.4262 2.045-7.0792-6.9213-16.8318-11.3254-27.5271-11.3254-19.0331 0-34.9191 13.5268-38.5384 31.4591C11.3255 36.0212 0 52.5373 0 69.3675c0 11.0112 4.7184 21.7065 13.2125 29.4142-.7865 3.3035-1.2586 6.6067-1.2586 9.9092 0 22.4923 18.2466 39.3241 39.3248 39.3241 4.2462 0 8.3362-.6277 12.426-2.0441 7.0776 6.921 16.8302 11.3251 27.5271 11.3251Z" />
    </svg>
  )
}

export const PROVIDER_ICONS: Record<AgentProvider, IconComponent> = {
  claude: AnthropicIcon,
  codex: OpenAIIcon,
  gemini: Bot,
  agy: Bot,
  deepseek: Bot,
}

export const INPUT_POPOVER_MENU_CLASS = "w-64 max-h-[calc(var(--radix-popover-content-available-height)-0.5rem)] overflow-y-auto overscroll-contain p-1"

export function PopoverMenuItem({
  onClick,
  selected,
  icon,
  label,
  description,
  disabled,
}: {
  onClick: () => void
  selected: boolean
  icon: React.ReactNode
  label: React.ReactNode
  description?: string
  disabled?: boolean
}) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      className={cn(
        "w-full flex items-center gap-2 p-2 border border-border/0 rounded-lg text-left transition-opacity",
        selected ? "bg-muted border-border" : "hover:opacity-60",
        disabled && "opacity-40 cursor-not-allowed"
      )}
    >
      {icon}
      <div>
        <div className="text-sm font-medium">{label}</div>
        {description ? <div className="text-xs text-muted-foreground">{description}</div> : null}
      </div>
    </button>
  )
}

export function InputPopover({
  trigger,
  onOpen,
  triggerClassName,
  disabled = false,
  children,
}: {
  trigger: React.ReactNode
  onOpen?: () => void
  triggerClassName?: string
  disabled?: boolean
  children: React.ReactNode | ((close: () => void) => React.ReactNode)
}) {
  const [open, setOpen] = useState(false)

  if (disabled) {
    return (
      <button
        disabled
        className={cn(
          "flex items-center gap-1.5 px-2 py-1 text-sm rounded-md text-muted-foreground [&>svg]:shrink-0 opacity-70 cursor-default [&>span]:whitespace-nowrap",
          triggerClassName
        )}
      >
        {trigger}
      </button>
    )
  }

  return (
    <Popover open={open} onOpenChange={next => { setOpen(next); if (next) onOpen?.() }}>
      <PopoverTrigger asChild>
        <button
          className={cn(
            "flex items-center gap-1.5 px-2 py-1 text-sm rounded-md transition-colors text-muted-foreground [&>svg]:shrink-0 [&>span]:whitespace-nowrap",
            "hover:bg-muted/50",
            triggerClassName
          )}
        >
          {trigger}
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="center"
        className={INPUT_POPOVER_MENU_CLASS}
      >
        <div className="space-y-1">{typeof children === "function" ? children(() => setOpen(false)) : children}</div>
      </PopoverContent>
    </Popover>
  )
}

export type ModelOptionChange =
  | { type: "addonReasoningEffort"; provider: AddonProvider; effort: string }
  | { type: "deepseekReasoningEffort"; effort: DeepSeekReasoningEffort }
  | { type: "claudeReasoningEffort"; effort: ClaudeReasoningEffort }
  | { type: "contextWindow"; contextWindow: ClaudeContextWindow }
  | { type: "codexReasoningEffort"; effort: CodexReasoningEffort }
  | { type: "fastMode"; fastMode: boolean }

export type PermissionModeChange =
  | { provider: AddonProvider; permissionMode: DeepSeekPermissionMode }
  | { provider: "claude"; permissionMode: ClaudePermissionMode }
  | { provider: "codex"; permissionMode: CodexPermissionMode }

interface ChatPreferenceControlsProps {
  availableProviders: ProviderCatalogEntry[]
  selectedProvider: AgentProvider
  showExecIndicator?: boolean
  showProviderPicker?: boolean
  providerLocked?: boolean
  model: string
  modelOptions: ClaudeModelOptions | CodexModelOptions | DeepSeekModelOptions
  onProviderChange?: (provider: AgentProvider) => void
  modelRefresh?: { run: (force: boolean) => void; pending: boolean; failed: boolean; added?: string[] }
  onModelChange: (provider: AgentProvider, model: string) => void
  onModelOptionChange: (change: ModelOptionChange) => void
  permissionMode?: ClaudePermissionMode | CodexPermissionMode
  compactOnMobile?: boolean
  onPermissionModeChange?: (change: PermissionModeChange) => void
  className?: string
}

export function ChatPreferenceControls({
  availableProviders,
  selectedProvider,
  showExecIndicator = false,
  showProviderPicker = true,
  providerLocked = false,
  model,
  modelOptions,
  onProviderChange,
  modelRefresh,
  onModelChange,
  onModelOptionChange,
  permissionMode,
  onPermissionModeChange,
  compactOnMobile,
  className,
}: ChatPreferenceControlsProps) {
  const [discovery, setDiscovery] = useState<"idle" | "pending" | "failed" | "shared">("idle")
  if (selectedProvider === "gemini" || selectedProvider === "agy") {
    modelRefresh = {
      pending: discovery === "pending", failed: discovery === "failed", added: [],
      async run(force) {
        if (discovery === "pending" || discovery === "shared") return
        setDiscovery("pending")
        try {
          const response = await fetch(`/api/addons/${selectedProvider}/models` + (force ? "?force=1" : ""), { method: "POST" })
          if (response.status === 403) { setDiscovery("shared"); return }
          if (!response.ok) throw new Error()
          notifyAddonsChanged()
          setDiscovery("idle")
        } catch { setDiscovery("failed") }
      },
    }
  }
  const providerConfig = availableProviders.find((provider) => provider.id === selectedProvider) ?? getProviderCatalog(selectedProvider)
  const addonEfforts = providerConfig.models.find(candidate => candidate.id === model)?.efforts ?? providerConfig.efforts
  const ProviderIcon = PROVIDER_ICONS[selectedProvider]
  const secondaryLabel = compactOnMobile ? "max-sm:sr-only" : undefined
  const ModelIcon = Box
  const claudeModelOptions = selectedProvider === "claude" ? modelOptions as ClaudeModelOptions : null
  const codexModelOptions = selectedProvider === "codex" ? modelOptions as CodexModelOptions : null
  const contextWindowOptions = providerConfig.models.find((candidate) => candidate.id === model)?.contextWindowOptions ?? []
  const codexReasoningOptions = getCodexReasoningOptions(model).map(id => ({ id, label: codexEffortLabel(id) }))
  const claudeFast = selectedProvider === "claude" && providerConfig.models.some(option => option.id === model && option.supportsFastMode)
  const fastModeSupported = claudeFast || (selectedProvider === "codex" && supportsCodexFastMode(model))
  const fastMode = (claudeModelOptions ?? codexModelOptions)?.fastMode
  const selectedContextWindow = claudeModelOptions?.contextWindow ?? CLAUDE_CONTEXT_WINDOW_OPTIONS[0].id
  const ContextWindowIcon = selectedContextWindow === "1m" ? SquareMenu : SquareMinus
  const permissionOptions = (selectedProvider === "gemini" || selectedProvider === "agy") ? [{ id: "request" as const, label: "CLI approvals", description: "Uses local CLI policies. StillOn asks when the CLI requests permission." }] : isAddonProvider(selectedProvider) ? DEEPSEEK_PERMISSION_OPTIONS.filter(option => !providerConfig.capabilities || providerConfig.capabilities.permissions.some(id => id === option.id)) : selectedProvider === "claude" ? CLAUDE_PERMISSION_OPTIONS : CODEX_PERMISSION_OPTIONS
  const defaultPermissionMode = isAddonProvider(selectedProvider) ? "request" : selectedProvider === "claude" ? DEFAULT_CLAUDE_PERMISSION_MODE : DEFAULT_CODEX_PERMISSION_MODE
  const selectedPermission = permissionOptions.find((option) => option.id === (permissionMode ?? defaultPermissionMode)) ?? permissionOptions[0]

  function permissionIcon(id: string, className = "h-4 w-4 text-muted-foreground") {
    switch (id) {
      case "request":
      case "default":
        return <ShieldQuestion className={className} />
      case "auto":
        return <Bot className={className} />
      case "full":
      case "bypassPermissions":
        return <LockOpen className={className} />
      case "acceptEdits":
        return <ShieldCheck className={className} />
      case "dontAsk":
        return <ShieldX className={className} />
      default:
        return <Shield className={className} />
    }
  }

  return (
    <div className={cn("flex md:justify-center items-center gap-0.5", className)}>
      {showProviderPicker ? (
        <InputPopover
          disabled={providerLocked || !onProviderChange}
          trigger={(
            <>
              <ProviderIcon className="h-3.5 w-3.5" />
              <span className={compactOnMobile ? "max-[380px]:sr-only" : undefined}>{providerConfig?.label ?? selectedProvider}</span>
              {showExecIndicator && selectedProvider === "codex" ? (
                <span role="img" aria-label="Codex Exec mode" title="Codex Exec mode" className="ml-0.5 inline-flex text-foreground/80">
                  <Wrench className="h-3.5 w-3.5" aria-hidden="true" />
                </span>
              ) : null}
            </>
          )}
        >
          {(close) => availableProviders.map((provider) => {
            const Icon = PROVIDER_ICONS[provider.id]
            return (
              <PopoverMenuItem
                key={provider.id}
                onClick={() => {
                  onProviderChange?.(provider.id)
                  close()
                }}
                selected={selectedProvider === provider.id}
                icon={<Icon className="h-4 w-4 text-muted-foreground" />}
                label={provider.label}
              />
            )
          })}
        </InputPopover>
      ) : null}

      <InputPopover
        triggerClassName={compactOnMobile ? "max-sm:min-w-0" : undefined}
        onOpen={() => modelRefresh?.run(false)}
        trigger={(
          <>
            <ModelIcon className="h-3.5 w-3.5" />
            <span className={compactOnMobile ? "max-sm:truncate" : undefined}>{providerConfig.models.find((candidate) => candidate.id === model)?.label ?? model}</span>
          </>
        )}
      >
        {(close) => <>{providerConfig.models.map((candidate) => {
          const Icon = Box
          return (
            <PopoverMenuItem
              key={candidate.id}
              onClick={() => {
                onModelChange(selectedProvider, candidate.id)
                if (selectedProvider === "deepseek" && candidate.efforts) onModelOptionChange({ type: "addonReasoningEffort", provider: selectedProvider, effort: "default" })
                close()
              }}
              selected={model === candidate.id}
              icon={<Icon className="h-4 w-4 text-muted-foreground" />}
              label={modelRefresh?.added?.includes(candidate.id) ? <>{candidate.label} <span className="text-xs text-emerald-500">NEW</span></> : candidate.label}
              description={candidate.description}
            />
          )
        })}
        {modelRefresh && !((selectedProvider === "gemini" || selectedProvider === "agy") && discovery === "shared") && <div className="border-t p-1">
          <button type="button" className="w-full rounded px-2 py-1 text-left text-sm hover:bg-muted disabled:opacity-60"
            disabled={modelRefresh.pending} onClick={() => modelRefresh.run(true)}>
            {modelRefresh.pending ? "Refreshing…" : "Refresh models"}
          </button>
          {modelRefresh.failed && <p role="status" className="px-2 text-xs text-muted-foreground">{(selectedProvider === "gemini" || selectedProvider === "agy") ? "Refresh failed. Check CLI sign-in. Saved models remain available." : "Refresh failed. Showing saved models."}</p>}
        </div>}
        </>}
      </InputPopover>

      {(!isAddonProvider(selectedProvider) || providerConfig.models.find(candidate => candidate.id === model)?.supportsEffort) && <InputPopover
        trigger={(
          <>
            <Brain className="h-3.5 w-3.5" />
            <span className={secondaryLabel}>{
              selectedProvider === "claude"
                ? CLAUDE_REASONING_OPTIONS.find((effort) => effort.id === modelOptions.reasoningEffort)?.label ?? modelOptions.reasoningEffort
                : (isAddonProvider(selectedProvider) ? addonEfforts : codexReasoningOptions).find((effort) => effort.id === modelOptions.reasoningEffort)?.label ?? modelOptions.reasoningEffort
            }</span>
          </>
        )}
      >
        {(close) => (
          isAddonProvider(selectedProvider)
            ? addonEfforts.map(effort => <PopoverMenuItem key={effort.id}
                onClick={() => { onModelOptionChange({ type: "addonReasoningEffort", provider: selectedProvider, effort: effort.id }); close() }}
                selected={modelOptions.reasoningEffort === effort.id} icon={<Brain className="h-4 w-4" />} label={effort.label} />)
            : selectedProvider === "claude"
            ? CLAUDE_REASONING_OPTIONS.map((effort) => (
              <PopoverMenuItem
                key={effort.id}
                onClick={() => {
                  onModelOptionChange({ type: "claudeReasoningEffort", effort: effort.id })
                  close()
                }}
                selected={modelOptions.reasoningEffort === effort.id}
                icon={<Brain className="h-4 w-4 text-muted-foreground" />}
                label={effort.label}
                disabled={effort.id === "max" && !supportsClaudeMaxReasoningEffort(model)}
              />
            ))
            : codexReasoningOptions
              .map((effort) => (
              <PopoverMenuItem
                key={effort.id}
                onClick={() => {
                  onModelOptionChange({ type: "codexReasoningEffort", effort: effort.id })
                  close()
                }}
                selected={modelOptions.reasoningEffort === effort.id}
                icon={<Brain className="h-4 w-4 text-muted-foreground" />}
                label={effort.label}
              />
            ))
        )}
      </InputPopover>}

      {selectedProvider === "claude" && contextWindowOptions.length > 1 ? (
        <InputPopover
          trigger={(
            <>
              <ContextWindowIcon className="h-3.5 w-3.5" />
              <span className={secondaryLabel}>{contextWindowOptions.find((option) => option.id === selectedContextWindow)?.label ?? selectedContextWindow}</span>
            </>
          )}
        >
          {(close) => contextWindowOptions.map((option) => (
            <PopoverMenuItem
              key={option.id}
                onClick={() => {
                  onModelOptionChange({ type: "contextWindow", contextWindow: option.id })
                  close()
                }}
                selected={selectedContextWindow === option.id}
                icon={option.id === "1m"
                  ? <SquareMenu className="h-4 w-4 text-muted-foreground" />
                  : <SquareMinus className="h-4 w-4 text-muted-foreground" />}
                label={option.label}
                description={option.id === "1m" ? "Expanded context window" : "Standard context window"}
              />
          ))}
        </InputPopover>
      ) : null}

      {selectedProvider === "codex" || claudeFast ? (
        <InputPopover
          disabled={!fastModeSupported}
          trigger={(
            <>
              {fastModeSupported && fastMode
                ? <Zap fill="currentColor" className="h-3.5 w-3.5" />
                : <Gauge className="h-3.5 w-3.5 -scale-x-100" />}
              <span className={secondaryLabel}>{fastModeSupported && fastMode ? "Fast" : "Standard"}</span>
            </>
          )}
          triggerClassName={fastModeSupported && fastMode ? "text-emerald-500 dark:text-emerald-400" : undefined}
        >
          {(close) => (
            <>
              <PopoverMenuItem
                onClick={() => {
                  onModelOptionChange({ type: "fastMode", fastMode: false })
                  close()
                }}
                selected={!fastMode}
                icon={<Gauge className="h-4 w-4 text-muted-foreground -scale-x-100" />}
                label="Standard"
              />
              <PopoverMenuItem
                onClick={() => {
                  onModelOptionChange({ type: "fastMode", fastMode: true })
                  close()
                }}
                selected={Boolean(fastMode)}
                icon={<Zap fill="currentColor" className="h-4 w-4 text-muted-foreground" />}
                description={claudeFast ? "May incur additional usage charges" : undefined}
                label="Fast"
              />
            </>
          )}
        </InputPopover>
      ) : null}

      {onPermissionModeChange ? (
        <InputPopover
          trigger={(
            <>
              {permissionIcon(selectedPermission.id, "h-3.5 w-3.5")}
              <span className={secondaryLabel}>{selectedPermission.label}</span>
            </>
          )}
          triggerClassName={
            selectedPermission.id === "full" || selectedPermission.id === "bypassPermissions"
              ? "text-amber-500 dark:text-amber-400"
              : selectedPermission.id === "auto"
                ? "text-emerald-500 dark:text-emerald-400"
                : undefined
          }
        >
          {(close) => permissionOptions.map((option) => (
            <PopoverMenuItem
              key={option.id}
              onClick={() => {
                if (isAddonProvider(selectedProvider)) {
                  onPermissionModeChange({ provider: selectedProvider, permissionMode: option.id as DeepSeekPermissionMode })
                } else if (selectedProvider === "claude") {
                  onPermissionModeChange({ provider: "claude", permissionMode: option.id as ClaudePermissionMode })
                } else {
                  onPermissionModeChange({ provider: "codex", permissionMode: option.id as CodexPermissionMode })
                }
                close()
              }}
              selected={selectedPermission.id === option.id}
              icon={permissionIcon(option.id)}
              label={option.label}
              description={option.description}
            />
          ))}
        </InputPopover>
      ) : null}

    </div>
  )
}
