#!/usr/bin/env node
import { Database } from "bun:sqlite"
import { mkdirSync } from "node:fs"
import path from "node:path"
import { createInterface } from "node:readline"
if (process.argv.includes("--version")) { console.log("0.74.1"); process.exit(0) }
const agy = process.argv[2] === "acp"
if (!agy && !process.argv.includes("--acp")) process.exit(2)
const send = frame => console.log(JSON.stringify({ jsonrpc: "2.0", ...frame }))
const profile = process.env.AGY_FIXTURE_HOME
const sessionId = profile ? "71fa4cdc-8dfd-44db-a50e-df9859dfa961" : "gemini-test-session"
let db
if (agy && profile) {
  const dir = path.join(profile, "antigravity-acp", "conversations")
  mkdirSync(dir, { recursive: true })
  db = new Database(path.join(dir, sessionId + ".db"))
  db.exec("CREATE TABLE IF NOT EXISTS steps(idx INTEGER PRIMARY KEY, step_type INTEGER, status INTEGER, step_format INTEGER, step_payload BLOB)")
}
const update = update => send({ method: "session/update", params: { sessionId, update } })
const chunk = text => update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } })
let prompt, loaded = false, model = "default"
const models = { availableModels: [{ modelId: "pro", name: "Gemini Pro" }, { modelId: "flash", name: "Gemini Flash" }], currentModelId: "flash" }
const scenario = process.env.GEMINI_TEST_SCENARIO
if (agy) models.availableModels.splice(0, 1, { modelId: "pro-low", name: "Pro (Low)" }, { modelId: "pro-high", name: "Pro (High)" })
if (scenario === "missing") models.availableModels = []
const config = () => ({ configOptions: [{ type: "select", category: "model", id: "engine", name: "Model", currentValue: model,
  options: models.availableModels.map(m => ({ name: m.name, value: m.modelId })) }] })
function finish(text) {
  chunk(text)
  send({ id: prompt, result: { stopReason: "end_turn" } })
}
createInterface({ input: process.stdin }).on("line", line => {
  const { id, method, params, result } = JSON.parse(line)
  if (method === "initialize") send({ id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true, promptCapabilities: { image: scenario !== "text", audio: true, embeddedContext: true } }, authMethods: [] } })
  if (method === "session/new") send({ id, result: { sessionId, ...(scenario === "config" ? config() : { models }) } })
  if (method === "session/load") {
    if (params.sessionId !== sessionId) return send({ id, error: { code: -32602, message: "missing" } })
    loaded = true
    chunk("old history")
    send({ id, result: { models } })
  }
  if (method === "session/set_config_option" && params.configId === "engine") {
    model = params.value
    send({ id, result: config() })
  }
  if (method === "session/set_model") {
    if (scenario === "config" || params.sessionId !== sessionId || !models.availableModels.some(m => m.modelId === params.modelId))
      return send({ id, error: { code: -32602, message: "model unavailable" } })
    model = params.modelId
    send({ id, result: {} })
  }
  if (method === "session/prompt") {
    prompt = id
    const input = params.prompt[0].text
    if (db && input.startsWith("native-")) {
      const insert = db.query("INSERT INTO steps(step_type,status,step_format,step_payload) VALUES (?,3,0,?)")
      insert.run(14, Buffer.from(input))
      if (input.startsWith("native-network")) {
        insert.run(17, Buffer.from("unexpected EOF secret-details"))
        return finish("partial reply")
      }
      insert.run(15, Buffer.from([162,1,6,10,4,100,111,110,101]))
      chunk("done")
      update({ sessionUpdate: "usage_update", used: 8, size: 100 })
      return
    }
    if (model !== "default") return finish([loaded ? "resumed" : "new", model, ...params.prompt.map(p =>
      p.type === "text" ? "text" : p.type === "resource" ? p.resource.mimeType + "=" + Buffer.from(p.resource.blob, "base64").length : p.mimeType + "=" + Buffer.from(p.data, "base64").length)].join(" "))
    if (input === "hold") return
    if (input === "tools") {
      update({ sessionUpdate: "tool_call", toolCallId: "read", title: "Read file", status: "pending" })
      update({ sessionUpdate: "tool_call_update", toolCallId: "read", status: "completed" })
    }
    if (input === "revoke") setTimeout(() => send({ method: "$/cancel_request", params: { requestId: 88 } }), 60)
    if (["permission", "revoke", "long-permission", "large-permission"].includes(input)) return send({ method: "session/request_permission", id: 88, params: {
      sessionId, toolCall: { toolCallId: "command", title: "Run test",
        rawInput: { command: "x".repeat(input === "large-permission" ? 140000 : input === "long-permission" ? 9000 : 0) + "END_COMMAND" },
        content: [{ type: "diff", path: "file.txt", oldText: "before edit", newText: "after edit" }],
      }, options: [
        { kind: "allow_always", name: "Always", optionId: "always", _meta: { "agy.security.warning": { message: "Review this action" } } },
        { kind: "allow_once", name: "Once", optionId: "once" },
        { kind: "reject_once", name: "Deny", optionId: "deny" }] } })
    chunk(loaded ? "resumed " : "new ")
    finish("response")
  }
  if (id === 88) finish(result?.outcome?.optionId ?? "cancelled")
  if (method === "session/cancel") send({ id: prompt, result: { stopReason: "cancelled" } })
})
