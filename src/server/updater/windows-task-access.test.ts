import { expect, test } from "bun:test"
import { schedulerError } from "../service/windows-output"
import { checkTaskAccess } from "./windows-task-access"

test("scheduler errors decode Chinese OEM bytes without corrupting UTF-8", () => {
  expect(schedulerError(Buffer.from("bedcbef8b7c3ceca", "hex"), () => "936")).toBe("拒绝访问")
  expect(schedulerError(Buffer.from("拒絕存取"), () => "950")).toBe("拒絕存取")
  expect(schedulerError(Buffer.from("\ufeff拒绝访问", "utf16le"))).toBe("拒绝访问")
})

test("task preflight accepts only an explicit successful check", async () => {
  for (const stdout of ["denied", "unknown", "", "allowed"]) {
    for (const code of [1, 0]) {
      const result = checkTaskAccess(async () => ({ code, stdout, stderr: "", signal: null }))
      if (stdout === "allowed" && !code) await result
      else await expect(result).rejects.toThrow("before switching services")
    }
  }
})
