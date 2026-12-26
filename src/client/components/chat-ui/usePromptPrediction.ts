import { useEffect, useState } from "react"

export interface PromptPredictionSource {
  resultId: string
  read: (signal: AbortSignal) => Promise<string | null>
}

// Each composer is keyed to its chat. Only request a prediction for a
// visible, empty composer. A reply is never itself an editable draft.
export function usePromptPrediction(source: PromptPredictionSource | undefined, blocked: boolean, hasDraft: boolean) {
  const [dismissed, setDismissed] = useState<string>()
  const [reply, setReply] = useState<{ source: PromptPredictionSource; text: string }>()
  const active = !blocked && !hasDraft && source?.resultId !== dismissed ? source : undefined

  useEffect(() => {
    if (source && hasDraft) setDismissed(source.resultId)
  }, [source, hasDraft])

  useEffect(() => {
    if (!active) {
      setReply(undefined)
      return
    }
    const controller = new AbortController()
    const { signal } = controller
    let timer: ReturnType<typeof setTimeout>
    const schedule = () => {
      if (document.hidden) return
      document.removeEventListener("visibilitychange", schedule)
      timer = setTimeout(() => {
        if (document.hidden) {
          document.addEventListener("visibilitychange", schedule)
          return
        }
        void active.read(signal).then(text => {
          if (!signal.aborted && typeof text === "string" && text) setReply({ source: active, text })
        }).catch(() => { /* Predictions are optional. Keep the regular placeholder. */ })
      }, 250)
    }
    document.addEventListener("visibilitychange", schedule)
    schedule()
    return () => {
      clearTimeout(timer)
      document.removeEventListener("visibilitychange", schedule)
      controller.abort()
    }
  }, [active])

  return {
    prediction: active && reply?.source === active ? reply.text : null,
    dismissPrediction: () => { if (source) setDismissed(source.resultId) },
  }
}
