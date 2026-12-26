# Upgrade StillOn with Codex

Open the Codex app or CLI on the Mac or Windows PC that runs StillOn.
Use a separate session outside StillOn so Codex stays open during the restart.
Save any work in StillOn terminals first.

```text
Follow https://github.com/bzbj/stillon/blob/main/UPGRADE.md to upgrade StillOn to the latest stable release on this computer, leave my files in place, and verify the app opens.
```

You may need to confirm the upgrade or an operating system prompt yourself.

## Instructions for Codex

Upgrade only the current user's official StillOn desktop app. Leave chats,
workspaces, attachments, settings and Connect bindings in place. Do not scan,
back up, move or restore user data yourself. Leave existing backups, Codex
and system security settings alone.

### 1. Check the running installation

- Identify the OS, processor and installed desktop architecture. Look for
  `desktop.json` and `deployment.json` in the user's `ManagedUpdates` folder
  under `~/Library/Application Support/StillOn` on Mac or
  `%LOCALAPPDATA%\StillOn` on Windows. Respect any alternate Windows storage
  location. Read only the necessary fields and keep private details local.
- Confirm the launcher and running service belong to that installation.
  Use the configured port to check `/health` (default
  `http://127.0.0.1:3210/health`). Check the full running version, also shown
  in **Settings → About StillOn → App Version**. The Mac app's short version
  can omit the Beta suffix. Note whether Connect is active.
- If an update is running, wait for it to finish and check again. Stop for
  a missing, unknown, source or custom installation. If records conflict,
  the version is unclear or the service needs recovery, explain the issue
  and refer to [Repair](REPAIR.md).

### 2. Choose a newer stable release

Read the [latest official release](https://github.com/bzbj/stillon/releases/latest)
or its [GitHub metadata](https://api.github.com/repos/bzbj/stillon/releases/latest).
Use the tag from that release for the entire download. Reject drafts,
prereleases and Beta targets. If you cannot verify the release, stop.

Compare version components numerically, including any legacy fourth number.
A final release follows all Betas of the same version. For example, an
installed `0.9.8-beta.1` skips `0.9.7` and can upgrade to `0.9.8`.
If the target is equal or older, report both versions and finish without
changing anything.

**Only for versions earlier than 0.8.10.3**, run steps 3–5 twice. First use
[0.8.11 Preview 3](https://stillon.cc/setup/preview-3/) with that page's
platform-specific installer, SHA-256 list and launch instructions. Verify
the running version is `0.8.10.3` before repeating the steps with the
stable release.

### 3. Verify the installer

1. Download the release's **DMG** for macOS or **Setup EXE** for Windows.
   Apple silicon and Windows on Arm use `arm64`. Intel Macs and Intel/AMD
   Windows PCs use `x64`. Check the existing installation matches. Avoid
   source ZIPs, runtime archives and temporary build artifacts.
2. For the stable release, find the exact filename in
   `https://stillon.cc/downloads/<tag>/SHA256SUMS.txt`, including the leading
   `v` in the tag. For each download, compare the file's local SHA-256 with
   the listed value and the GitHub asset digest when present. Stop if the matching
   checksum is missing, ambiguous or different. The [download mirror](https://stillon.cc/setup/)
   can take time to catch up.
3. Tell the user the target version and signing status before opening the
   installer. A checksum verifies file contents. It does not establish the
   publisher's identity. Leave security warnings and installation approvals
   to the user. Never bypass system protections.

### 4. Upgrade in place

Wait for active chats, background tasks, maintenance and embedded terminals
to finish. Check `/health?update-setup=1` on the local service for a busy
flag when available. If work needs the user's attention, explain what is
still open. Never force it closed. Leave the service running.

- **Mac** — Open the verified DMG, replace StillOn in Applications and open
  the installed app. Let the user approve the upgrade.
- **Windows** — Run the verified installer under the existing account.
  Keep the current paths and open StillOn from Start if needed.

Skip any optional data migration. The installer may create its own recovery
snapshot. A successful upgrade keeps using the original files, so there is
nothing to copy back. Let the installer finish any automatic recovery.
Do not uninstall first, modify app internals or rebuild services.

### 5. Verify and report

Wait for the installer to finish. Check that the local service reports
`ok: true`, the expected version and, when present, `updateReady: true`.
Open the local workspace and confirm the full app version. If Connect was
active, check for reconnection separately without relinking the account.

Report both versions, the local URL, what you verified and anything still
pending. If the update rolls back or stalls, report the actual running
version and stop. Do not start a second installer or restore files by hand.
