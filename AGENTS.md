# StillOn repository instructions

Read [CONTRIBUTING.md](CONTRIBUTING.md) before making changes and follow
[the release guide](docs/releasing.md) for explicitly requested releases.

The hosted Connect service is maintained in a separate private repository.
This public repository owns the local application, device connector/adapter,
shared contracts and reusable utilities. See [repository layout](docs/repository-layout.md).
Public builds must not require private source or credentials. Maintainers run
full managed integration in the private repository against the exact public
revision; moving tests does not waive paired-entry acceptance below.

## Public collaboration language

- Write every pull request title and description in English.
- Write every GitHub Release title and its release notes in English.
- Preserve identifiers, commands and quoted source text when needed for accuracy.
- These rules apply to human-authored and agent-generated PRs and releases.
- Merging a PR does not authorize creating a release or upgrading a running instance.

## Local and Connect feature acceptance

- Every feature must work through both the local loopback entry and the
  authenticated managed Connect workspace. A feature or fix is complete only
  after both entry paths have been checked.
- For persisted changes, verify saving through each entry, reading the result
  through the other entry, reloading, and failure handling without losing data.
- Remote integration checks must exercise the login gateway, tunnel, adapter
  and StillOn server. Keep origin checks, session authorization and account/host
  isolation intact. Track missing remote capabilities as product gaps.

## Local-first, Connect-optional

Keep loopback WebUI and Agent API access independent of Connect. Local startup,
authorization, task execution and file access must never wait for cloud login,
reachability checks or tunnel recovery. Use the existing listener (default
127.0.0.1:3210) and the same [Agent API](docs/agent-api.md) contract on both
entries. Never silently reroute a local request through a remote service.
Exercise local cold start without Connect and continued access during outages.
Model providers may independently require network access.

## Capability-first, Interface-independent

Review each new capability against the [entry and permission matrix](docs/capabilities.md).
Define the operation, resource identity, caller scope, results, retry behavior
and failure cases before wiring up a UI or tool. Reuse the same host behavior
across authorized entries. Document intentional restrictions and test denial,
revocation and equivalent outcomes. A new adapter must never inherit the
browser owner's permissions implicitly.
