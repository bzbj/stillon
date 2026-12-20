import { test, expect } from "bun:test"
import os from "node:os"
import path from "node:path"
import { mkdtemp, rm, readdir, mkdir, writeFile } from "node:fs/promises"
import { onlinePreflight, preflight } from "./storage-preflight"
import type { UpdateDeployment } from "../updater/model"

test("preflight checks the target volume before making any backup or recording consent", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "storage check "))
  try {
    const deployment = { root, dataRoot:path.join(root,"absent") } as UpdateDeployment
    await preflight(deployment, 1, undefined)
    await expect(preflight(deployment, Number.MAX_SAFE_INTEGER, undefined)).rejects.toThrow("Free at least")
    await expect(preflight(deployment, Number.MAX_SAFE_INTEGER, root)).rejects.toThrow("Free at least")
    expect(await readdir(root)).toEqual([])
  } finally {
    await rm(root,{recursive:true,force:true})
  }
})

test("online updates reserve both the backup and staged recovery on a shared drive", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "online check "))
  try {
    const dataRoot = path.join(root, "profile")
    await mkdir(dataRoot)
    await writeFile(path.join(dataRoot, "history"), "hello")
    await expect(onlinePreflight({ root, dataRoot } as UpdateDeployment, async (dir, required) => {
      expect(dir).toBe(root)
      expect(required).toBe(64 * 1024 ** 2 + 10)
      return 1
    })).rejects.toThrow("Free at least 1 MiB")
    expect(await readdir(root)).toEqual(["profile"])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
