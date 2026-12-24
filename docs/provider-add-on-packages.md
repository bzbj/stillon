# Bundled optional integrations

Status: development preview. Production installations have not been upgraded.
StillOn ships the DeepSeek Harness, Gemini CLI and Antigravity CLI adapters, disabled by
default. This replaces the earlier user-installed add-on proposal. The CodeBuddy
CLI adapter that previously shipped beside it has been removed.
The internal add-on protocol and isolated adapter modules remain in use.

## User experience

- Codex and Claude Code retain their built-in setup and chat behavior.
- **Settings -> Integrations** lists DeepSeek Harness, Gemini CLI and Antigravity CLI
  with separate preview switches.
- New installations start with the integration disabled. Only enabled,
  compatible integrations appear in Providers and new-chat menus.
- Enabling shows the local CLI check and a link directly to that provider's
  configuration. Missing CLI, missing authentication and protocol incompatibility
  remain distinct states; enabling an adapter is not proof of authentication.
- Disabled adapters do not launch a process or probe the vendor CLI. Active
  checks/chats must finish before disabling. The settings page refreshes busy
  state after CLI checks and while open.
- Disabling keeps model choices, native credentials, chat history and vendor
  session IDs. Existing chats remain readable and explain how to re-enable their
  integration; they never silently switch to another provider.
- Existing `/settings/addons` links and remembered navigation still open the
  Integrations page. Ordinary users no longer import, uninstall or roll back
  individual package files.

Only the StillOn adapter is included. Users install and update the public
vendor CLI and manage native login separately. No DeepSeek Harness, vendor
desktop app or matching vendor SDK/runtime is embedded.

## Build and runtime boundary

`bun run build` builds the adapter and both browser clients. `bun run dev` and
`bun run dev:server` prepare adapters before starting development servers.
`bun scripts/build-desktop.ts` builds fresh adapters directly into the staged
desktop payload before sealing its runtime manifest and archive.

```text
<runtime>/dist/integrations/deepseek.stillon-addon
<runtime>/dist/integrations/gemini.stillon-addon
<runtime>/dist/integrations/agy.stillon-addon
<data-root>/addons/<provider>/<version>/manifest.json
<data-root>/addons/<provider>/<version>/adapter.js
<data-root>/addons/<provider>/models.json
<data-root>/addons/installed.json
```

The JSON envelope contains a validated manifest and prebundled adapter code with
a SHA-256 digest. The desktop runtime manifest additionally seals those files.
Source-only `addons/` and developer `dist/addons/` outputs remain excluded from
the desktop payload. The normal package file list includes `dist/integrations/`.
End users need no build tools, Node installation or separate adapter download.

At startup, the host validates and caches its bundled immutable adapters without
launching them. New records get `enabled: false`. Existing records keep their
enabled flag and saved model policy, including migration from earlier imported
preview packages. The active StillOn runtime selects the adapter version: app
updates and rollback select their respective bundled versions. Package caches
are retained, and unchanged startup does not rewrite the registry.

An unreadable/corrupt bundle is unavailable, preserving user preferences and
leaving the other providers usable. A corrupt registry is preserved and requires
recovery; it is never silently replaced. Unknown platforms fail with an explicit compatibility message. Installed CLI
versions are not allowlisted; SDK operations determine protocol compatibility. Bundled adapters cannot be replaced,
removed or independently rolled back through the old package-management API.
Its standalone installation path remains for development protocol fixtures.

The host owns each adapter process and launches it with the bundled Bun runtime.
Versioned stdio messages cover status, start/resume, transcript events, questions,
permissions and Stop. Host/Connect/updater credentials are stripped from the
adapter environment. The selected workspace is passed as the vendor CLI cwd.
Process isolation contains crashes; it is not an operating-system sandbox.

## Gemini CLI over ACP

1. Install [Gemini CLI](https://geminicli.com/docs/get-started/installation/)
   on the agent computer. Run `gemini` in a terminal to sign in and confirm
   workspace trust. Keep credentials in the CLI.
2. Open **Settings → Advanced → Integrations** locally and enable Gemini CLI.
   If discovery fails, select the installed executable. Ready indicates that
   the executable reports a version. Opening the model menu or sending a prompt checks account access.
3. Choose **Gemini CLI** in a new chat. Open the model menu to discover
   models or choose **Refresh models** to bypass the 15-minute cache.
   Select a model before sending, including between turns in an existing chat.
   **CLI default** delegates selection to Gemini. Set a preferred model under
   **Settings → Agent Engines → Gemini CLI**.
4. Attach images, audio, PDFs or short videos with the file picker. Paste
   images directly into the composer. The combined media limit is 12 MiB per
   prompt. Supported formats include PNG, JPEG, WebP, MP3, WAV, PDF, MP4 and
   WebM. Availability depends on the CLI capabilities and selected model.

The adapter launches [ACP mode](https://geminicli.com/docs/cli/acp-mode/)
in the workspace with default approval policy. Standard CLI tools may run
without a prompt. When the CLI requests permission, choose Deny or Allow
once. StillOn offers no permanent approval or full-access mode for Gemini.

The adapter starts a process on demand for each turn. This adds CLI startup
time but keeps idle workspaces free of agent processes. StillOn stores the
session ID with the chat and loads it for each subsequent turn. If loading
fails, check the original workspace, CLI history and sign-in before retrying.
Start a separate chat if the CLI history is gone. Disabling preserves history.
A failed refresh keeps the last successful list. If the selected model is absent
from a live session, refresh and pick another model. No prompt is submitted to
a fallback model. Session forks and CLI updates are outside this preview.

## DeepSeek models and credentials

DeepSeek's adapter supports native provider configuration, endpoint model
discovery and saved enabled-model policies. It calls the installed Harness's
public `dsh --profile sdk --patch` extension mechanism; it never imports private
desktop internals. Native credentials are write-only in settings and remain in
the vendor credential store. Model policies are independent of adapter versions.
See [DeepSeek setup](../addons/deepseek/README.md) and the
[protocol notes](deepseek-local-harness.md).

Preview targets are **Windows x64 / ARM64 and macOS Intel / Apple Silicon**. DeepSeek uses
**dsh 0.2.1-rc.5 on Windows**, **0.2.2-rc.1 on Mac** in reproducible CI fixtures;
these versions do not restrict runtime CLI discovery.
Shipping the adapter does not establish compatibility
with other vendor versions or platforms.

## Access and qualification

Toggle and native configuration writes remain local-owner operations with exact
origin checks. Remote clients consume the enabled provider catalog and use chats
under existing account and workspace permissions. Shared/invited workspaces do
not gain host-wide integration management. Remote configuration is a product gap.

Relevant verification commands:

```sh
bun run check
bun run audit
bun test src/server/provider-addons.test.ts src/server/provider-addon-windows.test.ts
bun scripts/verify-deepseek-models.ts --run
bun scripts/verify-macos-integrations.ts --run
bun scripts/verify-provider-cli-windows.ts --run
bun scripts/build-desktop.ts --runtime-only
bun scripts/verify-bundled-integrations.ts
```

Process-backed tests cover disabled startup, independent owner-only toggles,
active-turn protection, imported-preview migration, app update/rollback with
retained models and sessions, corrupt bundle/registry behavior and platform gates.
The opt-in BYOK test uses real public dsh with an isolated native home, a synthetic
key and a loopback model endpoint. Packaged-runtime verification extracts the
actual archive and uses embedded Bun with an isolated home and data directory;
it never installs a service or touches the production port.

Native installer replacement/upgrade, real authenticated managed Connect,
and other platforms still need acceptance.
On Windows ARM64, the StillOn host and the vendor CLI can use different CPU
architectures. A public CLI launched by x64 Node uses Windows emulation and
requires x64 native dependencies. Install it with the Node/npm runtime that will
launch it; do not omit vendor native optional dependencies or select them solely
from the architecture of StillOn's Bun runtime. StillOn does not install or
replace the vendor runtime.

Windows ARM64 regression checks use the native Bun host and the unmodified bundled
packages, including their version handshake. Public Windows `.cmd` launcher checks
round-trip Unicode text and a workspace path with spaces. The opt-in Windows CLI
check initializes the supported dsh version in an isolated home and confirms
shutdown; it sends no model request and does not establish authenticated inference.

The development preview is not a qualified release.

### Local verification record

- Type checking, both client builds, bundled adapter builds and dependency audit
  passed. Focused coverage totals 199 passing tests and one POSIX-only skip across
  12 files. An old error-message assertion was updated and its seven-test suite
  rerun successfully.
- Browser checks passed for first-run disabled switches, chat-menu filtering,
  independent enable/disable and reload, native CLI detection, direct provider
  configuration links, model-list save and preservation after re-enabling, and
  write-only key fields. CLI-check completion refreshes the switch's busy state.
- Real public dsh passed the bundled-adapter BYOK flow through the coordinator
  using an isolated native home, synthetic credential and loopback model server.
- A Windows x64 runtime archive was built and extracted into an isolated profile.
  Its embedded Bun started the packaged server with a clean PATH, served the
  settings shell and verified both bundled defaults, owner toggles and restart
  persistence. Initial execution directly from build staging failed reading a
  dependency with EPERM; the actual extracted distribution passed. No system
  security setting or installed service was changed.
- This verifies runtime assembly and isolated startup, not native installer
  replacement, a production service upgrade or managed Connect acceptance.

## Antigravity CLI over ACP (Preview)

Install [Antigravity CLI](https://antigravity.google/docs/cli/acp/) on the agent computer.
Run `agy` there to sign in. In **Settings → Advanced → Integrations**, enable
**Antigravity CLI**. Select the executable locally if it is outside the service PATH.
Start a new chat, choose Antigravity CLI and open the model menu to discover models.
Refresh after changing the CLI or account. Level variants appear as reasoning options.
For a family without a base model the menu identifies its first advertised level as the default.

StillOn starts `agy acp` on demand. Use trusted workspaces. Local CLI policies
apply and some operations can run without prompting. Permission cards retain request
details in history. Sign out in the terminal, as this affects all local AGY chats.
No vendor binary or credentials are included. Images and other supported attachments
share the 12 MiB media limit per prompt. Availability depends on the CLI and model.
The adapter handles foreground turns only. Persistent background workers and account
switching are outside this preview.

The model family and effort mapping adapts [Orca](https://github.com/stablyai/orca/tree/61fc1ac5548d44b51599ea4b9fdf559e1d468b9d)
under the [MIT license](../public/orca-license.txt).

For both local and Connect chats, the adapter checks the current session's native
SQLite trajectory under `GEMINI_HOME/antigravity-acp/conversations` (default profile
`~/.gemini`) in read-only mode. A new terminal error overrides an ACP success.
If the CLI stops after reporting usage, StillOn waits 10 seconds and checks for
a matching completed reply without tool calls. New output cancels this check.
Pending permissions and active tools suspend the inactivity timeout. After 15
minutes without progress on an otherwise idle turn, StillOn reports unconfirmed
completion and closes the turn process. It never automatically resends the prompt.
Check files and command results before retrying. If the native log is missing or
unrecognized, normal ACP results still apply and silence alone cannot prove success.
