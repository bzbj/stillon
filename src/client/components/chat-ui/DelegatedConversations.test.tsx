import { expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"
import type { TaskCard } from "../../../shared/task-followup"
import { WorkspaceReply } from "./DelegatedConversations"

const task: TaskCard = {
  chat: "worker", taskId: "task", label: "Workspace B", url: "/chat/worker",
  mode: "interpret", state: "completed", delivery: "started", canCancel: false,
  prompt: "Store the research and add an index", text: "Saved without indexing", questions: [],
}

test("the source transcript shows completion with the worker's task and reply collapsed", () => {
  const html = renderToStaticMarkup(<WorkspaceReply chat="source" item={{card:task}} />)
  const [visible, details] = html.split("<details")
  expect(visible).toContain("Workspace B")
  expect(visible).toContain("Task completed")
  expect(visible).not.toContain(task.text)
  expect(details?.split(">")[0]).not.toContain("open")
  const body = details?.split("</details>")[0]
  expect(body).toContain("<summary")
  expect(body).toContain(task.prompt!)
  expect(body).toContain(task.text)
})

test("a failed review leaves the completed worker reply accessible with a visible warning", () => {
  const card = {...task, delivery:"check"}
  const html = renderToStaticMarkup(<WorkspaceReply chat="source" item={{card}} />)
  expect(html).toContain(task.text)
  expect(html.split("</details>")[1]).toContain("Automatic review unavailable")
})
