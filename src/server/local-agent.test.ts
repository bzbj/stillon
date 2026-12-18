import { expect, test } from "bun:test"
import { mkdtemp, mkdir, rm, writeFile, symlink } from "node:fs/promises"
import { createHash, randomBytes } from "node:crypto"
import path from "node:path"
import { tmpdir } from "node:os"
import { startStillOnServer } from "./server"

test("agent files work on cold start with unreachable Connect and no enrollment", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "stillon-api-"))
  const dataDir = path.join(root, "data")
  const dir = path.join(root, "docs")
  await mkdir(dir)
  await writeFile(path.join(dir, "report.pdf"), "same bytes")
  const app = await startStillOnServer({
    dataDir,
    discoveryHome: root,
    port: 0,
    codexModelDiscovery: {
      discover: async () => {
        throw new Error("offline")
      },
    },
    connect: { origin: "http://127.0.0.1:1" },
  })
  try {
    const project = await app.store.openProject(dir, "docs")
    await writeFile(path.join(dir, "WORKSPACE.md"), "Private draft")
    const origin = "http://127.0.0.1:" + app.port
    const base = origin + "/api/agent/v1/"
    const token = randomBytes(32).toString("base64url")
    const headers = { Authorization: "Bearer " + token }
    const call = (route: string) => fetch(base + route, { headers })
    expect((await call("workspaces")).status).toBe(401)
    const file = path.join(dataDir, "agent-token")
    await writeFile(file, token, { mode: 0o600 })
    const entry = async () => (await (await call("workspaces")).json()).find((p: any) => p.id === project.id)
    expect(await entry()).toEqual({ id: project.id, title: "docs" })
    await app.store.setProjectDescription(project.id, "Published", "")
    expect(await entry()).toEqual({ id: project.id, title: "docs", description: "Published" })
    expect(
      (
        await fetch(base + "tasks", {
          method: "POST",
          headers: { ...headers, Origin: "https://invalid.example" },
          body: "{}",
        })
      ).status,
    ).toBe(403)
    const params = "?workspaceId=" + project.id
    const thread = await app.store.createChat(project.id)
    const chats = "conversations" + params
    const messages = "messages" + params + "&conversationId=" + thread.id
    expect((await call(chats)).status).toBe(403)
    expect((await call(messages)).status).toBe(403)
    const marker = file + ".conversations"
    await writeFile(marker,createHash("sha256").update(token).digest("hex"),{mode:0o600})
    expect((await (await call(chats)).json())[0]).toMatchObject({id:thread.id,runId:null})
    expect((await call(messages)).status).toBe(200)
    expect((await call(chats+"&workspaceId=other")).status).toBe(400)
    const foreign = await app.store.openProject(root,"other")
    expect((await call("messages?workspaceId="+foreign.id+"&conversationId="+thread.id)).status).toBe(404)
    await rm(marker)
    expect((await call(messages)).status).toBe(403)
    const history = "tasks" + params
    expect((await call("tasks")).status).toBe(400)
    expect((await call(history + "&limit=0")).status).toBe(400)
    const empty = await call(history)
    expect(empty.headers.get("cache-control")).toBe("no-store")
    expect(await empty.json()).toEqual({items:[],nextCursor:null})
    const listing = await (await call("files" + params)).json()
    const download = "download" + params + "&fileRef=" + listing.entries[0].fileRef
    expect(await (await call(download)).text()).toBe("same bytes")
    expect((await call(download + "x")).status).toBe(403)
    if (process.platform !== "win32") {
      await rm(path.join(dir, "report.pdf"))
      await writeFile(path.join(root, "outside.pdf"), "outside")
      await symlink(path.join(root, "outside.pdf"), path.join(dir, "report.pdf"))
      expect((await call(download)).ok).toBe(false)
    }
    await rm(file)
    expect((await call(history)).status).toBe(401)
    expect((await call(download)).status).toBe(401)
  } finally {
    await app.stop()
    await rm(root, { recursive: true, force: true })
  }
}, 20000)
