# Signed interface updates

This optional desktop feature prepares a complete WebUI on the computer running
StillOn. It works from loopback and authenticated owner Connect sessions. A
previously released desktop without this feature needs one desktop upgrade first.
The ordinary build has no channel, makes no feed requests and cannot be enabled
through an environment variable at application startup.

## Use it

1. In the active conversation, submit `拉取代码热更新`, `检查界面更新` or `/update-ui`
   on its own, without attachments or a destination workspace. The check replaces
   the normal send action before submission. If the normal send action remains,
   the installed page does not recognize the command. Use **Settings → About
   StillOn → Check for interface updates** on an enabled host.
2. The host verifies the signed release and prepares it locally. The current
   conversation continues, including the original agent turn and terminals.
   There is no Git operation, provider request, queued message or native upgrade.
3. Choose **Open new version** to open the same page in a new tab. **Later**
   leaves this tab alone. All subsequent navigations on this host use the
   prepared interface, including other authorized browsers. Leave unsent drafts
   in their original tab. Connect deliberately keeps drafts out of local storage.

If a download fails, retry manually. No change is made until verification and
the cache write succeed. If a prepared interface fails to start, use **Open
bundled interface** on the static loading screen or open `/?stillon-ui=builtin`
on the same host. This read-only recovery option affects only that navigation.
The bundled composer can check again. A signed withdrawal applies to all new
navigations without reloading existing tabs.

## Build a compatible desktop

Use the [desktop release procedure](releasing.md) with both optional build
inputs set for `scripts/build-desktop.ts` and `scripts/verify-desktop.ts`.

| Environment variable | Contents |
| --- | --- |
| `STILLON_WEB_UI_FEED` | Absolute HTTPS directory ending in `/`, without credentials, query or fragment |
| `STILLON_WEB_UI_PUBLIC_KEY` | Base64 of the Ed25519 public key in DER SPKI format |

Only these public values and the exact desktop target are sealed in
`runtime/web-ui.json`. Never include the signing key in a build, checkout,
release artifact, command line or client environment. The key authorizes
JavaScript with the permissions of the StillOn browser session. Limit signing
access accordingly. Changing the pin or feed requires a new trusted desktop.
Both inputs must be omitted for a build with the channel disabled.

## Prepare an interface release

Start at the shipped desktop source revision. Keep the desktop version, server,
shared contracts, CLI, dependency lock and public files unchanged. Review the
client diff against the target revision. A browser patch that needs a different
host API, storage format, service, permission or native helper needs a desktop
release. The packaging checks cannot establish semantic compatibility.

Build in a clean workspace, run the normal checks and exercise the update on
the target desktop. `bun scripts/verify-web-ui-browser.ts` runs the isolated
active-composer regression with Playwright Chromium. The packager accepts an
extracted desktop payload and an increasing positive sequence number. It reads
the private signing key as PEM on standard input during the signing step only.

```sh
bun run build:client
bun scripts/build-web-ui.ts --host "$DESKTOP_PAYLOAD" --sequence 2 < "$SIGNING_KEY_FILE"
```

The packager verifies the payload inventory, host sources, unchanged public
files and generated asset manifest. It packs the HTML, Vite chunks, workers
and fonts. No executable, updater, user profile or server file is included.
The tool checks the signed result against the desktop's public key. It writes
`dist/web-ui/<target>/<sequence>/` locally and performs no upload.

The target is `<desktop-version>-<full-git-revision>`. For an authorized
publication, put the immutable `<sha256>.tar` under `<feed>/<target>/` first,
then publish `latest.json` into that same directory last. The sequence
directory is for local staging only. Serve files without redirects. Revalidate
the head on every check. A signed bundled release can initialize the channel
before the first patch.

To return to the bundled UI, sign a greater sequence with no archive.

```sh
bun scripts/build-web-ui.ts --host "$DESKTOP_PAYLOAD" --sequence 3 --withdraw < "$SIGNING_KEY_FILE"
```

Publish only the new signed head. A fixed version can follow at a greater
sequence. Never assign different bytes to a previously used sequence or reuse
an asset name for changed content. An offline host retains its last verified
state until a successful manual check.

## Verification and recovery

- The [owner check](capabilities.md#check-for-interface-updates) accepts no feed,
  key, version or path parameters. Only the desktop reads the HTTPS feed. Its
  requests contain no chat, project, browser cookie or model data.
- Ed25519 authenticates a versioned payload containing the target, sequence,
  archive SHA-256 and size. The head is limited to 4 KiB, the download to
  12 MiB, and decoded resources to 32 MiB and 512 files. A higher signed head
  with a null digest and zero bytes withdraws the patch.
- The host verifies the archive before opening it and serves allowed resources
  from memory. A single atomic cache record under `ManagedUpdates/web-ui`
  holds the current and previous signed packs for this channel. During ordinary
  updates the previous interface's lazy chunks and all built-in assets remain
  available. Withdrawal drops the overlay. Older tabs may need reopening after
  multiple releases or a withdrawal.
- Startup verifies the cached target, signature and archive locally. An invalid
  pack falls back to the bundled UI. A valid cached head prevents rollback to
  an earlier sequence, including when the associated archive needs repair.
  Deleting the entire cache also deletes that local sequence history.
- Each navigation gets a fresh HTML response. The installer checks the sealed
  desktop entry and its original assets independently, even after UI activation.
  No profile backup, service lease or installer lock is needed for the UI check.

Before distribution, test a real signed pack and withdrawal through both entry
paths, including a running turn, unsent drafts, interrupted downloads, offline
startup, denied guests and a failed script load. Repeat desktop acceptance with
`STILLON_EXPECT_PROFILE_REUSE_FROM` for the intended legacy upgrade pairs.
