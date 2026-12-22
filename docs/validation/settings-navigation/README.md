# Settings navigation

After setup, Settings opens Agent Engines by default. Returning to Settings restores the last top-level section. Network, Integrations and local Storage return to Advanced. Sound and keyboard shortcuts return to Preferences. Direct links remain available. About StillOn sits below the primary desktop navigation.

Run `bun run check` and `bun run test:settings:browser` with Chromium installed. The managed acceptance run takes an explicit `--connect-fixture-module` and checks the same host through both entries. The script uses synthetic accounts, CLIs and update records. It writes desktop and 390 × 844 mobile screenshots under `test-artifacts/settings/`.

Check that engine defaults stay visible, model management and Quick Response SDK start collapsed, and switching between Claude Code and Codex keeps the model draft. Check that Preferences shows common controls while custom appearance and skin files start collapsed. Remote access keeps account and sign-out controls available. Only a direct 127.0.0.1 entry offers Storage.
