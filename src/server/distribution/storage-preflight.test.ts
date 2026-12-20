import { test, expect } from "bun:test"
import os from "node:os"
import path from "node:path"
import { mkdtemp, rm, readdir } from "node:fs/promises"
import { preflight } from "./storage-preflight"
import type { UpdateDeployment } from "../updater/model"

test("preflight checks the target volume before making any backup or recording consent", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "storage check "))
  try {
    const deployment = { root, dataRoot:path.join(root,"absent") } as UpdateDeployment
    await preflight(deployment, 1, undefined, false)
    await expect(preflight(deployment, Number.MAX_SAFE_INTEGER, undefined, false)).rejects.toThrow("Free at least")
    await expect(preflight(deployment, Number.MAX_SAFE_INTEGER, root, false)).rejects.toThrow("Free at least")
    expect(await readdir(root)).toEqual([])
  } finally {
    await rm(root,{recursive:true,force:true})
  }
})
