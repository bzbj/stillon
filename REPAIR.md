# Repair StillOn with Codex

On the computer that runs StillOn, open the Codex app or CLI outside
StillOn. You can use this prompt even if the workspace won't open.

```text
Follow https://github.com/bzbj/stillon/blob/main/REPAIR.md to diagnose and repair StillOn on this computer without upgrading it or deleting my data.
```

If you have an error message, include its wording. Omit passwords, codes,
account details and private content.

## Instructions for Codex

Start with read-only checks. Work on the current user's official desktop
installation only. Keep the installed version, data, backups, settings,
agent tools and Connect binding intact. If this is a source installation,
a custom service or an unknown setup, stop after identifying it.

### Locate the problem

1. Identify the OS, installed launcher and running version. Check the
   configured loopback port (default `3210`) and confirm the listener
   belongs to StillOn. If another program owns the port, leave it running.
2. Check `http://127.0.0.1:3210/health` using the actual port. Look for
   `ok: true` and the running version. An explicit `updateReady: false`
   means the service is still waiting for the update to finish.
3. Check the installer window and recent status before taking action.
   Look for `desktop.json`, `deployment.json` and, if present,
   `desktop-transition.json` in the active `ManagedUpdates` directory.
   Read only the fields needed to check the version, port and progress.

| System | Where to look |
| --- | --- |
| macOS | `~/Library/Application Support/StillOn/ManagedUpdates` |
| Windows | Usually `%LOCALAPPDATA%\StillOn\ManagedUpdates`. The launcher log is at `%LOCALAPPDATA%\StillOn\launcher.log`. |

On Windows, respect existing `.stillon-location` and `.stillon-data-location`
records. If the selected drive is missing, ask the user to reconnect it
with its original drive letter. Do not create a replacement profile.

### Apply the smallest fix that fits

| Finding | Action |
| --- | --- |
| The service is healthy but the tab is missing or stale | Open the local URL in a new tab. Keep any tab with a draft open. |
| The service is stopped, the installed version matches and the port is free | Open the installed app once from Applications or Start. Let its launcher start the service. |
| Setup, upgrade or rollback is in progress | Wait and check the same operation again. A closed window or timeout alone does not mean it failed. |
| A previous installation was interrupted | Check the recorded version and recovery state. If no worker is active and recovery keeps the same version, reopen the installed launcher once. Leave any approval to the user. Stop if the version could change or records conflict. |
| Local access works but Connect is offline | Check **Settings → Remote access**. Allow time to reconnect. If StillOn reports a missing helper, show the user **Repair Connect component**. Keep their account linked. |
| StillOn says it is using temporary defaults | Settings changes are paused to protect the original `settings.json`. Report the warning without displaying the contents of the file. Leave the file in place. Let the user decide whether to repair it or rename it to start fresh. |
| The workspace opens but the agent won't reply | Check the selected engine's status in **Settings → Agent Engines**. Report any sign-in or availability issue without changing providers or sending a message. |

If a fix would interrupt active work, change permissions or require a
reinstall, stop and explain the next step. Never delete locks or backups,
kill processes, reset the profile, edit service registrations, disable
security controls or force a rollback.

### Check the result

Repeat the local health and workspace checks. Confirm the original symptom
is gone if possible. Report the running version, what you changed, what
works locally and what still needs attention. Keep logs local and summarize
only the relevant error. Never paste credentials, private file contents,
full logs or session identifiers into the conversation.
