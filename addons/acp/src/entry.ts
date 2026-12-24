import { agyFailure, AgyWatchdog, watchAgy } from "./agy-outcome"
import { agyTarget } from "../../../src/shared/agy-models"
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
declare const ACP_PROVIDER: "gemini" | "agy"
const agy = ACP_PROVIDER === "agy"
const name = agy ? "Antigravity" : "Gemini"
const executable = () => findCliExecutable(agy ? process.env.AGY_EXECUTABLE || "agy" : process.env.GEMINI_EXECUTABLE || "gemini", process.env)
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
  // Preserve agy.security.warning even when attached to a withheld allow_always option.
  const warnings = params.options.map(option => option._meta?.["agy.security.warning"]).filter(Boolean)
  const details = JSON.stringify(agy ? { warnings, toolCall: params.toolCall } : params.toolCall, null, 2)
  const reviewable = Buffer.byteLength(details) <= 128 * 1024
  const approved = await new Promise<boolean>(resolve => {
    questions.set(questionId, resolve)
    signal.addEventListener("abort", () => { send({ revokeQuestion: questionId }); resolve(false) }, { once: true })
    const tool = normalizeToolCall({
      toolName: "AskUserQuestion", toolId: crypto.randomUUID(),
      input: { questions: [{
        id: "decision", header: `${name} permission`,
        question: reviewable ? `Allow once?\n${details}`
          : `${name} permission blocked. The full preview exceeds 128 KiB. Deny and retry with a smaller request.`,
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
  const launch = cliCommand(file, agy ? ["acp"] : ["--acp", "--approval-mode", "default"], process.env)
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
  let watchdog: AgyWatchdog | undefined
  let lastReply = ""
  const tools = new Map<string, string>()
  const client = acp.client()
    .onRequest("session/request_permission", ({ params, signal }) =>
      active && !stopping && params.sessionId === sessionId
        ? permission(params, signal).finally(() => { if (active && !stopping) watchdog?.activity() })
        : { outcome: { outcome: "cancelled" as const } })
    .onNotification("session/update", ({ params }) => {
      // session/load replays prior turns. StillOn already owns that history.
      if (!active || stopping || params.sessionId !== sessionId) return
      const u = params.update
      if (u.sessionUpdate === "tool_call" || u.sessionUpdate === "tool_call_update") {
        lastReply = ""
        watchdog?.tool(u.toolCallId, u.status)
      } else if (u.sessionUpdate === "usage_update") {
        if (lastReply.trim()) watchdog?.activity(true)
      } else if (u.sessionUpdate !== "session_info_update" && u.sessionUpdate !== "available_commands_update" &&
        u.sessionUpdate !== "config_option_update" && u.sessionUpdate !== "current_mode_update") watchdog?.activity()
      if (u.sessionUpdate === "agent_message_chunk" && u.content.type === "text") {
        if (agy) lastReply += u.content.text
        text += u.content.text
        pending += u.content.text
        timer ??= setTimeout(flush, 250)
      } else if (u.sessionUpdate === "tool_call" || u.sessionUpdate === "tool_call_update") {
        flush()
        messageId = "acp:" + crypto.randomUUID()
        if (!tools.has(u.toolCallId)) {
          const toolId = crypto.randomUUID()
          tools.set(u.toolCallId, toolId)
          transcript({ kind: "tool_call", tool: normalizeToolCall({ toolName: name, toolId, input: { title: u.title || u.kind } }) })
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
    watchdog?.clear()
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
    let failure = `${name} ACP startup failed. Check the CLI version and sign in with ${ACP_PROVIDER}.`
    try {
      // Orca withholds logout because it would affect every chat on this host.
      if (agy && /^\s*\/logout(?:\s|$)/i.test(args.content)) {
        failure = "Sign out with agy in a terminal. This affects other Antigravity chats."
        throw new Error()
      }
      const init = await agent.request("initialize", { protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: {} }, timeout)
      if (init.protocolVersion !== acp.PROTOCOL_VERSION || stopping) throw new Error()
      failure = `${name} CLI could not start a session. Run ${ACP_PROVIDER} in a terminal to verify sign-in and workspace trust.`
      const caps = init.agentCapabilities?.promptCapabilities
      // Gemini CLI 0.74 reconstructs prompts containing resources from text and
      // embedded blobs, dropping standalone inline blocks in a mixed prompt.
      const embedded = !agy && args.media?.some(block => block.type === "resource")
      for (const block of args.media ?? []) {
        if (!(embedded || block.type === "resource" ? caps?.embeddedContext : caps?.[block.type])) {
          failure = `${name} CLI does not support ${block.type} prompts. Update the CLI or remove the attachment.`
          throw new Error()
        }
      }
      let response: unknown
      const session = { cwd: args.cwd, mcpServers: [] }
      if (args.sessionToken) {
        failure = `Cannot resume this ${name} session. Check CLI sign-in and session history, then retry.`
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
      if (agy && !listing.models.length) {
        failure = "Antigravity returned no models. Check CLI sign-in and refresh models."
        throw new Error()
      }
      const target = agy ? agyTarget(listing.models, args.model, args.effort) : args.model
      if (target !== "default") {
        failure = `${name} model unavailable. Refresh models and select an available model.`
        if (!target || !listing.models.some(m => m.id === target)) throw new Error()
        if (listing.configId) {
          const result = await agent.request("session/set_config_option", { sessionId, configId: listing.configId, value: target }, timeout)
          if (!result.configOptions.some(o => o.id === listing.configId && o.currentValue === target)) throw new Error()
        } else {
          await agent.request("session/set_model", { sessionId, modelId: target }, timeout)
        }
      }
      if (stopping) return
      if (!args.sessionToken) send({ event: { type: "session_token", sessionToken: sessionId } })
      active = true
      failure = `${name} could not finish the prompt. Check CLI authentication, quota and connectivity.`
      const prompt: acp.ContentBlock[] = args.content ? [{ type: "text", text: args.content }] : []
      for (const { type, name, mimeType, data } of args.media ?? []) {
        if (embedded || type === "resource") {
          const uri = "stillon-upload://attachment/" + encodeURIComponent(name ?? String(prompt.length))
          prompt.push({ type: "resource", resource: { uri, mimeType, blob: data } })
        } else if (type === "image") prompt.push({ type: "image", mimeType, data })
        else prompt.push({ type: "audio", mimeType, data })
      }
      const inspect = agy ? watchAgy(sessionId) : undefined
      if (agy) {
        watchdog = new AgyWatchdog(() => inspect?.(lastReply), () => questions.size > 0)
        watchdog.activity()
      }
      const responseReason = agent.request("session/prompt", { sessionId, prompt }).then(result =>
        result.stopReason === "end_turn" ? agyFailure(inspect?.("")) : `${name} stopped: ${result.stopReason}`)
      const error = await (watchdog ? Promise.race([responseReason, watchdog.result]) : responseReason)
      active = false
      flush()
      if (!stopping) transcript({ kind: "result", durationMs: Date.now() - started, subtype: error ? "error" : "success",
        isError: Boolean(error), result: error ?? text })
    } catch {
      active = false
      if (discovery) throw new Error(failure)
      if (!stopping) { flush(); transcript({ kind: "result", durationMs: Date.now() - started, subtype: "error", isError: true, result: failure }) }
    } finally { watchdog?.clear(); if (!discovery) send({ done: true }) }
  }
}

async function handle(method: string, params: any) {
  if (method === "hello" && params?.api === 1) return { api: 1, id: ACP_PROVIDER, version: "0.1.0" }
  if (method === "shutdown") { await stop?.(); return { stopped: true } }
  if (method === "answer") {
    const answers = params?.answer?.answers?.decision
    questions.get(params?.id)?.(!params.answer?.discarded && Array.isArray(answers) && answers.length === 1 && answers[0] === "Allow once")
    return { ok: true }
  }
  const file = executable()
  if (method === "status") {
    const base = { provider: ACP_PROVIDER, platform: process.platform, canOpenTerminal: false, canSelectExecutable: Boolean(params?.local) }
    if (!file) return { ...base, installed: false, state: "missing", message: `Install ${name} CLI and sign in from a terminal.` }
    const launch = cliCommand(file, ["--version"], process.env)
    const version = await promisify(execFile)(launch.command, launch.args, { windowsHide: true, timeout: 15000, maxBuffer: 65536 })
      .then(r => r.stdout.trim().match(/^\d+\.\d+\.\d+.*$/m)?.[0], () => undefined)
    return { ...base, installed: true, executable: params?.local ? file : undefined, version, state: version ? "ready" : "error",
      message: version ? "Sign-in is checked on the first prompt." : `Could not verify ${name} CLI.` }
  }
  if (!file) throw new Error(`${name} CLI was not found. Install it or select the executable in Settings.`)
  if (method === "models" && !stop) {
    return start(file, { cwd: params.cwd, content: "", model: "default", sessionToken: null,
      permissionMode: "request", onToolRequest: async () => ({ discarded: true }) }, true)()
  }
  if (method !== "start" || stop || params?.permissionMode !== "request" || typeof params.cwd !== "string" || typeof params.content !== "string")
    throw new Error(`Invalid ${name} request.`)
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
