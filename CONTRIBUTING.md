# Contributing to StillOn

Thanks for helping improve StillOn.

Use all three [product principles](docs/product-philosophy.md) when designing a feature. Explain the trade-off for additions using the [roadmap guidance](docs/roadmap.md).

For capability changes, update the [entry and permission matrix](docs/capabilities.md).
Describe the local path, authorized callers, intentional exclusions and checks for both
successful and denied operations.

## Development

Install Bun 1.3.14 or newer, then run:

~~~bash
bun install
bun run check
bun run test
bun run audit
~~~

The hosted Connect implementation and its full-stack integration CI live in a
separate private repository. Public development remains independent; see
[repository layout and compatibility checks](docs/repository-layout.md).
Maintainers validate remote-affecting changes through both local and managed
entries against the proposed public revision before acceptance.

Open a focused pull request with a clear description, user impact, and validation notes.
Write all pull request titles and descriptions in English. Write GitHub Release
titles and release notes in English as well. Keep identifiers, commands and
quoted source text unchanged when needed for accuracy.
Release versions are chosen explicitly after merge; follow the [release guide](docs/releasing.md).

## Automated checks

Each pull request runs whitespace checks, TypeScript and a fast suite of shared
and CLI tests on Linux. Pushing another commit cancels the previous quick run.
Non-draft PRs that touch packaging, installation, services, updater code or
related build inputs also build temporary desktop installers. See the path list
in [desktop.yml](.github/workflows/desktop.yml).

Each push to main starts one CI run. A new push cancels the previous automatic
run. CI waits 90 seconds before starting the cross-platform matrix and CodeQL
so consecutive merges can share one full check. Manual runs and reruns are
independent and skip the wait. Weekly and release CodeQL scans stay separate.

Use **Run
workflow** in Actions for **CI**, **CodeQL** or **Desktop installers** to check
a branch on demand. Only an explicit [release](docs/releasing.md) publishes assets.

## Public-repository hygiene

- Never commit real usernames, home-directory paths, hostnames, tunnel URLs, tokens, credentials, or private project names.
- Use placeholders such as **/Users/example/Projects/sample-app**, **C:\\Users\\example\\Projects\\sample-app**, and **stillon.example.com**.
- Capture screenshots with a generic **STILLON_MACHINE_NAME**.
- Add platform-specific tests when changing paths, process launching, terminals, or desktop integrations.
- Preserve the upstream copyright and license notice.

Security reports belong in a [private GitHub security advisory](https://github.com/bzbj/stillon/security/advisories/new), not a public issue.
