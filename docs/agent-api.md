# Agent API v1

**Local-first, Connect-optional.** Use the existing StillOn listener at
`http://127.0.0.1:3210/api/agent/v1` or the configured Connect HTTPS origin
with the same path. No extra listener is required. A local caller never needs
a Connect account. Model providers may need network access.

## Access

The local API is off until the owner grants access. For a standard install,
run these commands from the repository after starting the updated server.

```sh
cd skills/stillon-delegate
python3 scripts/client.py init-local
python3 scripts/client.py --local list
python3 scripts/client.py --local files WORKSPACE_ID --outputs
python3 scripts/client.py --local download WORKSPACE_ID FILE_REF ./report.xlsx
```

The local grant permits task execution with the configured agent permissions
and file reads across all current and future workspaces. Only give it to trusted
programs. The helper exclusively creates a 32-byte random base64url token in
`~/.stillon/data/agent-token` (owner-only on Unix). A custom data directory uses
the same filename. Delete the file to revoke subsequent requests. Protect this
file and keep it outside shared folders. A password-protected listener still
requires its normal authenticated session in addition to the grant. The example
client targets the default accountless local listener.

For remote access, authorize the target computer in Connect under Agent access.
Select file access if needed. Existing task grants do not acquire file access.
Store the endpoint and token in a private JSON file with keys `endpoint` and
`token`. Use `--config PATH` instead of `--local`. Keep local and remote
credentials separate. Do not transfer a task ID or file reference across grants.

## Operations

Send `Authorization: Bearer TOKEN`. For POST send JSON, Content-Length and the
matching Origin (scheme, host and port). Use URL-encoded query parameters.

| Method and path | Result |
| --- | --- |
| GET /workspaces | Array of workspace IDs and titles |
| POST /tasks | Submit workspaceId, requestId (UUID), text and optional provider (codex or claude). Returns 202 and taskId |
| GET /tasks/{taskId} | state, conversationUrl and terminal text when available |
| GET /files?workspaceId=ID&path=DIR | One directory of entries with truncated flag. Omit path for root |
| GET /files?workspaceId=ID&view=outputs | Recent output items and partial flag |
| GET /download?workspaceId=ID&fileRef=REF | Original attachment bytes |

Retry a lost submit response with the same request ID and payload. A conflict
or unconfirmed result requires checking the conversation before resubmitting.
For input_required, use the conversation link. Poll running tasks until completed,
failed or cancelled. Task and file grants are independent of the browser session.

Files are listed under the WebUI tree and Outputs rules. Use the task response
to identify the intended deliverable. Recent outputs can belong to other tasks.
A fileRef identifies a current path, expires after 15 minutes or server restart,
and requires authorization again on download. Refresh the listing after expiry.
Verify attachment headers and transfer completion before keeping a download.
