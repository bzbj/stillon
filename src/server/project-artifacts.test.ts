import { afterEach, expect, test } from "bun:test"
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import type { ProjectArtifactsResponse } from "../shared/project-artifacts"
import { startStillOnServer } from "./server"

const cleanups: Array<() => Promise<unknown>> = []
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup() })

async function fixture() {
  const temp = await mkdtemp(path.join(tmpdir(), "stillon-artifacts-"))
  cleanups.push(() => rm(temp, { recursive: true, force: true }))
  const root = path.join(temp, "workspace")
  await mkdir(root)
  const server = await startStillOnServer({ dataDir: path.join(temp, "data"), port: 0, openBrowser: false, discoveryHome: temp })
  cleanups.push(() => server.stop())
  const store = server.store
  const project = await store.openProject(root, "Example")
  const chat = await store.createChat(project.id)
  const origin = "http://127.0.0.1:" + server.port
  const route = origin + "/api/projects/" + project.id + "/artifacts"
  const list = async (query = ""): Promise<ProjectArtifactsResponse> => (await fetch(route + query)).json()
  const answer = (text: string, time: number, id = chat.id, finalAnswer = true) => store.appendMessage(id, {
    kind: "assistant_text", _id: "answer-" + time, createdAt: time, text, finalAnswer,
  })
  return { root, temp, store, project, chat, route, origin, list, answer }
}

test("indexes final replies, inline images and references, including previously saved deliveries", async () => {
  const { root, temp, store, project, chat, route, list, answer } = await fixture()
  await writeFile(path.join(root, "unused.pdf"), "input")
  await writeFile(path.join(root, "a b.png"), "image")
  await writeFile(path.join(root, "page.md"), "doc")
  await writeFile(path.join(root, ".gitignore"), "ignored.pdf\n")
  await symlink(path.join(temp, "data"), path.join(root, "outside"), process.platform === "win32" ? "junction" : "dir")
  await answer("[working](unused.pdf)", 1, chat.id, false)
  await answer("![pic](a%20b.png) [again](a%20b.png) [file][1]\n\n[1]: " + path.join(root,"page.md").replaceAll("\\","/"), 2)
  await answer("[web](https://example.com) [external](../private.pdf) [hidden](.agent/private.pdf) [ignored](ignored.pdf) [escape](outside/a.pdf) `[code](unused.pdf)`",3)
  const data = await list()
  expect(data.items.map(item => item.path)).toEqual(["a b.png", "page.md"])
  expect(data.items[0]?.sources?.length).toBe(1)
  const other = await store.createChat(project.id)
  await answer("[updated](page.md)", 5, other.id)
  const latest = await list("?limit=1")
  expect(latest.items[0]?.sources?.map(source => source.messageId)).toEqual(["answer-5","answer-2"])
  expect((await list("?chatId=" + chat.id)).items[1]?.sources?.length).toBe(1)
  expect((await list("?offset=" + latest.nextOffset)).items[0]?.path).toBe("a b.png")
  const privateProject = await store.openProject(temp)
  const foreign = await store.createChat(privateProject.id)
  expect((await fetch(route + "?chatId=" + foreign.id)).status).toBe(404)
  expect((await fetch(route,{method:"HEAD"})).headers.get("x-content-type-options")).toBe("nosniff")
})

test("older providers require a successful result, removal preserves files and later delivery restores the path", async () => {
  const { root, chat, store, answer, route, origin, list } = await fixture()
  const file = path.join(root,"model.csv")
  await writeFile(file,"original")
  await answer("[intermediate](old.csv)",1,chat.id,false)
  await answer("[data](model.csv)",2,chat.id,false)
  expect((await list()).items.length).toBe(0)
  await store.appendMessage(chat.id,{kind:"result",_id:"done",createdAt:3,subtype:"success",isError:false,result:"",durationMs:10})
  expect((await list()).items.map(item=>item.path)).toEqual(["model.csv"])
  const request = { method:"POST",headers:{Origin:origin,"Content-Type":"application/json"},body:JSON.stringify({path:"model.csv"}) }
  expect((await fetch(route + "/remove", { ...request, headers: { Origin: "https://example.org" } })).status).toBe(403)
  expect((await list()).items.length).toBe(1)
  expect((await fetch(route+"/remove",request)).status).toBe(204)
  expect((await list()).items).toEqual([])
  expect(await readFile(file,"utf8")).toBe("original")
  const later = Date.now() + 1
  await answer("[again](model.csv)", later)
  await rm(file)
  const record = (await list()).items[0]
  expect(record?.missing).toBe(true)
  expect(record?.sources?.map(x=>x.deliveredAt)).toEqual([later])
})
