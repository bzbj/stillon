# StillOn capabilities and permissions

Baseline for 0.8.4 planning, reviewed against 0.8.3 and the corresponding
Connect service. This describes the shipped interfaces. The proposal at the end
has no effect on current grants.

## Choose an entry

For a revision of a report, use the same source chat and destination with the
built-in tools. An HTTP client saves its task ID. A Connect MCP client saves
the target conversation ID. A person can open the linked conversation and
continue there. A conversation can contain multiple turns with different
task results.

The table describes direct operations available to an authorized caller.
“Via agent” requires an eligible agent turn in the browser. A dash means
the entry has no dedicated operation. Browser columns assume owner access.

| Operation | WebUI, local or Connect | Built-in tools | Agent HTTP v1, local or Connect | Connect MCP |
| --- | --- | --- | --- | --- |
| Discover workspaces | Local workspace list or Connect computer and share selection | list_workspaces, local by default or connected | GET /workspaces on the granted computer | list_workspaces for account access, get_workspace_binding for a workspace |
| Start work | Send in a new chat, delegate via agent | submit_task, newConversation for independent work | POST /tasks starts fresh by default | create_conversation then send_message |
| Continue work | Open the target chat or ask the source agent | Automatic per source and destination, or continueTaskId | POST /tasks with continueTaskId under the same grant | send_message with chat ID |
| Recover delegated threads | Source chat header with links and turn counts | list_delegations for this source chat | — | — |
| List active conversations and read messages | Sidebar and chat | — | — | list_conversations and read_messages |
| Track one delegated result | Via agent, or inspect the linked chat | get_task | GET /tasks/{taskId} | Conversation messages and events only |
| Stop work | Cancel in the target chat | — | — | — |
| Answer a question | Respond in the target chat | get_task reports input_required and a link | Task status and link | answer_question for supported conversation questions |
| List files and retrieve bytes | Files and Outputs | list_files and download_file | GET /files and /download with file access | — |
| Manage schedules | Workspace schedules | list_schedules, set_schedule and delete_schedule when authorized | — | — |
| Subscribe to future events | — | — | — | subscribe_webhook and unsubscribe_webhook with event access |

## Identity and access

- **WebUI.** Owner access permits viewing delegation links in the source chat.
  The destination checks access again on open. A shared browser session is
  limited to its workspace and cannot inspect the owner's delegation list.
  The owner can issue a natural-language delegation. There is no separate
  manual cross-workspace submission form.
- **Built-in tools.** The local bridge checks the current turn. Eligible owner
  turns, including scheduled execution, can discover local workspaces.
  Planning turns and shared guests do not gain this authority. Local child
  delegations have depth, concurrency and cycle limits. They do not inherit
  schedule management. Remote work cannot borrow the destination owner's
  account to delegate onward.
- **HTTP.** Use the [Agent API](agent-api.md) on one authorized host. The local
  grant covers present and future workspaces. Remote file access requires an
  explicit grant. Task lookup and continuation are caller-bound. A task UUID
  cannot select an arbitrary chat. A browser login alone cannot authorize
  an external task request.
- **Connect MCP.** Inspect tools/list for the current authorization. Account
  access can discover owned computers and accepted shares. Supply hostId and
  workspaceId when selecting an account target. A workspace binding fixes the
  target. Reading, writing and event subscriptions use separate scopes.
  Answering a conversation question does not grant general approval powers.
  Internal adapter routes are outside the public HTTP contract.

## What should stay consistent

1. Resolve one computer, workspace and conversation under the calling identity.
   For built-in delegation the default is the latest recorded thread for the
   same source chat and destination. Independent topics need an explicit new
   thread. Choosing an earlier thread requires its full task ID.
2. Give each submission a distinct request ID. Retry identical submissions with
   the same ID. Connect MCP writes use new_operation_id. Keep task IDs, chat
   IDs, request IDs and file references distinct.
3. When continuation is busy, wait. When access is lost or a chat is archived,
   report the problem. Never silently fork a replacement or change computers.
4. Resolve the reported file under current permissions and verify the expected
   SHA-256. A recent output can belong to a different task.

## Recommended next changes for 0.8.4

1. **Recover an HTTP client's own work.** Define a paginated, grant-scoped
   task history for one workspace. Return a stable thread reference, latest
   task ID, state and permitted link. Exclude prompts, other callers' tasks
   and unrelated chat history. Recheck authorization on each page and on
   continuation. Keep browser and built-in lists scoped to the source chat.
2. **Expose existing continuation consistently.** The sample Python helper
   currently omits continueTaskId. Add an explicit option and examples.
   Keep fresh submissions as the HTTP default because callers may have no
   source chat. Preserve existing clients and use the current listener.
3. **Prove parity before expanding scope.** Submit two revisions, replay a
   lost response, reload and retrieve both results. Verify a single chat,
   distinct task IDs, one file with the expected hash and no duplicate turn.
   Repeat locally with Connect unavailable and through authenticated Connect.
   Deny another source, another grant, a revoked share and a file-disabled grant.
   Test a busy target, explicit fork and return to the earlier thread.

History search, answering questions and cancellation need separate permission
decisions. Existing MCP conversation operations provide a starting point.
Adding a task-history endpoint must not grant these operations implicitly.

## Evidence for maintainers

- [Tool dispatch](../src/server/delegation-tools.ts), [routing and task records](../src/server/workspace-events.ts),
  [local API](../src/server/local-agent.ts) and [sample client](../skills/stillon-delegate/scripts/client.py).
- [Browser links](../src/client/components/chat-ui/DelegatedConversations.tsx),
  [HTTP entry checks](../src/server/server.ts), [workspace scope](../src/server/workspace-access.ts)
  and [browser commands](../src/server/ws-router.ts).
- [Turn permissions](../src/server/agent.ts) and [schedule bridge](../src/server/schedule-tools.ts).
  Check Connect MCP tools/list separately for each grant. Run the paired
  gateway tests when changing remote behavior.
