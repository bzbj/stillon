import { expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"
import type { TaskCard } from "../../../shared/task-followup"
import { DelegationOrigin, WorkspaceReply } from "./DelegatedConversations"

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

test("takeover leaves the source link and no active task controls", () => {
  const card: TaskCard = { ...task, delivery:"received", state:"cancelled", text:"", takenOver:true }
  const html = renderToStaticMarkup(<WorkspaceReply chat="source" item={{card}} />)
  expect(html).toContain('href="/chat/worker"')
  expect(html).toContain("User took over the conversation. Delegation ended.")
  expect(html).not.toContain("Task completed")
  expect(html).not.toContain("Cancel review")
  expect(html).not.toContain(">Stop<")
})

test("a source link is only rendered for local chat paths", () => {
  const origin = {message:"m", label:"Research",url:"/chat/source"}
  const html = renderToStaticMarkup(<DelegationOrigin origin={origin}/>)
  expect(html).toContain("Delegated by")
  expect(html).toContain("Research")
  expect(html).toContain('href="/chat/source"')
  expect(renderToStaticMarkup(<DelegationOrigin origin={{...origin,url:"https://example.org/chat/source"}}/>)).not.toContain("href")
})
