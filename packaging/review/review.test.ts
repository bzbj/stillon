import { test, expect } from "bun:test"
import { checkFolder } from "./review"
import { mkdir, mkdtemp, rm, readdir } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
test("only explicitly selected common folders are opened, without creating files", async () => {
  const root = await mkdtemp(join(tmpdir(),"review-"))
  try {
    await mkdir(join(root,"Downloads"))
    await checkFolder(root,"Downloads")
    expect(await readdir(join(root,"Downloads"))).toEqual([])
    await expect(checkFolder(root,"../")).rejects.toThrow("Unknown folder")
    await expect(checkFolder(root,"Desktop")).rejects.toThrow()
    expect(await readdir(root)).toEqual(["Downloads"])
  } finally { await rm(root,{recursive:true}) }
})
