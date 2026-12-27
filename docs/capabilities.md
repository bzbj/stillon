# StillOn capabilities and permissions

0.8.4. Conversation access, execution control, HTTP
recovery require the corresponding endpoint updates.
Availability depends on the caller's grant and the selected workspace.

## DeepSeek session permissions

Local and authorized Connect callers use the same host adapter. On resume
it applies the current turn's permitted Workspace Access or Full Access
selection before sending the prompt. A failed permission change stops the
turn. This does not change who can send messages or grant Full Access.

## Sidebar access

Local and remote owners can read subscription quotas through
`settings.readSubscriptionUsage`. The browser requests a snapshot when
the popover opens or the owner refreshes it. A shared session cannot issue
this command. Missing or expired limits appear as unavailable.

Connect lists the signed-in user's computers and accepted shares as navigation
targets. Selecting a destination enters its own login flow. Each shared
workspace keeps a separate origin and conversation list. Guests use the same
sidebar button. Connect renders their choices inside an isolated portal frame
only while the menu is open. The Shared with me link works even if the menu
cannot load or the gateway predates this feature. Local navigation requires
no Connect requests.

## Choose an entry

For a revision of a report, use the same source chat and destination with the
built-in tools. An HTTP client saves its task ID. A person can open the linked conversation and
continue there. A conversation can contain multiple turns with different
task results.

The table describes direct operations available to an authorized caller.
“Via agent” requires an eligible agent turn in the browser. A dash means
the entry has no dedicated operation. Browser columns assume owner access.

| Operation | WebUI, local or Connect | Built-in tools | Agent HTTP v1, local or Connect |
| --- | --- | --- | --- |
| Discover workspaces | Local list or Connect picker | list_workspaces returns only the selected owned target | GET /workspaces on the granted computer |
| Authorize one collaborator | Owner selects a workspace or disconnects in one chat | No grant or switch operation | — |
| Inspect cross-workspace actions | Source owner sees activities and task cards on both entries | Local task history via list_delegations | — |
| Publish or clear a workspace introduction | Owner via Workspace options on either entry | Read published purpose | Read published text via GET /workspaces |
| Start work | Select with @ or confirm a tool proposal | submit_task, newConversation for independent work | POST /tasks starts fresh by default |
| Preview a Codex follow-up | Owner only, after opt-in, in an open chat | — | — |
| Continue work | Open the target chat or ask the source agent | Automatic, continueTaskId or conversationId | POST /tasks with continueTaskId or authorized conversationId |
| Recover delegated threads | Source label in the transcript | list_delegations for this source chat | GET /tasks for the current grant and workspace |
| List active conversations and read messages | Sidebar and chat | list_conversations and read_messages | GET /conversations and /messages |
| Track one delegated result | Via agent, or inspect the linked chat | get_task | GET /tasks/{taskId} |
| Stop work | Cancel in the target chat | cancel_run | POST /control with runId |
| Answer a question | Respond in the target chat | — | POST /control with messageId and values |
| List files and retrieve bytes | Files and Outputs | list_files and download_file | GET /files and /download with file access |
| Manage schedules | Automations on Home and in chats | list_schedules, set_schedule and delete_schedule when authorized | — |

## Identity and access

- **Tool discovery.** For both local and Connect turns, the host advertises
  available workspace and schedule tools through the per-chat MCP bridge.
  When a task supplies a fallback CLI prefix, append `help` to list
  current tool names, or `help TOOL` for one description and input schema.
  Both paths check the same turn context. Help has no side effects and
  confers no access. An unavailable tool or expired authorization cannot
  be bypassed by using the CLI.

- **WebUI.** Owner access permits viewing delegation links in the source chat.
  The destination checks access again on open. A shared browser session is
  limited to its workspace and cannot inspect the owner's delegation list.
  The guest session cannot read any destination list. The account portal
  checks the signed-in session and current membership before displaying
  navigation links. Only sizing and close events cross the frame boundary.
  Choosing a destination starts its own login without forwarding chat data.
  Opening @ leaves all computers collapsed, including This computer.
  Recent workspaces offers up to five distinct shortcuts across machines
  in reverse selection order. This history lives on the source computer.
  It omits the current local workspace, expired or revoked records and
  targets from a different Connect binding. The picker hides remote shortcuts
  unless their computer is available. A shortcut starts a fresh selection
  with the same permission checks. Opening @ reads no workspace catalog.
  This computer remains available even without Connect. Choosing a computer
  reads just its catalog, keeping its order independent of shortcuts. For shared
  computers this covers only accepted memberships. The owner-only
  `/api/workspace-targets` route uses `?computers=1` for the registry,
  `?recent=<sourceProjectId>` for local history, no parameters for local
  workspaces and `?hostId=…` for one remote host.
  Choosing a workspace in the @ picker immediately authorizes just that
  target in this chat. An empty composer is fine. The owner-only
  `POST /api/chats/{chat}/workspace-dispatch` accepts a strict `select: true`
  request with a unique request ID, workspace identity, displayed label and
  the advertised collaboration scope when present. The host resolves the
  identity again. No prompt, file or model arguments enter this operation.
  Identical retries of the active selection are safe. A conflicting or
  stale selection fails with 409. The composer and later owner turns
  read that selection locally, including after a restart. Ordinary follow-ups
  stay in the source chat. The owner agent sees a bounded, untrusted description
  of the selected resource. It decides whether the current task needs help.
  A 30-day grant covers one chat and one target. It creates no reply route.
  Acceptance of a new task renews access, while conversation, duplicate
  receipts and heartbeats do not. New clients never upgrade older consent
  implicitly. Disconnect takes effect locally even offline. Changes sync
  through device heartbeats. A changed sharing membership or consent
  invalidates the grant before the next submission.
  Use × before choosing another target. This revokes the grant even while
  a response is running or messages are queued. Accepted tasks retain their
  original return paths. Stale removals cannot disconnect a newer
  selection. A typed name, model output, scheduled turn or child cannot grant
  access. For both owned and shared targets the source agent resolves
  references in the current chat and writes a self-contained request for
  the help needed. It keeps local work in the source workspace and quotes
  the user's wording verbatim only on explicit request. The server checks
  the target on each submission and rejects unrelated conversations.
  Legacy shared selections still require per-task confirmation. The older
  combined selection and message format remains available for older clients.
  Each shared task starts a new conversation unless the source explicitly
  continues one of its own delegated tasks under full collaboration. Compatible shared and owned targets both support async
  delivery. With an active grant and async delivery, completion
  queues one read-only interpretation in the original chat,
  with the remote result collapsed inline. Expired or uncertain deliveries
  require inspection. In the destination, owners see a source label on each
  delegated prompt. Local links require an available parent. Remote watches
  provide no source name or link. For new cross-account @ tasks,
  everyone with access sees “Task from another agent” above the first prompt.
  A display flag on that prompt carries no sender identity or link and does
  not change the model input. Older tasks, direct chats and follow-up messages
  have no such label. Sending a new instruction there ends the
  delegation without confirmation. The worker queue stays intact, the source
  receives no further text or questions and no automatic review starts.
  A later user request defaults to a fresh thread after takeover.
  Replaying a selection request ID cannot change its text
  or restore a superseded grant.
- **Built-in tools.** The host checks the owner turn, current grant ID, host,
  workspace and any task ID before access. Without a selection, discovery is
  empty and cross-workspace reads, control, downloads and submissions fail.
  The current chat retains its own history. Guests, schedules, planning turns
  and delegated children cannot borrow the owner's selection. Separate source
  file grants remain limited to their named source. Existing shared approvals
  continue to allow only new tasks and their own results. An unknown optional capability
  version disables that feature without invalidating other targets.
- **Full workspace collaboration.** The sharing owner can enable this
  per accepted member on loopback or authenticated Connect. Existing
  task-only approvals require an explicit upgrade. Users reselect the
  workspace for a new session. Only that source chat and destination may
  list active chats, page messages, list and download files, send a new
  task with optional uploads, inspect its result or continue a prior
  delegation. No arbitrary chat writes, provider overrides on shares,
  or shared run controls are added. Reads do not renew the grant.
  The receiver verifies live consent before returning a page. Revocation,
  re-invitation, a new consent epoch, expiry and policy loss block reads.
  Use a compatible gateway and hosts. Unsupported reads fail closed.
  See [paging and search](agent-api.md#read-only-what-a-task-needs).
- **Task attachments.** An owner message on loopback or Connect binds uploads
  to the active session selection. The source agent chooses a subset by
  `attachmentIds` separately on each `submit_task`. Omission sends text only.
  Up to 50 files totaling 10 MiB can accompany each task. Only unchanged
  uploads from this turn qualify. Paths, foreign IDs and duplicate IDs fail.
  A queued upload cannot follow a changed selection.
  The receiving workspace gets new copies and its members may see them.
  No action is required at rest. Remote delivery needs compatible endpoints
  and the gateway. A modified file, expired permission or incompatible target
  fails the transfer. Identical retries reuse the task and attachment receipt.
  External API and MCP keys, guests and delegated turns cannot enable this.
- **Approved file handoff.** On loopback or Connect an active owner turn
  with the original selection can propose visible local files via
  `resultPaths` or request `returnFiles: true`. The owner must approve
  the target, task, outbound list and return permission in the source chat.
  A host on another computer also requires an active file reader grant.
  For shared targets the recipient must have granted full collaboration
  to the sending account. The confirmation warns that members can see
  shared content. Returning files also requires automatic shared delivery.
  The original membership and consent must still apply on every transfer.
  The plan cannot mix local paths with upload IDs. Denial, selection changes,
  hidden or ignored paths, links, unsupported capabilities and oversize
  batches fail closed. Legacy and task-only selections do not support file
  handoffs. Scheduled runs, agents reviewing replies, API clients and guests
  cannot authorize a handoff from the source.
  Only the requested worker turn can offer an immutable batch with
  `publish_results`. It cannot choose a recipient. The worker keeps snapshots
  locally for up to 24 hours, at most 256 batches or 100 MiB of payloads.
  The original active selection and a completed, non-taken-over task are
  required for each read. Across computers, the original return route is
  also required. Both directions allow up to 50 files and 10 MiB per batch.
  A verified receipt requires on-disk size and SHA-256 checks. A missing
  receipt indicates an unconfirmed transfer. Retrying a return only retrieves
  missing copies and never reruns the worker or replaces an existing file.
- **Source files.** Text submissions carry no source file grant. Request a
  specific output through the existing verified file-transfer tools. A
  returned path alone does not transfer a file. The receiving owner's
  chat needs its own selection with browsing permission. File references
  expire after 15 minutes or a host restart and remain scoped to the
  issuing grant and workspace. During an active transfer the transport
  lease can renew only while the original authorization remains valid.
  Verify size, SHA-256 and a new destination before reporting a copy.
- **HTTP.** Use the [Agent API](agent-api.md) on one authorized host. The local
  grant covers present and future workspaces. Remote file access requires an
  explicit grant. Task lookup and continuation are caller-bound. A task UUID
  cannot select an arbitrary chat. Direct history and control require explicit
  conversation access. A browser login alone cannot authorize
  an external task request.

## Owner task delivery

The source chat owns each [follow-up](agent-api.md#asynchronous-task-delivery-in-the-built-in-tools).
Local work uses the local event journal without a Connect dependency. Across
computers, negotiated heartbeats carry identifiers and revisions. Same-account
notices also include status. Results and questions are fetched separately under
the original task grant. Shared tasks require both clients and the gateway to
support automatic delivery. Each read rechecks the membership, delegation
permission and original task. Older connections return manual tracking. The source device caches the latest snapshot (up to 16,000 text
characters) and shows up to 100 inline replies. Allow several heartbeats for delivery.
Remote tracking expires after seven days. Check the original task after expiry.

The same owner inbox returns up to 100 recent standalone activities.
Each has an ID, timestamp, workspace label and plain-text summary. New tools
can provide a readable summary before a specialized view exists. Reads and
controls leave a record without copying message contents. A submission without
a receipt stays unconfirmed. Acceptance replaces that entry with the task
card and its confirmed attachment names. Neither discovery nor routine
status reads add entries. Additional fields are optional.

An owner can opt in to `workspace.changed` on the current chat subscription.
It carries no task data. Only the owner endpoint can return the inbox, and
the browser checks it again on reconnect. While visible, the browser also
checks every 30 seconds, or every 1.8 seconds during confirmation or pending
delivery. Older hosts retain the faster checks while the agent is replying.

In an unshared source, ordinary owner turns can use the latest three successful
replies as untrusted evidence, up to 6,000 characters each. If membership checks
fail, the host omits that context.

Native blocking prompts stay in the executing conversation. The built-in
workspace tools cannot forward or answer them. The task card accepts only
explicitly asynchronous questions, including on reconnect with older workers.
The owner can read replies or answer an asynchronous question from loopback or
the authenticated owner entry. Shared visitors and external tokens receive no
card access. Each answer requires explicit input and a fresh operation ID.
Recheck the question on its executing host. A stale answer fails closed.
An automatic interpretation requires an idle, unpaused Codex or Claude source
chat outside plan mode and a completed result with no open questions. It stays
attached to its request across intervening owner turns. A one-off `resume`
also requires the original successful source turn to be unchanged. A review has read-only sandbox
permissions and no StillOn delegation or scheduling grant. An uncertain launch
requires manual inspection. Replayed notifications cannot start a second review.

## What should stay consistent

1. Resolve one computer, workspace and conversation under the calling identity.
   For built-in delegation the default is the latest recorded thread for the
   same source chat and destination. Independent topics need an explicit new
   thread. Select prior work by its full task ID or an authorized conversation ID.
2. Give each submission a distinct request ID. Retry identical submissions with
   the same ID. Keep task IDs, chat
   IDs, request IDs and file references distinct.
3. When continuation is busy, wait. When access is lost or a chat is archived,
   report the problem. Never silently fork a replacement or change computers.
4. Resolve the reported file under current permissions and verify the expected
   SHA-256. A recent output can belong to a different task.

## Recovery checks

The [HTTP history operation](agent-api.md#recover-and-continue-an-external-task)
uses the existing listener. The Python client can recover prior tasks and
continue one explicitly. HTTP submissions still default to independent work.
Browser and built-in lists stay scoped to their source chat.

**Prove parity before expanding scope.** Submit two revisions, replay a
   lost response, reload and retrieve both results. Verify a single chat,
   distinct task IDs, one file with the expected hash and no duplicate turn.
   Repeat locally with Connect unavailable and through authenticated Connect.
   Deny another source, another grant, a revoked share and a file-disabled grant.
   Test a busy target, explicit fork and return to the earlier thread.

Control requests must identify the exact active run or structured question.
Check duplicate and conflicting operation IDs, stale cancellation, guest scope
and denial after revocation. Reassemble a multi-part file and compare it
byte for byte. See [conversation access](agent-api.md#conversation-access).

## Open the WebUI from Feishu

Create an internal enterprise app in the [Feishu developer console](https://open.feishu.cn/app).
Add the web app capability and select an online page. Set the desktop and mobile
home pages to your Connect HTTPS URL, such as `https://connect.stillon.cc/`.
Choose in-client opening where available. Publish to yourself first, following
your organization's review process. Open the app in Workbench and sign in to
StillOn. Each person retains their own workspace permissions.

This shortcut uses the existing WebUI. It needs no bot, event subscription or
API key. Check sign-in, live replies and file downloads in each client before
a wider rollout. Use a regular browser if an embedded browser limits downloads.

## Evidence for maintainers

- [Tool dispatch](../src/server/delegation-tools.ts), [routing and task records](../src/server/workspace-events.ts),
  [local API](../src/server/local-agent.ts) and [sample client](../skills/stillon-delegate/scripts/client.py).
- [Browser links](../src/client/components/chat-ui/DelegatedConversations.tsx),
  [HTTP entry checks](../src/server/server.ts), [workspace scope](../src/server/workspace-access.ts)
  and [browser commands](../src/server/ws-router.ts).
- [Turn permissions](../src/server/agent.ts) and [schedule bridge](../src/server/schedule-tools.ts).
  Run the paired
  gateway tests when changing remote behavior.

## Check for interface updates

A desktop with a sealed [WebUI channel](web-ui-updates.md) accepts a direct,
standalone `拉取代码热更新` or `/update-ui` in the composer. The About page offers
the same action. Chat text, tool results, forwarded tasks and queued messages do
not run this operation. It creates no agent turn and leaves the running task alone.

| Entry | Permission |
| --- | --- |
| Loopback browser | Same-origin POST after any configured login, with no trusted proxy |
| Connect | Authenticated owner of the selected host through the existing gateway lease |
| Shared workspace, guest, external HTTP, Agent API, provider, tool or WebSocket command | No update operation |

`POST /api/web-ui/check` takes exactly `{}` as JSON and no query. The host chooses
its own pinned target and verifies a signed release. Success returns `enabled`,
a target-specific UI `id` and `bundled`. An unconfigured host returns only
`enabled: false`. The check shares an in-flight request and reuses success for
15 seconds. On failure the current interface remains usable and a manual retry is safe.
New navigations on this host use the prepared UI. The link opens a separate tab
without reloading a running chat or transmitting drafts to the update service.

## Desktop updates (next installer)

The browser checks GitHub release metadata when the workspace opens and daily
while visible. If a newer stable release is available, the sidebar notice opens
**Settings → About StillOn**. Choose **Copy upgrade prompt** and paste it into
a separate Codex session outside StillOn on the computer hosting the workspace.
With Connect, that computer may be different from the one running the browser.
If copying fails, select the displayed [upgrade prompt](../UPGRADE.md) manually.

**Download installer** always opens [the official download page](https://stillon.cc/setup/)
for manual installation on the host. Full notes load on request. The web app
never downloads desktop installers or schedules installations.

Only the desktop installer can switch the installed program. On a verified
compatible upgrade it reuses the current profile without scanning or copying
it. The same host decision applies to local and Connect sessions. Neither
browser entry can skip a required [migration backup](desktop-distribution.md#profile-compatibility-and-recovery).

A local installer can upgrade a historical four-part build to a newer Beta,
advance between numbered Betas, or install the final release of the same
version. For example, `0.9.7.2 < 0.9.8-beta.2 < 0.9.8-beta.10 < 0.9.8`.
Beta packages keep their full version in the runtime and update journal.
Discovery, downloads and managed update requests remain stable-only, even
when a Beta tag is incorrectly marked as a stable release. Installing a Beta
does not enroll the computer in a preview feed or change upgrade consent.

After a verified switch, only the host worker holding the update lease can
retire superseded packages. There is no cleanup endpoint or path parameter.
The worker follows successful journals, preserving the current and previous
runtime, live references, edited bundles, recovery data and backups. It may
remove verified obsolete controller copies and successful health probes.
Uncertain state skips cleanup. Cleanup errors cannot roll back a good update.

Cached browser clients cannot start a desktop upgrade or enable automatic downloads.

For desktop versions earlier than 0.8.10.3, install and open
[0.8.11 Preview 3](https://stillon.cc/setup/preview-3/) once before running the
current installer. The launcher checks this prerequisite before the service
switch. Use trusted downloads. Preview installers lack publisher signatures
and notarization.

Previously approved transactions continue under controller management.
Confirmations for the same package and intent join the active request.
A different version cannot replace work in progress. Requests for an already
installed or older package return the current status. Recovery is reported
as complete only after the previous runtime passes verification.

### Native installer lifecycle

Only the local launcher can confirm source adoption, upgrade, postpone a
waiting installation or retry a verified service repair. A browser, Connect
session or agent cannot request these operations. The controller checks its
own instance and private credential on loopback. An anonymous request cannot
stop or resume the service.

A confirmed desktop upgrade waits up to ten minutes for spinning chats or
maintenance. It can close terminals and interrupt background work. **Install
later** applies to the displayed transaction before the pause. The installer
acknowledges deferral after the worker has kept the previous version running.

A verified compatible package opens existing data in place. The worker checks
the new runtime with a disposable home first. The application accepts writes
only after the switch commits. Connect can reconnect independently while the
local workspace remains available. See [desktop recovery](desktop-distribution.md)
and the desktop state, transition, verification and WebSocket router tests.

### Connect service selection

Settings → Remote access → Advanced settings is restricted to the local browser.
POST /api/connect-local/service takes a JSON origin (HTTPS authority only) or
null to restore the installation default. It changes this computer's service
preference without contacting the server. No remote, shared or agent entry
may change it. Unlink first and wait for revocation. A new link creates a new
device identity. Invalid requests and failed writes preserve the active address.
Read back via local status. See service-selection.test.ts and verify-settings-browser.ts.

### Conversation storage

Both the local and authenticated Connect entries use the host's transcript.
New ordinary tool calls show activity and retain a summary of the tool and
outcome. Their arguments and outputs cannot be expanded after completion.
Older records with details remain readable. Questions, approvals, decisions,
plans, answers and attachment references remain available within the original
workspace permissions. Active context usage is a live snapshot. The host saves
the latest snapshot at turn completion, interruption or a context boundary.
A process crash can lose pending activity and the latest uncommitted usage
snapshot. Usage accounting, provider session storage and workspace files are
independent. This policy does not erase tool content quoted in a reply.

## Codex source selection

Local owners and authenticated Connect host owners use GET /api/codex-sources
to inspect host-discovered launchers. POST accepts one host-issued selection ID.
The host checks origin, current selection, candidate identity and engine availability
before saving. Shared workspace sessions have no access. A different host's ID,
a stale candidate or a request with extra fields cannot set an executable.
Absolute custom paths, terminal setup and managed installation remain local only.
No action installs an update as a side effect of selecting a source.

Check both directions through the local server and Connect login, tunnel and
adapter. Pin remotely, reload locally, restore Automatic locally and reload
remotely. Check anonymous, wrong-origin, cross-host and stale choices, active
work and altered payloads. Failed changes must preserve the previous choice.

## Codex model refresh

Local and authenticated Connect owners can issue `settings.syncCodexModels`
on the host WebSocket. Workspace guests cannot refresh the catalog. The command
returns the host policy snapshot. Set `force: true` to bypass the daily cache
and retry delay. Concurrent calls share discovery. Failures preserve the saved
catalog. Advanced preview, selection and local file reload remain separate.

### Agent compatibility

Local and authenticated Connect clients use the existing conversation and
settings permissions. Codex effort choices come from the selected model's
validated catalog. Refresh retains new identifier-shaped values, including
those without a bundled label. Claude Fast is an optional preference for
models advertising support. Changing the default model clears it. Omitted
values leave the CLI configuration alone. Fast can incur extra charges.

Codex App Server prompts use the existing chat.respondTool scope. Concurrent
replies and expired IDs are rejected. A resolved request cancels its card.
Unsupported blocking methods receive errors. Additional permissions receive
an empty grant. MCP accepts only small choice forms with explicit submission.
URL, text and unsupported forms are declined. Goal changes during active
turns and Claude task events share transcript visibility with that chat.

### Windows upgrade storage

Windows desktop setup defaults to the current account and upgrades in place.
Only the authorized local About page can request a C: to D: profile move,
which requires separate confirmation in the desktop launcher. The original stays available for rollback
until the new service is verified. A changed original is retained. Missing
selected storage blocks startup. Test cancellation, occupied destinations,
copy failures, interrupted activation and rollback before distribution.

Network settings reuse the existing authorized settings commands on both
entries. Detection only updates a draft. Tests use the saved provider route.
A damaged saved Connect origin must never select the package fallback.

### Local storage maintenance

Settings → Advanced → Storage → Data location is restricted to a direct 127.0.0.1 browser on macOS
or Windows. POST /api/storage runs after normal authentication. The server
checks local ingress, same-origin browser metadata and the client socket's
browser process. Unsupported browsers, unverified peers, proxy headers,
remote owners, guests and delegated callers cannot inspect storage. A local
process name is a transport check, not an OS user authentication mechanism.

The profile action returns the active runtime path before any disk checks.
Windows checks migration eligibility separately in the background. Each
request, including move, verifies the current socket owner. Windows uses
the IPv4 owner PID table and process image name without starting PowerShell.
On Windows ARM64, the server uses System32 netstat and tasklist and verifies
the same socket owner again after the image lookup.
No PID or authorization result is cached across requests. The browser cannot
change backup policy, remove backups or packages, or trigger compression.
Existing backup consent is unchanged.

On managed desktop installations, an idle timer considers one transcript
per minute from the chat index after 30 days of inactivity. It skips
non-managed profiles, pending updates, incompatible previous runtimes
(before 0.8.10), low space, active tasks and changing files. Rewriting
uses verified lossless line encoding and atomic replacement. Workspace
files, attachments and backups are outside this operation. Opening a chat
through either browser entry restores packed records when space permits
and restarts the 30-day idle period without changing sidebar order.
Background reads do not reset it. Use 0.8.10
or newer to read optimized chats. Windows desktop installs on the default C: profile can request
a move to fixed NTFS D: via the native launcher.

Desktop upgrades check available space without changing backup preferences
or deleting snapshots during preflight. Previously authorized rotation retains two
verified recovery points and preserves unverified and pre-consent backups.
Maintenance requires the
worker lease and a consistent successful update journal. Unresolved recovery
and unrecognized installations may require manual repair. Check current disk
space again after maintenance.

The desktop installer replaces the managed controller and bundled Bun during an upgrade.
It shares the worker lease, request slot and recovery state with the controller.
On macOS, matching LaunchAgents can retain proxy variables and an existing
daily updater schedule. Explicit updates wake the updater immediately.
Unrecognized commands or service ownership changes block replacement.

### Output history

The workspace browser uses conversation access to show delivery sources.
Only the owner can remove a path from Outputs. File-only callers receive
available file entries without conversation titles, message IDs or source
history. Downloads always recheck current file access.

### 0.10 Preview 2
Ordinary text turns pass the received body through unchanged, including the
first turn without a workspace entry. The host does not append tool guides,
CLI paths, past grants or replies. MCP tool schemas remain available separately.
Selecting a target with the @ picker adds instructions for that turn alone.
Typing a name does not select a target. Existing grant checks still apply.
Owners can use `list_delegations` with `includeContext: true` to retrieve the
current selection or permitted recent replies. With a selected target, use
`get_task` for its individual results. The default list response is unchanged.
Scheduled runs send the saved task prompt verbatim. Schedule metadata stays
in the transcript and authorized tools remain available separately.
Task interpretations, file-source grants and attachments retain their
task-specific context.

New Conversation offers one optional action at a time. Setup is for empty
workspaces without an entry. Organize starts at five conversations. Dismissal
and the organize cooldown are local browser preferences.

On both local and Connect owner views, Workspace Actions offers Run Dreaming
as a one-time review using the normal quick command flow. It opens a conversation
and uses model quota when run. There is no recurring review setup in New
Conversation or Automations. The retired owner endpoint (schedules?dreaming=1)
returns HTTP 410 without reading conversation preferences or creating a chat.
Existing Dreaming automations remain manageable in Automations. Enabled
schedules continue using the saved prompt, timing and conversation. Paused
schedules stay paused. This change does not migrate plans or rewrite history.

The optional owner-run stdio MCP adapter takes a private Agent API v1 grant and
one workspace ID at startup. Both loopback and Connect use the same discovery,
submit, retry, recovery and task result routes. It restricts discovery and
submissions to that ID. Only issued or recovered task IDs are accepted.
No file browsing, conversation access, control or guest tools. This is a filter
for trusted clients, not a narrower host credential or filesystem sandbox.
Never share the backing grant. Revoke at the host to end API access.

In local and managed owner views, Connect Your Agent opens the linked portal’s
Agent access page to review the computer and workspace. Use OAuth with a compatible desktop client or download manual configuration.
The prompt requests discovery and explains how to wait for approved tasks.
Check the selected ID and reject missing or ambiguous matches. Membership alone
does not authorize external agents. No credentials are included in the link.

## PowerPoint preview

Only a caller authorized to read the preview target can fetch its bytes.
Local and Connect clients use the same existing content route. The client
lazy-loads the bundled renderer, passes the bytes to an opaque sandbox over
a private channel and blocks external resources. Slide navigation, zoom and
fullscreen stay local. Unsupported or malformed decks can be opened in the
original application or downloaded subject to existing permissions.

Binary Word uses the same local and Connect preview target grants and size limits.
Only authorized original bytes reach the browser. A bounded-time worker parses DOC
and a sandboxed frame displays sanitized markup. Unsupported documents can still
be opened locally or downloaded remotely. No conversion, editing or upload.

## Gemini CLI integration

The local owner enables or disables Gemini under `/api/addons` and can select
an executable under `/api/provider-setup/gemini/executable`. Remote mutation
is denied. The provider catalog exposes Gemini only while enabled and compatible.
Existing workspace and chat grants govern sending, stopping, reading and
responding to the current tool request through loopback and Connect. A reply
must match the active chat and pending tool ID. Revoked or stale replies grant
no access. The adapter provides no ACP client filesystem, terminal or MCP
servers. The CLI retains its own local tools and trust policy.

The local owner and authenticated Connect owner can request model discovery at
`POST /api/addons/gemini/models`. Concurrent requests share one isolated CLI
session. Shared workspace callers can read the published catalog through
`GET /api/providers` but cannot refresh it. A failed refresh preserves the
last successful list. The selected model must be available in the target
session before the prompt is sent.

Gemini receives uploaded media bytes over ACP. The host checks the current
project upload directory, file type, size and link status before reading.
Media is limited to 12 MiB combined per turn. Ordinary files keep the existing
workspace reference behavior. A missing ACP media capability fails the turn.

The host persists the Gemini session ID per chat. A reconnect reads StillOn
history without resending. Failed resume never starts a replacement session.
Cancel requests ACP cancellation before process cleanup. Retry only after the
prior process exits. See [setup and limits](provider-add-on-packages.md#gemini-cli-over-acp).

### Antigravity CLI preview

The local owner enables or disables `agy` and selects its executable. Local and
authenticated Connect owners may refresh the per-host catalog with
`POST /api/addons/agy/models`. Shared workspaces cannot refresh or manage the integration.
Concurrent refreshes share a probe and errors retain the previous catalog. Local and
Connect chats use the same ACP adapter, workspace upload checks, session IDs, effort
selection and single-use approvals. A missing model, failed resume or oversized
approval blocks the operation. Disabling preserves chat history. The adapter withholds
logout and does not manage the host account. Verify image turns and reload in both
directions, remote management denial, cancellation and disabled-provider rejection.

Both entries use the same host-only, read-only AGY session check for terminal
errors and missing completion signals. No database contents or paths are returned
by this check. Verify partial output survives a network failure, stopped turns
stay stopped, and recovery never replays commands or bypasses approval.

## Composer predictions (experimental)

Local and authenticated Connect owners can turn on **Settings → Agent Engines →
Codex → Composer predictions** for this computer. It defaults to off. Each
prediction uses a separate request with the conversation context and the
current thread's model. The client requests low reasoning effort where
supported. Generating a prediction may consume quota even if it is ignored.
Accepting a suggestion makes no additional request. For example, after
reviewing a document you might see a suggestion to turn its action items
into a checklist.

When a new Codex App Server reply finishes, the empty composer can show one
line of gray text without a button or shortcut label. Click or tap the text
to focus the empty editor. Press Tab on desktop or Space on a phone to accept.
A typed space only accepts a visible prediction in an empty composer. Pasted
spaces and IME composition do not accept suggestions.
Long suggestions are shortened on screen until accepted. Acceptance fills
the entire editable draft and leaves the caret at the end. Start typing
your own message or press Escape to dismiss. Only an explicit send starts
work. Attachments, existing drafts, pending messages and destination selection
take precedence.

The owner WebSocket must subscribe to the chat before calling
`codex.predictPrompt` with its `chatId` and latest successful `resultId`.
The host matches the result to a completed turn in a live App Server session.
It supplies a fixed prompt to experimental `thread/sample`. It shares one
attempt per turn across browsers and keeps the suggestion in memory only,
outside chat history and Connect operation receipts. An unsupported CLI,
invalid reply or a 25-second timeout leaves the composer empty. A new turn
or disabling predictions cancels pending sampling on a best-effort basis and
invalidates its result.

Verify local and Connect settings in both directions, one sample for two
readers, no automatic send, stale result rejection and local operation during a
gateway outage. A shared workspace visitor cannot enable or request predictions.
Exec, other providers, scheduled tasks, plan mode and automatic reviews do not
start predictions.

## Codex App Server follow-ups

In the local or Connect chat composer, **Steer** adds input to the active
Codex turn. **Queue** waits for a new turn. Set the default under Settings →
Keybindings → Codex follow-up behavior. With Enter to send, use Cmd/Ctrl+Enter
for the other action once. With Cmd/Ctrl+Enter to send, add Option/Alt.
The alternate shortcut in an empty editor promotes the first queued message.
Touch users can tap either action. Tab keeps its navigation behavior while a turn is running.

The browser uses `message.enqueue` with an explicit steering request or
`message.steer` on a queued ID. The host checks the active run and passes the
expected Codex turn ID. A turn change, compaction rejection or incompatible
model or permission choice can leave the message queued. Stop parks the queue.
When delivery is uncertain, inspect the conversation before removing the held
item and resending manually. Held items never drain automatically.

Authorized workspace chat users can edit or reorder pending Codex messages
through `message.updateQueued`. The host checks chat scope and rejects edits
to claimed messages, held messages, async answers and owner-granted items
from guests. These composer controls add no HTTP or delegation operations.
