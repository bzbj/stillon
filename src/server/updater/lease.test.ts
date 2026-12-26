import { expect, test } from "bun:test"
import { mkdir, mkdtemp, rm, utimes, symlink, readdir } from "node:fs/promises"
import path from "node:path"
import os from "node:os"
import { withWorkerLease, withDesktopLease, workerActive } from "./lease"
import { atomicJson, exists, json } from "./files"
import { leaseAlive } from "./control"
import type { UpdateDeployment } from "./model"

async function fixture(run: (d: UpdateDeployment) => Promise<void>) {
  const root = await mkdtemp(path.join(os.tmpdir(), "stillon-lease-"))
  try { await run({root} as UpdateDeployment) }
  finally { await rm(root,{recursive:true,force:true}) }
}

test("a temporary registration lock is waited out and an old dead lock is preserved", async () => {
  await fixture(async d=>{
    const lock=path.join(d.root,"worker.lock")
    await mkdir(lock)
    let waited=0, entered=0
    await withWorkerLease(d,async()=>{ entered++; expect(await leaseAlive(d.root)).toBe(true) },{
      waitMs:1500,onWait:async()=>{waited++;await utimes(lock,new Date(0),new Date(0))},
    })
    expect([waited,entered]).toEqual([1,1])
    expect((await readdir(d.root)).filter(name=>name.startsWith("stale-worker-lock-"))).toHaveLength(1)
  })
})

test("neither old timestamps nor an unreachable endpoint can steal a live owner's lock", async ()=>{
  await fixture(async d=>{
    const lock=path.join(d.root,"worker.lock"), file=path.join(d.root,"lease.json")
    await withWorkerLease(d,async()=>{
      await utimes(lock,new Date(0),new Date(0))
      let runs=0
      const tryAgain=()=>withWorkerLease(d,async()=>{runs++})
      await tryAgain()
      const lease=await json<Record<string,unknown>>(file)
      await atomicJson(file,{...lease,port:0})
      try {expect(await workerActive(d.root)).toBe(true);await tryAgain();expect(runs).toBe(0)} finally {await atomicJson(file,lease)}
    })
  })
})

test("desktop launchers serialize without stealing and preserve interrupted directories",async()=>{
  await fixture(async d=>{
    const dir=path.join(d.root,"updates.desktop-lock")
    await mkdir(dir)
    await utimes(dir,new Date(0),new Date(0))
    let runs=0
    await withDesktopLease(dir,async()=>{
      runs++
      expect(await leaseAlive(dir)).toBe(true)
      await expect(withDesktopLease(dir,async()=>{runs++},{waitMs:10})).rejects.toThrow("already")
    })
    expect(runs).toBe(1)
    expect(await exists(dir)).toBe(false)
    expect((await readdir(d.root)).length).toBe(1)
  })
})

test.skipIf(process.platform==="win32")("a linked stale lock never authorizes a takeover",async()=>{
  await fixture(async d=>{
    const external=path.join(d.root,"other")
    await mkdir(external)
    await utimes(external,new Date(0),new Date(0))
    await symlink(external,path.join(d.root,"worker.lock"))
    await expect(withWorkerLease(d,async()=>{throw Error("stolen")})).rejects.toThrow("lock directory")
    expect(await exists(external)).toBe(true)
  })
})

test("simultaneous rescuers cannot take away a lock just acquired by the first one", async () => {
  await fixture(async deployment => {
    const lock = path.join(deployment.root, "worker.lock")
    await mkdir(lock)
    await utimes(lock, new Date(0), new Date(0))
    let acquired = 0
    let active = 0
    let overlap = false
    await Promise.all(Array.from({ length: 16 }, () => withWorkerLease(deployment, async () => {
      acquired++
      if (++active > 1) overlap = true
      await Bun.sleep(100)
      active--
    })))
    expect(overlap).toBe(false)
    expect(acquired).toBe(1)
    expect((await readdir(deployment.root)).filter(name => name.startsWith("stale-worker-lock-"))).toHaveLength(1)
  })
})

test("an interrupted recovery cannot strand the previous lock forever", async () => {
  await fixture(async d => {
    const { lstat } = await import("node:fs/promises")
    const lock = path.join(d.root, "worker.lock")
    await mkdir(lock)
    await utimes(lock, new Date(0), new Date(0))
    const original = await lstat(lock, { bigint: true })
    const child = Bun.spawn([process.execPath, "--no-env-file", "-e", "process.exit(0)"], { stdout: "ignore", stderr: "ignore" })
    await child.exited
    const ticket = lock + ".recover-" + original.dev + "-" + original.ino
    await atomicJson(ticket, { pid: child.pid, token: crypto.randomUUID() })
    let count = 0
    await withWorkerLease(d, async () => { count++ })
    expect(count).toBe(1)
    expect(await exists(lock)).toBe(false)
  })
})
