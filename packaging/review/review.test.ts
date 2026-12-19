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

import { reviewAction, productionSummary } from "./review"
import { writeFile } from "node:fs/promises"

test("review never silently replaces a missing profile and separates install, open, upgrade and repair", async () => {
  const root = await mkdtemp(join(tmpdir(),"review-state-"))
  const data = join(root,"data"), receipt = join(root,"receipt")
  try {
    expect(await reviewAction(data,receipt)).toBe("install")
    await writeFile(receipt,'{"build":3}')
    expect(await reviewAction(data,receipt)).toBe("missing")
    await mkdir(data)
    await writeFile(join(data,"chat"),"original")
    expect(await reviewAction(data,receipt)).toBe("open")
    await writeFile(receipt,'{"build":2}')
    expect(await reviewAction(data,receipt)).toBe("upgrade")
    await writeFile(receipt,"{")
    expect(await reviewAction(data,receipt)).toBe("repair")
    await writeFile(receipt,'{"build":4}')
    await expect(reviewAction(data,receipt)).rejects.toThrow("更高版本")
    await writeFile(join(root,"deployment.json"),"{}")
    expect(await productionSummary(root)).toContain("托管源码版")
  } finally { await rm(root,{recursive:true}) }
})
