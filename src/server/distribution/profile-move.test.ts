import { expect, test } from "bun:test"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import path from "node:path"
import os from "node:os"
import { exists } from "../updater/files"
import { stageProfile, releaseOriginal, restoreProfile } from "./profile-move"

for (const action of ["commit", "rollback", "changed", "occupied"]) {
  test("desktop data move: " + action, async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), "move-"))
    const root = path.join(home, "destination")
    const source = path.join(home, ".stillon")
    const marker = path.join(home, ".stillon-data-location")
    try {
      await mkdir(source)
      await writeFile(path.join(source, "chat"), "original")
      if (action === "occupied") {
        await writeFile(marker, "other")
        await expect(stageProfile(home, root)).rejects.toThrow()
        expect(await readFile(marker, "utf8")).toBe("other")
        expect(await exists(source)).toBe(true)
        return
      }
      await stageProfile(home, root)
      expect(await readFile(marker, "utf8")).toBe(root)
      await writeFile(path.join(root, ".stillon", "chat"), "new")
      if (action === "rollback") {
        await restoreProfile(home, root)
        expect(await exists(marker)).toBe(false)
        expect(await readFile(path.join(source, "chat"), "utf8")).toBe("original")
      } else if (action === "changed") {
        await writeFile(path.join(source, "chat"), "changed")
        await expect(releaseOriginal(home, root)).rejects.toThrow()
        expect(await exists(source)).toBe(true)
      } else {
        await releaseOriginal(home, root)
        expect(await exists(source)).toBe(false)
        expect(await readFile(path.join(root, ".stillon", "chat"), "utf8")).toBe("new")
      }
      expect(await readFile(path.join(root, "before-upgrade", "chat"), "utf8")).toBe("original")
    } finally { await rm(home, { recursive: true, force: true }) }
  })
}

if (process.platform === "win32" && process.env.CI === "true") {
  test("Windows cross-volume profile migration and offline guard", async () => {
    const { profileHome } = await import("../windows-storage")
    const { checkMove } = await import("./profile-move")
    const { randomUUID } = await import("node:crypto")
    const home = await mkdtemp("C:\\StillOn-test-")
    const root = "D:\\StillOn-" + randomUUID().replaceAll("-", "")
    await mkdir(root)
    try {
      await writeFile(path.join(root, ".storage-id"), path.basename(root))
      await mkdir(path.join(home, ".stillon"))
      await writeFile(path.join(home, ".stillon", "history"), "sample")
      await stageProfile(home, checkMove(home, root))
      expect(profileHome(home, {})).toBe(root)
      await releaseOriginal(home, root)
      expect(await readFile(path.join(root, ".stillon", "history"), "utf8")).toBe("sample")
      await rm(path.join(root, ".storage-id"))
      expect(() => profileHome(home, {})).toThrow()
    } finally {
      await rm(home, { recursive: true, force: true })
      await rm(root, { recursive: true, force: true })
    }
  })
}
