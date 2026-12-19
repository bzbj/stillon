import { useState } from "react"
import { WORKSPACE_DESCRIPTION_LIMIT } from "../../shared/workspace-description"
import type { SidebarProjectGroup } from "../../shared/types"
import { Button } from "../components/ui/button"
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "../components/ui/dialog"
import { Textarea } from "../components/ui/textarea"
import type { StillOnSocket } from "./socket"

export function WorkspaceIntroduction({ project, socket, close }: {
  project: SidebarProjectGroup
  socket: StillOnSocket
  close: () => void
}) {
  const [expected] = useState(project.description ?? "")
  const [text, setText] = useState(expected)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const length = Array.from(text).length
  const projectId = project.groupKey

  async function update(preview: boolean) {
    setBusy(true)
    setError("")
    try {
      if (preview) {
        setText(await socket.command<string>({ type: "project.readIntroductionDraft", projectId }))
      } else {
        await socket.command({ type: "project.publishIntroduction", projectId, description: text, expected })
        close()
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to update introduction.")
    } finally {
      setBusy(false)
    }
  }

  return <Dialog open onOpenChange={open => { if (!open && !busy) close() }}>
    <DialogContent>
      <DialogHeader>
        <DialogTitle>Workspace introduction</DialogTitle>
        <DialogDescription>People and agents who can discover {project.title} can read this text, including shared members. Clear it to unpublish.</DialogDescription>
      </DialogHeader>
      <DialogBody className="space-y-3">
        <Textarea autoFocus rows={5} disabled={busy} value={text} aria-label="Introduction"
          placeholder="What work belongs here? What materials are available?"
          onChange={event => setText(event.target.value)} />
        <div className="flex items-center justify-between text-xs text-muted-foreground">
          <button className="hover:underline disabled:opacity-50" disabled={busy || text !== expected} onClick={() => update(true)}>Load draft from WORKSPACE.md</button>
          <span aria-live="polite">{length} / {WORKSPACE_DESCRIPTION_LIMIT}</span>
        </div>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button variant="outline" disabled={busy} onClick={close}>Cancel</Button>
          <Button disabled={busy || length > WORKSPACE_DESCRIPTION_LIMIT || text.trim() === expected} onClick={() => update(false)}>
            {text.trim() ? "Publish" : "Unpublish"}
          </Button>
        </div>
      </DialogBody>
    </DialogContent>
  </Dialog>
}
