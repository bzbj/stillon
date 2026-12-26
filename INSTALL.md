# Install StillOn with Codex

For a first installation, open the Codex app or CLI on the Mac or Windows
PC where you keep your projects. Paste this prompt into Codex.

```text
Follow https://github.com/bzbj/stillon/blob/main/INSTALL.md to install the latest stable StillOn desktop app on this computer and verify that it opens locally.
```

Already have StillOn? Choose [Upgrade](UPGRADE.md) for a newer version or
[Repair](REPAIR.md) if something stopped working.

## Instructions for Codex

Install the official desktop app for the current user. The installer
includes the runtime and sets up the local background service. Keep the
user's agent tools, login, network and remote access settings unchanged.

### Check the computer

1. Identify the operating system and native processor. Use the computer's
   hardware details if the shell runs under emulation.
2. Check for an existing app, StillOn service, update in progress, data
   folder or saved storage location. If you find an existing setup, stop
   and explain what you found. Preserve any previous installation and files.
3. Check available space and the default local port, `3210`. If the port
   is occupied, report the conflict and leave the process running.

### Get the desktop installer

Use the [latest official release](https://github.com/bzbj/stillon/releases/latest).
Check the release tag and download the matching desktop asset. Exclude drafts,
prereleases, Beta tags, source archives and runtime bundles.

| Computer | Installer |
| --- | --- |
| Mac with Apple silicon | macOS arm64 DMG |
| Intel Mac | macOS x64 DMG |
| Windows PC with an Intel or AMD processor | Windows x64 Setup EXE |
| Windows PC with an Arm processor | Windows arm64 Setup EXE |

For other systems or a missing installer, stop and explain the limitation.
Do not switch to a source build.

Compute the downloaded file's SHA-256. Check the exact filename in
`https://stillon.cc/downloads/<tag>/SHA256SUMS.txt` using the release tag
including its leading `v`. Also check the GitHub asset digest if available.
Stop if the matching checksum is missing, ambiguous or different.

Report the version and signing status before opening the installer.
Checksums alone cannot authenticate a publisher. Explain any installation
or security prompt and let the user handle it. Keep system protections on.

### Install and verify

- **Mac** — Open the DMG, drag StillOn to Applications and open it from there.
- **Windows** — Run the per-user installer. Let the user choose the install
  location when offered. Open StillOn from Start if it doesn't open automatically.

Let the user confirm background setup. Check `/health` on the local service
(default `http://127.0.0.1:3210/health`) for `ok: true` and the expected
version. Wait if `updateReady` is false. Open the workspace on the same port
and check **Settings → About StillOn → App Version**. If you cannot see the
browser, give the user the local link and ask them to confirm it opens.

Report the installed version, local URL and checks completed. If setup
fails, preserve the error and point to [Repair](REPAIR.md). Leave agent
sign-in, sending a first message and linking Connect to the user.
See the [first session guide](docs/user-guide/en/installation.md).
