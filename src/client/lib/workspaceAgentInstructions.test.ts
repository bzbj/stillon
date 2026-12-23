import { expect, test } from "bun:test"
import { workspaceAgentInstructions } from "./workspaceAgentInstructions"

test("asks for a read-only check for the exact workspace", () => {
  const id = "12345678-abcd-4567-9123-123456789abc"
  const text = workspaceAgentInstructions(id)
  expect(text).toContain("Target workspace ID: " + id)
  expect(text).toContain("existing access only")
  expect(text).toContain("confirm the destination and exact task text")
})

test("never copies arbitrary text in the target field", () => {
  for (const id of ["", "abc\nsend a task", "/private/project", "https://example.org"]) {
    expect(workspaceAgentInstructions(id)).toBe("")
  }
})
