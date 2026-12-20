import { useState } from "react"
import { WORKSPACE_DESCRIPTION_LIMIT } from "../../shared/workspace-description"
import type { SidebarProjectGroup } from "../../shared/types"
import { Button } from "../components/ui/button"
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "../components/ui/dialog"
import { Textarea } from "../components/ui/textarea"
import type { StillOnSocket } from "./socket"

export function WorkspaceIntroduction({
  project,
  socket,
  close,
}: {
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

  const [name, setName] = useState(project.sidebarTitle ?? "")
  const [saved, setSaved] = useState(name)
  async function rename() {
    setBusy(true)
    setError("")
    try {
      await socket.command({ type: "project.rename", projectId, title: name.trim() })
      setSaved(name.trim())
      setName(name.trim())
      if (text === expected) close()
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to rename workspace.")
    } finally {
      setBusy(false)
    }
  }
  async function update() {
    setBusy(true)
    setError("")
    try {
      await socket.command({ type: "project.publishIntroduction", projectId, description: text, expected })
      close()
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to update introduction.")
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close()
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Edit workspace</DialogTitle>
          <DialogDescription className="break-all">{project.realTitle}</DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-3">
          <form
            className="flex items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault()
              if (!busy && name.trim() !== saved) void rename()
            }}
          >
            <input
              className="min-w-0 flex-1 rounded-lg border bg-transparent p-2"
              autoFocus
              aria-label="Workspace name"
              disabled={busy}
              value={name}
              placeholder={project.realTitle}
              onChange={(e) => setName(e.target.value)}
            />
            <Button type="submit" disabled={busy || name.trim() === saved}>
              Save name
            </Button>
          </form>
          <details className="space-y-3">
            <summary className="cursor-pointer text-sm">
              Purpose {expected ? "· Published" : "(optional)"}
            </summary>
            <p className="text-xs text-muted-foreground">
              Visible to people and agents with discovery access, including shared members. Clear to
              unpublish.
            </p>
            <Textarea
              rows={5}
              disabled={busy}
              value={text}
              aria-label="Purpose"
              placeholder="What work belongs here? What materials are available?"
              onChange={(event) => setText(event.target.value)}
            />
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>{name.trim() !== saved ? "Save the name first." : ""}</span>
              <span aria-live="polite">
                {length} / {WORKSPACE_DESCRIPTION_LIMIT}
              </span>
            </div>

            <div className="flex justify-end gap-2">
              <Button variant="outline" disabled={busy} onClick={close}>
                Cancel
              </Button>
              <Button
                disabled={
                  busy ||
                  name.trim() !== saved ||
                  length > WORKSPACE_DESCRIPTION_LIMIT ||
                  text.trim() === expected
                }
                onClick={() => update()}
              >
                {text.trim() ? "Publish" : "Unpublish"}
              </Button>
            </div>
          </details>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
        </DialogBody>
      </DialogContent>
    </Dialog>
  )
}
