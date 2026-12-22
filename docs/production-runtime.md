# Production runtime installs

Keep a production runtime separate from the checkout where you develop
StillOn. The runtime owns the deployed code, build artifacts, service
configuration, and logs; your development checkout remains safe to edit.

## Install a pinned runtime

Choose a revision or release tag, then prepare a dedicated directory. Do not
point a background service at a development checkout.

```bash
export RUNTIME_ROOT="$HOME/.local/share/stillon/releases/2026-07-12"
git clone https://github.com/bzbj/stillon.git "$RUNTIME_ROOT"
git -C "$RUNTIME_ROOT" checkout <revision-or-tag>
cd "$RUNTIME_ROOT"
bun install --frozen-lockfile
bun run build
```

Create a service environment file outside both the runtime and source
checkout. It is the appropriate place for explicit StillOn configuration and
agent egress settings, such as a machine label or local proxy. It is not a
copy of the shell environment that happened to run `service install`.

```bash
mkdir -p "$HOME/.config/stillon"
${EDITOR:-vi} "$HOME/.config/stillon/production.env"
```

For example:

```dotenv
STILLON_MACHINE_NAME=Office Mac
# Optional: pin one Claude Code installation across StillOn features.
CLAUDE_EXECUTABLE=/absolute/path/to/claude
```

`CLAUDE_EXECUTABLE` is optional. Set it when StillOn should use a specific
Claude Code installation for both conversations and CLI-based account or usage
checks; a leading `~` is expanded to the service account's home directory. If
it is unset, StillOn uses `claude` from the service PATH (`claude.cmd` on
Windows). Without either, a source runtime uses the Agent SDK's own native
binary from `node_modules`.

Desktop packages omit that ~200 MB binary. Their sealed
`runtime/claude-component.json` records the exact npm package and lockfile
integrity. The first Claude conversation that needs it downloads the package
once from the npm registry, verifies it, and caches the binary under
`StillOn/Components/claude-code` (in `~/Library/Application Support` on macOS,
`%LOCALAPPDATA%` on Windows). Set `STILLON_NPM_REGISTRY` or `npm_config_registry`
to an HTTPS mirror if needed; the integrity check still applies. Background
model discovery, usage checks and quick responses use an existing copy, but
never start this download.

Install the native service by invoking the entrypoint in this runtime:

```bash
"$RUNTIME_ROOT/bin/stillon" service install \
  --port 3210 \
  --trust-proxy \
  --env-file "$HOME/.config/stillon/production.env"
```

The installation records the runtime root as the service working directory.
It also loads the given environment file through Bun before StillOn begins, so
it does not accidentally inherit a `.env` file from an unrelated checkout.
Ensure the service PATH includes the command-line agents you intend StillOn to
run (for example `codex`, `claude`, and `opencode`) unless their executable is
configured explicitly, as with `CLAUDE_EXECUTABLE` above.

### Windows persistent startup

On Windows, first build the selected runtime and verify it in the foreground.
Then install the per-user background task directly from that runtime without a
global command installation:

```powershell
$RuntimeRoot = "C:\path\to\stillon-runtime"
$EnvironmentFile = "C:\path\to\stillon.env"

bun "$RuntimeRoot\bin\stillon" service install `
  --port 3210 `
  --env-file $EnvironmentFile
bun "$RuntimeRoot\bin\stillon" service status
Invoke-RestMethod http://127.0.0.1:3210/health
```

The command creates the per-user Task Scheduler task `\StillOn`. It runs with
an interactive user token, so it starts after that user signs in, not before
login. Its action uses `conhost.exe --headless` to host a generated PowerShell
watchdog without displaying a PowerShell or Windows Terminal window.

The watchdog restarts Bun/StillOn indefinitely after an exit, waiting 5, 10,
20, 40, and 60 seconds and then continuing every 60 seconds. If a run lasts at
least five minutes, the next failure starts again at the five-second delay.
Task Scheduler's own one-minute, five-attempt failure policy remains as an
outer fallback when the task action itself is reported failed. Other task
settings prevent duplicate starts, start a missed task when available, and
remove the execution time limit.

The task remains pinned to `$RuntimeRoot`. Install from a newly built runtime
to update, or rerun the same command from a known-good runtime to roll back.
Use `service logs` to inspect server and watchdog logs under
`%LOCALAPPDATA%\StillOn\`, and `service uninstall` to stop and remove the task.

Keep the service on loopback when an independently managed proxy or tunnel
runs on the same machine. See [External ingress](external-ingress.md) for the
required `Host`, forwarding, and WebSocket contract; StillOn does not create
or configure the external entrypoint.

## Agent egress: system VPN and local proxy

This section concerns **outbound** connectivity from StillOn's Codex and
Claude Code processes to their providers. It does not expose StillOn to a
phone or browser; that remains the separate [external-ingress](external-ingress.md)
contract.

If an already connected system VPN supplies the required network route, no
StillOn setting is needed: the background service uses the operating system's
network stack. StillOn does not start, reconnect, or monitor a VPN.

If the machine instead needs a local HTTP or SOCKS proxy, put the proxy
variables in the dedicated service environment file. For example, for an HTTP
CONNECT proxy:

```dotenv
HTTP_PROXY=http://127.0.0.1:7890
HTTPS_PROXY=http://127.0.0.1:7890
NO_PROXY=localhost,127.0.0.1,::1
```

For a SOCKS proxy, use `ALL_PROXY` only when the selected CLI and proxy support
that URI scheme, for example:

```dotenv
ALL_PROXY=socks5://127.0.0.1:1080
NO_PROXY=localhost,127.0.0.1,::1
```

`stillon service install --env-file <absolute-path>` validates that file and
records its absolute path in the native service invocation. On every service
start Bun loads it before StillOn begins, and StillOn passes the resulting
environment to Codex and Claude Code. It deliberately does **not** persist the
entire environment of the shell that performed the installation.

Use a file readable only by the account that runs the service, especially if a
proxy URL includes credentials. After editing it, rerun the same `service
install --env-file …` command to restart the service with the new settings.

### Codex connection method

In **Settings → Advanced → Network & Proxy → Codex connection**, choose **HTTPS only** when Codex
repeatedly reconnects over WebSocket. **Automatic (Codex default)** preserves
the user's normal Codex configuration.

The preference is stored in StillOn's settings. StillOn passes command-line
configuration overrides only to the Codex processes it starts, including chat
and background Codex requests. It never edits `~/.codex/config.toml`, changes
other Codex clients or modifies Claude's connection. Existing custom provider
endpoints and authentication are preserved. For the built-in OpenAI provider,
a process-local provider alias disables WebSocket while keeping ChatGPT versus
API-key endpoint selection.

Save the setting from either the local or authenticated Connect entry. It applies
to the next turn; current work continues. An idle App Server session is recreated
when its connection method changes, preserving its thread. Switching back to
Automatic removes StillOn's override; a user-wide HTTPS preference, if configured
separately, still applies.

### Idle Codex App Servers

Each Codex chat on the App Server transport runs its own `codex app-server`
process tree (the npm launcher, the native Codex process, its helpers and the
configured MCP servers). StillOn stops a chat's tree after 10 minutes without a
turn or output, and also stops the least recently used idle trees beyond four.
The next message starts a new server and resumes the same thread, which adds a
short startup delay to that turn. A tree is kept while a turn is running, a
request is pending, or its thread has not been persisted yet (no turn has
started). It is also kept while a process that a command or hook started is
still running, such as a dev server or background terminal; MCP servers started
with the session do not count. Without a readable process table, nothing is
stopped.

## Verify, update, and roll back

Check the native service and local health endpoint after each deployment:

```bash
"$RUNTIME_ROOT/bin/stillon" service status
curl --fail http://127.0.0.1:3210/health
```

Opt-in managed source updates are available for recorded native macOS and
Windows installations, including x64 and arm64 Bun. See
[Managed source updates](managed-updates.md) for one-time setup, Changelog
actions, customization preservation and independent rollback. Unknown/custom
launchers continue using the manual workflow below.

For a manual update of a native service, create and build a new release directory,
verify it manually on an unused local port, then run `service install` from its `bin/stillon`
entrypoint. The per-user service is replaced with the new runtime.
**Settings → Changelog** can also generate a source-upgrade prompt for Codex
or Claude Code when managed updates are unavailable. **Generate upgrade prompt**
returns a local template using the running server's version, platform, runtime
and data directories, and listening address. It does not invoke a model, inspect
the deployment, or change the installation, and needs no provider credentials.
The agent receiving the copied prompt verifies the actual installation and
target-version documentation before selecting update, build, restart, health
check, and rollback commands. This applies to macOS and Windows, including
custom launchers: preserve the existing startup mechanism instead of assuming
that reinstalling the native service is appropriate.

To roll back, reinstall the service from the known-good release directory:

```bash
"$KNOWN_GOOD_RUNTIME/bin/stillon" service install \
  --port 3210 \
  --env-file "$HOME/.config/stillon/production.env"
```

The user data directory (`~/.stillon/`) is deliberately outside every
runtime release directory, so upgrades and rollbacks retain the same history.
StillOn can migrate a prior `~/.kanna/` data root on first launch, but it never
uses Kanna's command or environment variables after the data migration.
