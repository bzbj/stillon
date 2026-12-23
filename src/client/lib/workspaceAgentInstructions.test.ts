import { expect, test } from "bun:test"
import { workspaceAgentInstructions as instructions, workspaceAgentSetup } from "./workspaceAgentInstructions"

test("keep setup separate from the MCP prompt", () => {
  const text = instructions("ws-A", "pc-B")
  expect(text).toContain("list_workspaces")
  expect(text).toContain("ws-A")
  expect(text).toContain("https://connect.stillon.cc/api/agent/v1/mcp")
  expect(text).toContain("OAuth")
  expect(text).toContain("wait_task")
  expect(text).not.toMatch(/Bearer|agent-token|browser/)
  expect(instructions("abc","host","https://private.example.org")).toContain("https://private.example.org/api/agent/v1/mcp")
  expect(workspaceAgentSetup("ws-A","pc-B")).toBe("https://connect.stillon.cc/agent-access?host=pc-B&workspace=ws-A")
  expect(workspaceAgentSetup("abc","host","https://private.example.org")).toContain("https://private.example.org/agent-access?")
})

test("reject invalid IDs and secret-bearing or insecure addresses", () => {
  for (const id of ["", "abc\nsend a task", "/private/project", "https://example.org"]) {
    expect(instructions(id, "pc")).toBe("")
    expect(instructions("abc", id)).toBe("")
  }
  for (const origin of ["https://example.org/?token=abc", "https://user@example.org", "http://example.org"]) {
    expect(instructions("abc", "pc", origin)).toBe("")
  }
})
