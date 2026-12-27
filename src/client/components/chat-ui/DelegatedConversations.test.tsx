import { expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"
import { processTranscriptMessages } from "../../lib/parseTranscript"
import type { TaskCard } from "../../../shared/task-followup"
import { DelegationOrigin, taskTitle, useWorkspaceReplies, WorkspaceReply } from "./DelegatedConversations"

const task: TaskCard = {
  chat: "worker", taskId: "task", label: "Workspace B", url: "/chat/worker",
  mode: "interpret", state: "completed", delivery: "started", canCancel: false,
  prompt: "Store the research and add an index", text: "Saved without indexing", questions: [],
}

test("the task summary identifies the work and the reply and keeps the original in details", () => {
  const html = renderToStaticMarkup(<WorkspaceReply chat="source" item={{card:task}} />)
  const [summary, body] = html.split("</summary>")
  expect(summary).toContain(task.prompt!)
  expect(summary).toContain(task.text)
  expect(summary).not.toContain("<details open")
  expect(body).toContain(task.prompt!)
  expect(body).toContain(task.text)
  expect(body).toContain("Workspace B")
  expect(summary).toContain("Replied")
  expect(summary).toContain("Workspace B")
  expect(summary).toContain("Details")
  expect(body).toContain("Hide from chat")
  expect(body).not.toContain("Stop task")
})

test("no user messages are fabricated for task drafts, including one-off submissions", () => {
  function Transcript() {
    const { items, deliveries } = useWorkspaceReplies({
      cards: [task, { ...task, taskId:"other", mode:"notify" }], links: [], proposal: null,
    }, [{ kind: "user_prompt", content: "@typed", id: "a", timestamp: "2026-01-01" }])
    expect(items.filter(i => i.kind === "user_prompt").map(i => i.content)).toEqual(["@typed"])
    expect(deliveries.size).toBe(2)
    expect(deliveries.get("workspace:other")?.number).toBe(1)
    expect(deliveries.get("workspace:task")?.number).toBe(2)
    return null
  }
  renderToStaticMarkup(<Transcript />)
})

test("task headings collapse whitespace, keep distinct endings, and tolerate missing prompts", () => {
  expect(taskTitle({ ...task, prompt: "  Check\n   tax  " })).toBe("Check tax")
  expect(taskTitle({ ...task, prompt: undefined })).toBe(task.label)
  for (const suffix of ["120", "130"]) {
    const heading = taskTitle({ ...task, prompt: "请核对📚".repeat(90) + suffix })
    expect(heading.endsWith(suffix)).toBe(true)
    expect(heading).not.toContain("�")
  }
})

test("the answer and stop controls stay on the correct task, separate from auto-review", () => {
  const card: TaskCard = { ...task, state: "running", text: "", delivery: "waiting", canCancel: true, label: "Mac · Finance",
    questions: [{ messageId: "q", questions: [{ title: "Which price?", options: ["Net", "Gross"] }] }] }
  const html = renderToStaticMarkup(<WorkspaceReply chat="source" item={{card}} />)
  const [details, actions] = html.split("</details>")
  expect(details).toContain("Cancel auto-review")
  expect(details).toContain("Needs your answer")
  expect(actions).toContain("Which price?")
  expect(actions).toContain("Send answer to Finance")
  expect(details).toContain("Stop task")
  expect(actions).not.toContain("Hide from chat")
  expect(actions).not.toContain('aria-pressed="true"')
})

test("offline, failed and manual tasks never imply success", () => {
  for (const [delivery, label] of [["offline", "Waiting to reconnect"], ["manual", "Check original task"], ["received", "Task failed"]] as const) {
    const card = { ...task, delivery, state: "failed" as const, text: "" }
    const html = renderToStaticMarkup(<WorkspaceReply chat="source" item={{card}} />)
    expect(html).toContain(label)
    expect(html).not.toContain("Replied")
  }
})

test("a failed review leaves the completed worker reply accessible with a visible warning", () => {
  const card = {...task, delivery:"check"}
  const html = renderToStaticMarkup(<WorkspaceReply chat="source" item={{card}} />)
  expect(html).toContain(task.text)
  expect(html.split("</summary>")[0]).toContain("Replied")
  expect(html.split("</details>")[1]).toContain("Automatic review unavailable")
})

test("takeover leaves the source link and no active task controls", () => {
  const card: TaskCard = { ...task, delivery:"received", state:"cancelled", text:"", takenOver:true }
  const html = renderToStaticMarkup(<WorkspaceReply chat="source" item={{card}} />)
  expect(html).toContain('href="/chat/worker"')
  expect(html).toContain("User took over the conversation. Delegation ended.")
  expect(html).not.toContain("Task completed")
  expect(html).not.toContain("Cancel auto-review")
  expect(html).not.toContain("Stop task")
})

test("only the marked prompt shows an anonymous agent label, even after reloading", () => {
  const [first, reply] = processTranscriptMessages([
    { _id: "first", createdAt: 1, kind: "user_prompt", content: "Summarize", sharedAgentTask: true },
    { _id: "reply", createdAt: 2, kind: "user_prompt", content: "Summarize" },
  ])
  if (first?.kind !== "user_prompt" || reply?.kind !== "user_prompt") throw Error("Missing prompts")
  expect(first.content).toBe(reply.content)
  const origin = { message: first.id, label: "Workspace A", url: "/chat/source" }
  const label = renderToStaticMarkup(<DelegationOrigin sharedAgentTask={first.sharedAgentTask} />)
  expect(label).toContain("Task from another agent")
  expect(renderToStaticMarkup(<DelegationOrigin sharedAgentTask={first.sharedAgentTask} origin={origin} />)).toBe(label)
  expect(renderToStaticMarkup(<DelegationOrigin sharedAgentTask={reply.sharedAgentTask} />)).toBe("")
})

test("a source link is only rendered for local chat paths", () => {
  const origin = {message:"m", label:"Research",url:"/chat/source"}
  const html = renderToStaticMarkup(<DelegationOrigin origin={origin}/>)
  expect(html).toContain("Delegated by")
  expect(html).toContain("Research")
  expect(html).toContain('href="/chat/source"')
  expect(renderToStaticMarkup(<DelegationOrigin origin={{...origin,url:"https://example.org/chat/source"}}/>)).not.toContain("href")
})

test("unknown workspace actions have a plain, visible summary without task controls", () => {
  const activity = { id: "event", at: 1, label: "Finance", summary: "Compared quotes <b>5%</b>" }
  function Transcript() {
    const { items, deliveries } = useWorkspaceReplies({ activity: [activity], cards: [], links: [], proposal: null }, [])
    expect(items).toHaveLength(1)
    return <WorkspaceReply chat="source" item={deliveries.get("activity:event")!} />
  }
  const html = renderToStaticMarkup(<Transcript />)
  expect(html).toContain("Finance")
  expect(html).toContain("Compared quotes &lt;b&gt;5%&lt;/b&gt;")
  expect(html).not.toContain("<button")
  const withFiles = renderToStaticMarkup(<WorkspaceReply chat="source" item={{card:{...task,files:["Quote.xlsx"]}}} />)
  expect(withFiles).toContain("Quote.xlsx")
})

test("file delivery receipts stay separate from a worker reply and an unverified send",()=>{
  const view=(change:Partial<TaskCard>)=>renderToStaticMarkup(<WorkspaceReply chat="source" item={{card:{...task,...change}}}/>)
  const sent=view({files:["Notes.zip"]})
  expect(sent).toContain("Sent to")
  expect(sent).not.toContain("Verified")
  const sha256="b".repeat(64)
  const verified=view({files:["Notes.zip"],verified:[{name:"Notes.zip",size:128,sha256}]})
  expect(verified).toContain("Verified by")
  expect(verified).not.toContain("Saved here")
  const file={name:"Draft.v1.txt",bytes:64,sha256,path:"./.stillon/uploads/local.txt",url:"/api/projects/p/uploads/local.txt/content?download=1"}
  const partial=view({resultFiles:[file],resultError:"verification · HASH_MISMATCH"})
  expect(partial.split("</summary>")[0]).toContain("File delivery incomplete")
  expect(partial).toContain("Retry files")
  expect(partial).toContain(file.url)
  const all=view({resultFiles:[file]})
  expect(all).toContain("Saved here")
  expect(all).not.toContain("Retry files")
})
