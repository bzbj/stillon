import { useEffect, useState } from "react"
import { Check, Copy } from "lucide-react"
import { copyTextToClipboard } from "../lib/clipboard"
import { workspaceAgentInstructions, workspaceAgentSetup } from "../lib/workspaceAgentInstructions"
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogBody } from "./ui/dialog"
import { Button } from "./ui/button"

type Props = { workspaceId: string; title: string; onOpenChange: (open: boolean) => void }

export function WorkspaceAgentDialog({ workspaceId, title, onOpenChange }: Props) {
  const [status, setStatus] = useState<"idle" | "copied" | "manual">("idle")
  const [link, setLink] = useState<{ origin: string; hostId: string } | null>()
  useEffect(() => {
    let active = true
    async function read(path: string) {
      const response = await fetch(path, { cache: "no-store", signal: AbortSignal.timeout(8000) })
      if (!response.ok) throw Error()
      return response.json()
    }
    async function load() {
      const auth = await read("/auth/status")
      const info = auth.mode === "connect" ? { origin: auth.portalUrl, hostId: auth.host?.id }
        : await read("/api/connect-local/status")
      if (active) setLink(info.hostId ? { origin: info.origin, hostId: info.hostId } : null)
    }
    void load().catch(() => { if (active) setLink(null) })
    return () => { active = false }
  }, [])
  const instructions = link ? workspaceAgentInstructions(workspaceId, link.hostId, link.origin ?? undefined) : ""

  async function copy() {
    setStatus(await copyTextToClipboard(instructions) ? "copied" : "manual")
  }

  return <Dialog open onOpenChange={onOpenChange}>
    <DialogContent className="w-[calc(100%-24px)]">
      <DialogHeader>
        <DialogTitle>Connect Your Agent</DialogTitle>
        <DialogDescription className="break-words">Connect your agent to <strong>{title}</strong> via MCP.</DialogDescription>
      </DialogHeader>
      <DialogBody className="space-y-4 text-sm">
        {instructions ? <>
          <a className="block underline" target="_blank" rel="noopener noreferrer" href={workspaceAgentSetup(workspaceId, link!.hostId, link!.origin ?? undefined)}>Manage access or set up manually</a>
          <p>Paste the instructions into your agent. Choose OAuth and approve the workspace in StillOn Connect.</p>
          <Button className="w-full" onClick={copy}>
            {status === "copied" ? <><Check className="size-4" />Copied</> : <><Copy className="size-4" />Copy instructions</>}
          </Button>
          {status === "copied" && <p role="status">Check that the agent finds <strong className="break-words">{title}</strong> before giving it a task.</p>}
          {status === "manual" && <label className="block">Copy the message below manually.
            <textarea readOnly autoFocus onFocus={e => e.target.select()} className="mt-2 h-36 w-full rounded-md border bg-muted p-2 text-sm" value={instructions} />
          </label>}
          <p className="text-xs text-muted-foreground">Only the computer owner can grant access. Never paste a key into chat.</p>
        </> : <p role="alert">{link === undefined ? "Checking the computer address…" : "Link this computer in Remote Access to set up MCP."}</p>}
      </DialogBody>
    </DialogContent>
  </Dialog>
}
