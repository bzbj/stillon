import { geminiListing } from "../../../src/shared/gemini-models"
import { execFile, spawn } from "node:child_process"
import { createInterface } from "node:readline"
import { Readable, Writable } from "node:stream"
import { promisify } from "node:util"
import * as acp from "@agentclientprotocol/sdk"
import { cliCommand } from "../../cli-command"
import { findCliExecutable } from "../../../src/server/cli-environment"
import { normalizeToolCall } from "../../../src/shared/tools"
import type { TranscriptEntry } from "../../../src/shared/types"
import type { AddonTurnArgs } from "../../../src/server/addon-process"

const send = (frame: unknown) => process.stdout.write(JSON.stringify(frame) + "\n")
type EntryInput<T> = T extends TranscriptEntry ? Omit<T, "_id" | "createdAt"> : never
const transcript = (entry: EntryInput<TranscriptEntry>) => send({ event: { type: "transcript", entry: {
  _id: crypto.randomUUID(), createdAt: Date.now(), ...entry,
} } })
const executable = () => findCliExecutable(process.env.GEMINI_EXECUTABLE || "gemini", process.env)
let stop: (() => Promise<void>) | undefined
let serial = 0
const questions = new Map<number, (answer: boolean) => void>()

async function permission(params: acp.RequestPermissionRequest, signal: AbortSignal): Promise<acp.RequestPermissionResponse> {
  const allow = params.options.find(o => o.kind === "allow_once")
  const reject = params.options.find(o => o.kind === "reject_once")
  const cancelled = { outcome: { outcome: "cancelled" as const } }
  if (!allow || signal.aborted) return cancelled
  const questionId = ++serial
  // Preserve the entire ACP tool call, including old/new diff text and raw arguments.
  // Keep oversized requests out of the transcript and enforce denial here even
  // if a client supplies an answer that was not offered.
  const details = JSON.stringify(params.toolCall, null, 2)
  const reviewable = Buffer.byteLength(details) <= 128 * 1024
  const approved = await new Promise<boolean>(resolve => {
    questions.set(questionId, resolve)
    signal.addEventListener("abort", () => { send({ revokeQuestion: questionId }); resolve(false) }, { once: true })
    const tool = normalizeToolCall({
      toolName: "AskUserQuestion", toolId: crypto.randomUUID(),
      input: { questions: [{
        id: "decision", header: "Gemini permission",
        question: reviewable ? `Allow once?\n${details}`
          : "Gemini permission blocked. The full preview exceeds 128 KiB. Deny and retry with a smaller request.",
        options: reviewable ? [{ label: "Deny" }, { label: "Allow once" }] : [{ label: "Deny" }],
        multiSelect: false,
      }] },
    })
    transcript({ kind: "tool_call", tool })
    send({ questionId, question: { tool } })
  })
  questions.delete(questionId)
  const selected = reviewable && approved ? allow : reject
  return !signal.aborted && selected ? { outcome: { outcome: "selected", optionId: selected.optionId } } : cancelled
}

function start(file: string, args: AddonTurnArgs, discovery = false) {
  const started = Date.now()
  let messageId = "acp:" + crypto.randomUUID()
  const launch = cliCommand(file, ["--acp", "--approval-mode", "default"], process.env)
  const child = spawn(launch.command, launch.args, { cwd: args.cwd, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] })
  child.stderr.resume()
  const exited = new Promise<void>(resolve => { child.once("close", () => resolve()); child.once("error", () => resolve()) })
  let active = false, sessionId = "", text = "", pending = "", stopping = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const flush = () => {
    clearTimeout(timer); timer = undefined
    if (pending) transcript({ kind: "assistant_text", messageId, finalAnswer: true, text: pending })
    pending = ""
  }
  const tools = new Map<string, string>()
  const client = acp.client()
    .onRequest("session/request_permission", ({ params, signal }) =>
      active && params.sessionId === sessionId ? permission(params, signal) : { outcome: { outcome: "cancelled" as const } })
    .onNotification("session/update", ({ params }) => {
      // session/load replays prior turns. StillOn already owns that history.
      if (!active || params.sessionId !== sessionId) return
      const u = params.update
      if (u.sessionUpdate === "agent_message_chunk" && u.content.type === "text") {
        text += u.content.text
        pending += u.content.text
        timer ??= setTimeout(flush, 250)
      } else if (u.sessionUpdate === "tool_call" || u.sessionUpdate === "tool_call_update") {
        flush()
        messageId = "acp:" + crypto.randomUUID()
        if (!tools.has(u.toolCallId)) {
          const toolId = crypto.randomUUID()
          tools.set(u.toolCallId, toolId)
          transcript({ kind: "tool_call", tool: normalizeToolCall({ toolName: "Gemini", toolId, input: { title: u.title || u.kind } }) })
        }
        if (u.status === "completed" || u.status === "failed") {
          transcript({ kind: "tool_result", toolId: tools.get(u.toolCallId)!, content: u.title || u.status, isError: u.status === "failed" })
        }
      }
    })
  const connection = client.connect(acp.ndJsonStream(Writable.toWeb(child.stdin), Readable.toWeb(child.stdout) as unknown as ReadableStream<Uint8Array>))
  const agent = connection.agent
  let closing: Promise<void> | undefined
  async function shutdown() {
    stopping = true
    clearTimeout(timer)
    for (const resolve of questions.values()) resolve(false)
    if (active) await agent.notify("session/cancel", { sessionId }).catch(() => {})
    active = false
    connection.close()
    child.stdin.end()
    // If the CLI ignores EOF, the host enforces its process-tree timeout.
    await exited
  }
  stop = () => closing ??= shutdown()
  return async () => {
    const timeout = { cancellationSignal: AbortSignal.timeout(45000), stopWaitingOnCancel: true }
    let failure = "Gemini ACP startup failed. Check the CLI version and sign in with gemini."
    try {
      const init = await agent.request("initialize", { protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: {} }, timeout)
      if (init.protocolVersion !== acp.PROTOCOL_VERSION || stopping) throw new Error()
      failure = "Gemini CLI could not start a session. Run gemini in a terminal to verify sign-in and workspace trust."
      const caps = init.agentCapabilities?.promptCapabilities
      // Gemini CLI 0.74 reconstructs prompts containing resources from text and
      // embedded blobs, dropping standalone inline blocks in a mixed prompt.
      const embedded = args.media?.some(block => block.type === "resource")
      for (const block of args.media ?? []) {
        if (!(embedded || block.type === "resource" ? caps?.embeddedContext : caps?.[block.type])) {
          failure = `Gemini CLI does not support ${block.type} prompts. Update the CLI or remove the attachment.`
          throw new Error()
        }
      }
      let response: unknown
      const session = { cwd: args.cwd, mcpServers: [] }
      if (args.sessionToken) {
        failure = "Cannot resume this Gemini session. Check CLI sign-in and session history, then retry."
        if (!init.agentCapabilities?.loadSession) throw new Error()
        sessionId = args.sessionToken
        response = await agent.request("session/load", { ...session, sessionId }, timeout)
      } else {
        const created = await agent.request<acp.NewSessionResponse>("session/new", session, timeout)
        response = created
        sessionId = created.sessionId
        if (!sessionId || stopping) throw new Error()
      }
      if (stopping) return
      const listing = geminiListing(response)
      if (discovery) return listing.models
      if (args.model !== "default") {
        failure = "Gemini model unavailable. Refresh models and select an available model."
        if (!listing.models.some(m => m.id === args.model)) throw new Error()
        if (listing.configId) {
          const result = await agent.request("session/set_config_option", { sessionId, configId: listing.configId, value: args.model }, timeout)
          if (!result.configOptions.some(o => o.id === listing.configId && o.currentValue === args.model)) throw new Error()
        } else {
          await agent.request("session/set_model", { sessionId, modelId: args.model }, timeout)
        }
      }
      if (stopping) return
      if (!args.sessionToken) send({ event: { type: "session_token", sessionToken: sessionId } })
      active = true
      failure = "Gemini could not finish the prompt. Check CLI authentication, quota and connectivity."
      const prompt: acp.ContentBlock[] = args.content ? [{ type: "text", text: args.content }] : []
      for (const { type, name, mimeType, data } of args.media ?? []) {
        if (embedded || type === "resource") {
          const uri = "stillon-upload://attachment/" + encodeURIComponent(name ?? String(prompt.length))
          prompt.push({ type: "resource", resource: { uri, mimeType, blob: data } })
        } else if (type === "image") prompt.push({ type: "image", mimeType, data })
        else prompt.push({ type: "audio", mimeType, data })
      }
      const result = await agent.request("session/prompt", { sessionId, prompt })
      active = false
      flush()
      if (!stopping) transcript({ kind: "result", durationMs: Date.now() - started, subtype: result.stopReason === "end_turn" ? "success" : "error",
        isError: result.stopReason !== "end_turn", result: result.stopReason === "end_turn" ? text : `Gemini stopped: ${result.stopReason}` })
    } catch {
      active = false
      if (discovery) throw new Error(failure)
      if (!stopping) { flush(); transcript({ kind: "result", durationMs: Date.now() - started, subtype: "error", isError: true, result: failure }) }
    } finally { if (!discovery) send({ done: true }) }
  }
}

async function handle(method: string, params: any) {
  if (method === "hello" && params?.api === 1) return { api: 1, id: "gemini", version: "0.1.0" }
  if (method === "shutdown") { await stop?.(); return { stopped: true } }
  if (method === "answer") {
    const answers = params?.answer?.answers?.decision
    questions.get(params?.id)?.(!params.answer?.discarded && Array.isArray(answers) && answers.length === 1 && answers[0] === "Allow once")
    return { ok: true }
  }
  const file = executable()
  if (method === "status") {
    const base = { provider: "gemini", platform: process.platform, canOpenTerminal: false, canSelectExecutable: Boolean(params?.local) }
    if (!file) return { ...base, installed: false, state: "missing", message: "Install Gemini CLI and sign in from a terminal." }
    const launch = cliCommand(file, ["--version"], process.env)
    const version = await promisify(execFile)(launch.command, launch.args, { windowsHide: true, timeout: 15000, maxBuffer: 65536 })
      .then(r => r.stdout.trim().match(/^\d+\.\d+\.\d+.*$/m)?.[0], () => undefined)
    return { ...base, installed: true, executable: params?.local ? file : undefined, version, state: version ? "ready" : "error",
      message: version ? "Sign-in is checked on the first prompt." : "Could not verify Gemini CLI." }
  }
  if (!file) throw new Error("Gemini CLI was not found. Install it or select the executable in Settings.")
  if (method === "models" && !stop) {
    return start(file, { cwd: params.cwd, content: "", model: "default", sessionToken: null,
      permissionMode: "request", onToolRequest: async () => ({ discarded: true }) }, true)()
  }
  if (method !== "start" || stop || params?.permissionMode !== "request" || typeof params.cwd !== "string" || typeof params.content !== "string")
    throw new Error("Invalid Gemini request.")
  const run = start(file, params)
  void run()
  return { started: true }
}
const lines = createInterface({ input: process.stdin, crlfDelay: Infinity })
lines.on("line", line => {
  const { id, method, params } = JSON.parse(line)
  void handle(method, params).then(result => send({ id, result }), error => send({ id, error: error.message }))
})
lines.on("close", () => { void stop?.().finally(() => process.exit(0)) })
