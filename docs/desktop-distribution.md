# Desktop distribution and customization

## Product contract

StillOn ships four native runtime variants: macOS Intel (x64), macOS Apple Silicon
(arm64), Windows x64, and Windows ARM64 (including ARM Surface devices). Each
contains Bun, server dependencies, both built web clients, and the service
controller. An ordinary install or update never invokes Git, a package manager, or a
frontend build on the user's machine. Provider CLIs and their authentication remain
external prerequisites.

macOS uses a DMG containing StillOn.app; Windows uses a per-user EXE installer.
The desktop launcher opens the browser workspace and installs the native per-user
service on first launch. The controller lives outside the app payload so replacing a
runtime cannot terminate its own transaction. The installer verifies the package,
stages the program in a separate directory, tests startup and checks for active
work before switching. Compatible upgrades keep the profile in place. Migrations
that cannot establish compatibility retain verified snapshot recovery.

## Ownership of files

- Installed application: immutable vendor payload; never a place for personal CSS,
  settings, keys, or chat history.
- ManagedUpdates: controller, versioned runtime payloads, journals, rollback data.
- Transport/frp: independently downloaded, immutable Connect helpers shared by
  runtime versions; kept outside ManagedUpdates and user-data rollback snapshots.
- User data root (`~/.stillon`): history, settings, themes, skins, UI preferences.
  Installation and uninstallation preserve it; transactional rollback restores a
  matched snapshot only before allowing new user work.
- Project workspaces and provider data: outside the installer/update boundary.

## Customization

Settings → Preferences implements theme palettes and editable colors, fonts, size,
corners, density, panel style, sidebar width, conversation width and local image
backgrounds. Drafts preview before applying and revert after 60 seconds, on cancel
or when leaving the page. Applied settings synchronize through the existing
settings channel and survive refresh. Restore defaults remains available in safe
mode at `/settings/appearance?safe-mode=1`.

Preferences are stored in `.stillon/data/settings.json`. Images and portable skin
packages are stored under `.stillon/data/customizations/appearance/`, outside the
immutable runtime. Install/update/uninstall preserve that user data; rollback
restores originals and quarantines failed-version changes.

The data-only theme/UI API is version 1. Skin files are bounded JSON containing
validated preferences and an optional embedded PNG/JPEG/WebP background, with no
external asset paths or executable hooks. Unsupported API versions are retained
on disk without changing the active appearance. See [appearance API and recovery](appearance.md)
for schema, public component hooks and import/export instructions.

Primitive palette values map to semantic CSS variables, then stable component
aliases for sidebar, conversation and composer. Arbitrary component behavior and
executable extension APIs remain future product work. Pet development is paused
and is excluded from this implementation.

## Acceptance

- Fresh installations run without Git/Bun/npm in PATH; package architecture is
  checked, including actual ARM64 Bun execution on Windows ARM.
- No source build on install/update; prepared bundles reused after configuration
  and runtime checks.
- Failed downloads, wrong architecture, bad digest, altered payload, active work,
  interrupted worker and failed app health produce a recoverable result.
- Settings and sample custom theme/skin files survive successful update byte for
  byte; failed-version modifications quarantined and originals restored.
- Native install, start, restart, upgrade and uninstall tested on each runner.
  Physical Surface, Gatekeeper/notarization and interactive install UX have
  separate acceptance evidence.
- Beta release installers are deliberately unsigned and labelled in filenames and
  release notes. Platform signing remains optional; signing secrets are never committed.

## Install, update and uninstall

On macOS, download the DMG for Intel or Apple Silicon, drag StillOn to Applications,
and open it. Confirm first-time background setup. To remove background services,
hold Option while opening StillOn and choose Remove background services, then
remove the app from Applications.

On Windows, use the x64 EXE for Intel/AMD PCs or the ARM64 EXE for Windows on Arm.
The installer is per-user and adds a Start menu entry. First launch confirms the
background service. Windows Settings -> Apps -> StillOn -> Uninstall stops the
owned services before removing the desktop files. Active agent/terminal work must
finish first. User data is preserved on both platforms.

The browser checks GitHub release metadata when the workspace opens and daily
while visible. If a newer stable release is available, the sidebar notice opens
**Settings → About StillOn**. Choose **Copy upgrade prompt** and paste it into
a separate Codex session outside StillOn on the computer hosting the workspace.
With Connect, that computer may be different from the one running the browser.
If copying fails, select the displayed [upgrade prompt](../UPGRADE.md) manually.

**Download installer** always opens [the official download page](https://stillon.cc/setup/)
for manual installation on the host. Full notes load on request. The web app
never downloads desktop installers or schedules installations.

For a Beta, use its installer directly. The sequence for one release is
`0.9.8-beta.1`, `0.9.8-beta.2`, then `0.9.8`. The final release upgrades
any Beta of that version. A Beta cannot replace the same final release.
The macOS short version uses the three numeric components. Check the full
version in StillOn or in the installer filename to identify the Beta.

If the installed desktop version is older than 0.8.10.3, install and open
[0.8.11 Preview 3](https://stillon.cc/setup/preview-3/) once before using the
current installer. Pending recovery takes precedence over starting a new
upgrade. Package installations never replay source patches.

A recorded, healthy managed source installation can migrate once: open the app
and confirm **Migrate to installer version**. Finish agent tasks and close embedded
terminals first. Chats, appearance assets, provider/Connect data and service
options including the environment file are retained. Source edits remain in the
previous runtime; the confirmation explains they are not applied to package code.
Runtime-local data, unknown/custom services and changed registrations still require
review. Managed migration and package upgrades use prebuilt artifacts.

A source service with a saved native registration but without a managed
deployment needs a distinct first step. Only confirm a trusted checkout.
The installer checks its service fingerprint, home, CLI layout, fixed port
and version, then uses the existing managed setup rehearsal (requires Git,
Bun, a matching tag and network access). A failed rehearsal or modified
service blocks handover. Once adopted, it uses the managed migration above.
If migration then stops, the old source may already be under managed control.

Reopening a partially staged first install checks its version even if the
controller has not been created yet. If you approve a newer installer, it
finishes setup and then switches to that package. The launcher waits for the
verified workspace to accept work before opening the browser.

On a fresh setup, the installer tests the actual loopback port and backs up
one existing default profile under ManagedUpdates/profile-backups with a
verified manifest. Ambiguous profiles and unsupported files block setup.
Close manually launched servers and custom supervisors first. External
workspace files are not part of this backup.

An identical Windows setup in the default per-user location can hand off to
the existing launcher. The launcher checks the runtime and service identity.
A verified stopped service can be started again without replacing its registration.
This never stops a port owner. Missing records, paused updates, changed service
fingerprints and unknown listeners require review, not a forced reinstall.

The native installer stages program files while the old application runs.
Its recovery worker shares the update lease with the controller. When the
verified controller, Bun, service registration and platform helper match, the
controller stays running. Otherwise the worker journals and replaces the
service components. It preserves the previous program and restores the
recorded registration if the switch fails. The prior source checkout stays
available after migration. Future updates use the package channel.

### Profile compatibility and recovery

The installer decides whether to reuse the profile from the two verified
program inventories before inspecting user data. A program-only upgrade
requires a newer build, matching platform, architecture, Bun version, lockfile,
entry points and Connect configuration, and a compatible
`runtime/profile-contract.json`. Changes to prompts, model transports and the
web interface alone do not trigger a backup. Both programs still undergo
full file verification.

Track new profile writers in [profile-contract.ts](../src/server/distribution/profile-contract.ts).
Changes to startup or storage code require explicit review. The 0.9.8 review
covers the 0.9.6 and 0.9.7 desktop writers and macOS 0.9.8 Beta 1. Their
successors add optional fields, tables and nullable columns. Older clients can
still read and append using the original columns. The check compares the
ordered list of paths and both sets of file hashes as a unit. Check LF and
CRLF inputs separately. If the old program cannot safely read and append,
change the format contract and keep snapshot recovery. Test upgrades and
rollback with conversations, settings, SQLite records and attachments.

For a release expected to keep data in place, run `bun scripts/verify-desktop.ts`
with `STILLON_EXPECT_PROFILE_REUSE_FROM` set to the previous release's extracted
payload directory. Use the matching OS, architecture and deployment settings.
The verifier checks both inventories and records the build IDs and eligibility
in `profileReuse`. It fails if those packages would require migration. Repeat
for each expected starting version using the final integrated build. A clean
package pair still needs a native rehearsal with an installed service.

A compatible switch neither walks nor copies the live profile for installation.
The worker first rehearses on a private port. It then tests the registered
controller on the real port using a disposable home. Only after recording
acceptance can the new service open the existing profile. It keeps requests,
Connect and scheduled work gated until the stable instance, page and assets
pass verification and the transaction commits. The service resumes normal
application writes afterwards. A failed compatible switch restores the program
selection and service records without replacing user files or rotating backups.
Source adoption, unknown data formats and explicit storage moves keep their
separate migration protections.

A second launch joins the current operation and checks the requested build
again after it finishes. The desktop worker archives a superseded download only
when the current program and pre-switch records agree. It checks the lease and
owning process before moving a stale lock aside. A lost worker can receive one
wake for that transaction. An explicit retry is required after a failed restore.
The installer preserves conflicting recovery records and custom services.
Never remove lock files or terminate arbitrary Bun or PowerShell processes as
a routine installation step.

Opening a newer downloaded app asks to upgrade the managed runtime, not just its
launcher. The same version opens the existing workspace; an older installed launcher opens the current workspace and refuses an explicit
downgrade. Closing the initiating launcher does not stop recovery.
The embedded CLI exposes `desktop --migrate` and `desktop --update` for these
explicit operations; existing pending transactions resume rather than duplicate.

The launcher shows the current transaction's stage. Confirmed desktop upgrades
wait up to ten minutes for chats showing a spinner or maintenance. Save any
terminal work first. The switch can close embedded terminals and interrupt
background work. Choose **Install later** during the wait to keep the current
program running. A late request cannot cancel a switch already in progress.

The foreground wait for a desktop transaction can last up to 15 minutes.
Reopen the launcher to check an unfinished installation. For a port conflict,
check the other application using that port. For denied task access, check
permissions under the signed-in account. The controller pauses automatic
restarts after a permanent error or three short retries. Reopen StillOn after
resolving the cause. The launcher verifies the selected runtime and running
instance before opening the browser. Explorer exit code 1 can indicate a
successful handoff. If the browser cannot open, use the displayed local URL.

Windows launcher progress, command completion, bounded stdout/stderr and errors
are recorded in `%LOCALAPPDATA%/StillOn/launcher.log`. Error dialogs include the
log path. Logs rotate after 2 MiB, keeping one previous file; failure to write a
log does not prevent startup. `desktop --no-open` continues to suppress browser
opening.

## Build and signing

Official desktop releases require the repository Actions variable
`STILLON_CONNECT_ORIGIN` to contain the managed service's public HTTPS origin.
`STILLON_CONNECT_MIGRATE_FROM_ORIGINS` optionally contains a JSON array of exact
previous origins that the same operator has approved for migration. The release
workflow passes both values into all four native builds and verifies the sealed
`runtime/connect.json`, the pinned component requirement and fresh-profile binding configuration.
Missing, insecure or example origins fail managed publication before building.

An approved migration retains device keys, computer ID, account binding, pause
and pending revocation actions. It updates only the approved service and matching
public URLs. Unrelated self-hosted services and overrides are preserved. Both
saved files are replaced atomically and an interrupted migration converges on
restart. Keep the old device API/tunnel bridge until existing computers have
migrated. Browsers need a fresh login on a different domain.

Manual/local builds remain available: omit the origin with `require-connect`
disabled for local-only use, or supply an explicit HTTPS self-hosted origin.
For a managed command-line build, set `STILLON_REQUIRE_CONNECT=1` and
`STILLON_CONNECT_ORIGIN`; use `STILLON_CONNECT_MIGRATE_FROM_ORIGINS` only when the
old and new services share the same account/device authority. Never place mail
credentials or private configuration in these public package inputs.

```
bun install --frozen-lockfile
bun run check
bun run build:desktop
bun run verify:desktop
```

Run natively on each target architecture. Windows requires the Inno Setup compiler
(`scripts/install-inno-setup.ps1` installs a pinned, SHA-256 verified CI version).
The Windows launcher, installer and uninstaller embed `packaging/windows/StillOn.ico`,
derived from `public/icon-512.png` at 16, 24, 32, 48, 64, 128 and 256 pixels.
To regenerate it with Pillow installed, run
`python -c "from PIL import Image; Image.open('public/icon-512.png').save('packaging/windows/StillOn.ico', sizes=[(s,s) for s in (16,24,32,48,64,128,256)])"`.
`scripts/verify-windows-icons.ps1 -Path <exe>` checks the embedded branding without
running the executable; native installer acceptance also checks the Installed Apps
icon registration.
Artifacts are in `dist/desktop/release`; runtime/installer acceptance reports are in
`dist/desktop/reports`. `verify-desktop.ts --native` is restricted to disposable CI
runners because it exercises real per-user native service registrations.

The release workflow waits for all four installer jobs, validates their archive
hashes, uploads packages/installers, then publishes `stillon-release.json` last.
Updates fetch metadata only from the official GitHub release over HTTPS, and verify
archive and per-file SHA-256. These checks rely on the official GitHub publication
trust boundary; the metadata is not a separately signed offline update feed.

Signing secrets: `MACOS_CERTIFICATE_BASE64`, `MACOS_CERTIFICATE_PASSWORD`,
`MACOS_SIGN_IDENTITY`, `APPLE_ID`, `APPLE_TEAM_ID`, `APPLE_APP_PASSWORD`,
`WINDOWS_CERTIFICATE_BASE64`, `WINDOWS_CERTIFICATE_PASSWORD`.
A hardware-backed/cloud Windows signing service can replace `sign-windows.ps1`.
Normal beta publication uses unsigned installers and does not require signing
credentials. Setting `require-signing` explicitly enables the optional signed path. No signing credentials are bundled.
An explicitly selected [source-only release](releasing.md#source-only-publication)
publishes no desktop installers or package update manifest. Its unsigned development
installers remain in GitHub Actions, built at the exact release tag and linked
from the notes. Source-only publication deliberately omits the package update channel.
Run the Desktop installers workflow manually with `require-signing` enabled to
validate signed artifacts before publishing a release; manual builds only upload
CI artifacts and never publish release assets.

The macOS build signs Bun before creating the file manifest, verifies native helper
signatures, then signs and notarizes the containing app/DMG, following
[Apple's notarization requirements](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution).
Windows signs the launcher, installer and uninstaller through
[Inno Setup's SignTool integration](https://jrsoftware.org/ishelp/topic_setup_signtool.htm).
These production signing paths require acceptance with the project's certificates;
successful unsigned CI builds do not demonstrate trusted signature validation.

The controller protocol starts at 1. Each runtime declares the minimum compatible
updater protocol; an incompatible future release fails before switching. Controller
replacement during migration or an installer upgrade is a journaled maintenance
transaction performed by a distinct recovery helper. It stages immutable files
and restores the original native registrations on failure; it never overwrites
a running helper. Compatible desktop releases can reuse the same controller.

## Independent Connect component

The runtime seals the platform, version, archive and executable hashes in
`runtime/frp-component.json`. Update archives stay small. Native DMGs and EXEs
include a separate `connect-seed` directory beside the payload with the verified
frpc client and upstream LICENSE. No frps server is installed.

First setup and installer migrations verify the seed against the runtime pin and
populate the shared cache without GitHub access. An otherwise healthy local installation remains usable
if downloading or running the helper fails; Remote access shows the component
failure and an explicit **Repair Connect component** action. A cold start under
an older updater controller may make one asynchronous preparation attempt; local
HTTP readiness never waits for it. Isolated update probes do not prepare helpers.

Shared roots are:

- Windows: `%LOCALAPPDATA%\StillOn\Transport\frp\`.
- macOS: `~/Library/Application Support/StillOn/Transport/frp/`.

Each root contains `<version>-<architecture>-<executable-hash-prefix>/frpc[.exe]`
and the upstream license. The content suffix keeps different component bytes
at the same upstream version separate for running instances and rollback. A
cache hit verifies the executable against the **runtime's sealed requirement**;
it does not trust a mutable cache manifest, write files, run a version probe or
make a network request. Matching legacy bundled bytes can seed the shared cache.
Application uninstall preserves it, alongside other user-owned data.

Downloads are bounded and both archive and executable digests must match before
execution. Archive paths and links are never extracted to disk. One writer owns
the component preparation lock; durable attempt receipts prevent repeated
downloads after interruption, failed verification or removal/quarantine. An
explicit local repair can retry. Repair probes execution even when cached bytes
still match; an execution denial does not trigger another download of those bytes. Remote/external callers cannot manage the
component. No operation disables Defender, Smart App Control or Gatekeeper,
changes exclusions, removes quarantine attributes, or promises permanent trust.

The checked-in `src/server/connect/frp-components.json` pins the upstream
**unsigned** 0.71.1 artifacts, matching the existing unsigned beta channel.
For repair, mirror the four unchanged desktop archives under
`https://stillon.cc/downloads/frp-<version>/` and verify their SHA-256 before
publishing. Download failures or archive mismatches fall back to the pinned
upstream URL. Both paths verify the archive and executable before installation. This component flow
does not use signing certificates, notarization credentials or a separate
StillOn component build/publication workflow. When changing frp, update the
target descriptors and verify both archive and executable hashes. Subsequent
StillOn upgrades reuse the cache while those requirements remain unchanged.


### Windows execution failures

A healthy local application or backup ingress does not establish Connect readiness.
Check Remote access and its copied diagnostics after an update, including a delayed
check for security software removing the helper after setup. Keep the existing
binding when investigating a failed transport.

- `CONNECTOR_POLICY_BLOCKED`: Windows reported an application-control policy
  refusal (Win32 1260 or 4551, when the runtime preserves that code).
- `CONNECTOR_ACCESS_DENIED`: execution was denied, but the runtime did not establish
  the policy responsible. Review permissions and Windows Security notifications.
- `CONNECTOR_NOT_INSTALLED`: the executable was not found at launch. Removal alone
  does not prove antivirus quarantine; consult Protection History.
- `CONNECTOR_MISSING`: a previously prepared component disappeared. Review
  Protection History; StillOn cannot establish whether it was quarantined or removed.
- `CONNECTOR_BLOCKED`: the component failed to run
  without a more specific supported code. Runtime error translation may lose the
  original Windows code; this must not be reported as a confirmed policy denial.

SmartScreen download warnings, Defender quarantine and Smart App Control execution
blocks are different conditions. StillOn does not disable protections or restore
quarantined files. Ask the publisher/administrator for a trusted component and
review any detection with Microsoft. After resolving the blocking condition,
choose **Repair Connect component** locally; the retained binding reconnects on
the next connector tick. Repeated automatic execution is intentionally suppressed
following a component failure.

The current pinned unsigned component is not a supported guarantee of execution
with Smart App Control enabled. Signing the outer installer does not sign this
separately verified helper. A future trusted component publication must
verify upstream provenance before signing, then pin the final signed executable
and archive digests. Certificate-backed publication, Defender classification and
physical Windows ARM64 acceptance with Smart App Control enabled remain separate
release requirements; synthetic tests cannot establish them.

References: [Windows policy error 1260](https://learn.microsoft.com/en-us/windows/win32/debug/system-error-codes--1000-1299-),
[Smart App Control FAQ](https://support.microsoft.com/en-us/windows/security/threat-malware-protection/smart-app-control-frequently-asked-questions).


### Connector recovery regression

On Windows, `bun test src/server/connect/connector-repair.test.ts` builds a small
isolated .NET helper using the Windows Framework C# compiler. It exercises real
process exit, explicit version probing and the connector heartbeat lifecycle
against a loopback synthetic service. The test verifies that immediate failure
removes temporary connection credentials, stops automatic relaunches, retains
the binding and reconnects after an explicit local repair. It does not use
production credentials or disable protection, and is not Smart App Control or
hosted Connect acceptance. Maintainers must still run the authenticated private
managed stack against the exact PR revision before completing paired-entry
acceptance.

## macOS permission owner

New macOS desktop installs launch both background services through **StillOn Agent**
(`com.bzbj.stillon.agent`), a native app bundle at
`~/Library/Application Support/StillOn/Agent/StillOn Agent.app`. It stays alive
and spawns the versioned controller, forwarding termination signals and exit
status. After SIGTERM it allows 20 seconds for shutdown, then kills and reaps
the controller; helper-backed LaunchAgents allow 30 seconds before launchd
forces termination. Runtime updates keep the controller pinned; installer controller handovers
reuse the helper at the same path. Source-channel installs retain their existing
Bun launch path. Existing desktop installs adopt the helper during their next
installer controller handover.

When macOS requests Documents, Desktop or Downloads access, allow the folder
needed by the task. Review consent in System Settings → Privacy & Security →
Files & Folders → StillOn Agent. Full Disk Access is not required for ordinary
folder access. Existing consent for a versioned Bun path does not transfer to the
helper; its first access can require consent again.

The helper is signed before its bytes enter the runtime manifest. Developer ID
builds use the bundle identifier and signing identity; development builds use an
ad-hoc signature. A changed ad-hoc helper can require renewed consent. Consent
persistence and displayed attribution require validation on supported macOS
versions, including signed controller handover and rollback.

Installation compares all helper file hashes and executable modes. Identical
bundles stay untouched. Changed bundles are staged, verified and renamed into
place; the previous bundle is retained beside it so running processes keep their
original inode. The next successful install prunes older retired bundles, retaining
only the immediate predecessor when a replacement occurs. Desktop uninstall removes this helper directory after stopping
both services and preserves application data.

## Desktop permission checks

On Windows hold Shift while opening StillOn to check the launcher's elevation
and the background setup phase. The Windows launcher reads the bundled
runtime's UTF-8 output. The service command runner also handles Chinese
Task Scheduler errors emitted in the OEM code page.

The temporary setup worker checks the registered StillOn task's write permissions
under its own identity before it stops the original service. A denied or
unverifiable check leaves the original registration alone. This check is
conservative and cannot guarantee a later write will succeed. Check the signed-in
account and task permissions with the computer administrator, then reopen
StillOn. Retry verifies the original registration before attempting the handover
again. For an older installation already in recovery-required, preserve the
workspace and recovery journal. Review the task and launcher log before
retrying recovery. A newer installer does not override that state.

On macOS, new installs offer a review of StillOn Agent after setup. Hold Option
while opening StillOn and choose **Review permissions** to return. The guide
reveals the installed helper and opens Privacy & Security. The user controls
each grant in System Settings. Helper presence alone does not verify consent.

## Use a self-hosted Connect service

In the local browser, open Settings → Remote access → Advanced settings.
If already linked, unlink the computer and wait for confirmation first.
Save the HTTPS origin provided by your administrator, then link your email
on that service. Only link servers you trust to authorize access to this
computer. Saving the address does not verify server reachability. To switch
back, unlink and choose Restore default. The same desktop installer and
update channel serve both configurations.

### Windows installer progress and offline behavior

The per-user wizard keeps the Start menu entry and skips the desktop shortcut.
Its estimate covers unpacking, staging and the controller. Existing data backups
require additional space. The launcher reads UTF-8 progress records, shows file
counts during copying, and follows the current transaction's backup and service
checks. The log records step timestamps. Elapsed time is not a deadline.

A full installer uses the verified cache, packaged helper or a matching legacy
helper. A missing or damaged helper leaves local use available and requires
explicit repair in Remote access before downloading a replacement. Source
migration, model setup, account sign-in and remote access can require Internet.

### Windows preview launcher

Interactive extraction hands off to one confirmation. Later leaves the staged
application available in the Start menu. Silent installs never start the UI.
The launcher enables per-monitor scaling and asks Windows to defer automatic
sleep during setup, releasing the request on completion. Explicit sleep,
a lid close or a reboot can still interrupt setup.

The checklist consumes structured desktop milestones. A running transaction
uses only the matching updater journal. Elapsed time does not advance the list.
A manual browser handoff or a rollback cannot produce a success animation.
The Windows acceptance harness renders synthetic progress and rollback states
in a separate executable without triggering real upgrades.

### Windows handoff and historical compatibility

Windows setup attempts a same-volume directory rename to an unused release directory before startup. The launcher resolves a generated GUID under the release root, preferring the original payload if the handoff could not complete. Other locations use the verified copy path. Uninstall runs from outside the managed tree to allow retirement of the stopped runtime.

The historical Preview 5 to Preview 6 exception remains limited to its
reviewed build pair. Current packages use the profile contract above.
A same-build per-user setup verifies the launcher and configuration, resolves
`runtime.id` only inside the managed release tree, and checks the inventory,
Bun and desktop command before launching. Other setups can extract normally.
The worker checks the exact scheduled command, disables its trigger before
stopping the verified supervisor tree, and waits for log handles to close.
The desktop recovery worker writes to `desktop-worker.log` separately from
the old updater.

### Windows storage choice

On a fresh install the welcome screen offers the standard per-user location
and other local fixed drives. Choose a writable NTFS drive with space for the
displayed setup estimate, future chats, updates and backups. Windows still
needs temporary space on the system drive. Standard installs keep the existing
Windows paths. An alternate drive gets a private, generated StillOn folder.
Its App, .stillon and ManagedUpdates directories are siblings. The per-user
.stillon-location record and the profile survive uninstall. Reinstall with the
same account and drive to reuse them. If a drive is offline, reconnect it using
its original letter. Do not delete the record or manually move these folders.

Existing profiles stay where they are. There is no automatic cross-drive
migration. Workspace files, attachments and external provider histories keep
their own locations. Windows task records and diagnostic logs can remain on
the system drive. No changes to the Windows account home are required.

During a desktop upgrade from the standard Windows C: profile, a user with a
fixed NTFS D: drive can explicitly move conversations and settings. Leave
space for the installer and runtime on C: and two copies of the profile on D:.
The worker pauses writers, verifies the backup and working copy, then publishes
.stillon-data-location. Failed activation restores the original selection.
After service verification the unchanged original can be retired. Keep the D:
drive attached, including its before-upgrade backup. The application, managed
updates, external workspaces and provider homes stay at their original paths.
