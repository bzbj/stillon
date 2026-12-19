# Windows cross-drive Codex acceptance

Use a dedicated Windows test account with a profile on C, a writable fixed NTFS D drive, and a previously signed-in Codex CLI on C. Use the standard non-elevated account throughout. This live check sends four short tasks to the real provider and leaves two test workspaces and chats. Do not put personal files in them. Keep the four launcher and TypeScript files together.

1. Run CheckLogin.cmd before installing StillOn. It checks the existing CLI login status without signing in and records the executable path under the test profile.
2. Install StillOn Preview 7 on D. Launch it once. Do not configure a CLI override or log in again. Run Before.cmd. Wait for both file checks to pass.
3. Restart Windows normally, sign into the same account and wait for StillOn to start automatically. Run After.cmd. Require the final PASS line. A service restart alone fails. A changed CLI, new thread, missing file or incorrect recall also fails.

The default loopback endpoint must allow local access. The test does not bypass authentication, approve requests, alter provider settings, or restart the machine. If a check fails, inspect the test chat and service. Use a fresh test account for a new full run. The test retains a CLI path in .stillon-codex-test-baseline under the user profile and a codex-acceptance.json checkpoint under the selected installation root. The checkpoint contains chat and workspace identifiers and hashes, never authentication credentials.

The Windows CI smoke test uses a disposable simulated provider. Only the real three-step test qualifies as live reboot acceptance.
