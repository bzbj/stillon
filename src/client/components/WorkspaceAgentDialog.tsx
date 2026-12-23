import { useState } from "react"
import { Check, Copy } from "lucide-react"
import { copyTextToClipboard } from "../lib/clipboard"
import { workspaceAgentInstructions } from "../lib/workspaceAgentInstructions"
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogBody } from "./ui/dialog"
import { Button } from "./ui/button"

type Props = { workspaceId: string; title: string; onOpenChange: (open: boolean) => void }

export function WorkspaceAgentDialog({ workspaceId, title, onOpenChange }: Props) {
  const [status, setStatus] = useState<"idle" | "copied" | "manual">("idle")
  const instructions = workspaceAgentInstructions(workspaceId)

  async function copy() {
    setStatus(await copyTextToClipboard(instructions) ? "copied" : "manual")
  }

  return <Dialog open onOpenChange={onOpenChange}>
    <DialogContent className="w-[calc(100%-24px)]">
      <DialogHeader>
        <DialogTitle>Connect Your Agent</DialogTitle>
        <DialogDescription className="break-words">Use your own agent to send tasks to <strong>{title}</strong> and get results back.</DialogDescription>
      </DialogHeader>
      <DialogBody className="space-y-4 text-sm">
        {instructions ? <>
          <p>Copy the instructions and paste them into a chat with your agent, such as Codex or Claude.</p>
          <Button className="w-full" onClick={copy}>
            {status === "copied" ? <><Check className="size-4" />Copied</> : <><Copy className="size-4" />Copy instructions</>}
          </Button>
          {status === "copied" && <p role="status">Now send the message to your agent. Check that it replies with <strong className="break-words">{title}</strong> before giving it a task.</p>}
          {status === "manual" && <label className="block">Copy the message below manually.
            <textarea readOnly autoFocus onFocus={e => e.target.select()} className="mt-2 h-36 w-full rounded-md border bg-muted p-2 text-sm" value={instructions} />
          </label>}
          <p className="text-xs text-muted-foreground">Your agent will check whether it already has access. This message contains no passwords and grants no new access.</p>
        </> : <p role="alert">Couldn’t identify this workspace. Reopen it and try again.</p>}
      </DialogBody>
    </DialogContent>
  </Dialog>
}
