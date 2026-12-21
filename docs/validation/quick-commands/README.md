# Workspace Actions

Open Workspace Actions from the workspace menu. Desktop menus support hover and keyboard navigation. Small screens show a second menu level with Back. Manage Actions edits workspace-specific actions. Settings → Skills & Actions → Global Actions edits the shared list.

- Set Up Workspace asks about goals when needed and maintains AGENTS.md or the existing legacy entry. The home shortcut is optional for workspaces without conversations. Dismissal is local to this browser.
- Organize Files proposes paths for approval before moving human files.
- Update Knowledge Base synthesizes linked topics from original materials.
- Prepare Handoff is retired from the stock list. Customized copies remain available.

The top toolbar opens Automations, Outputs, Files and Browser. Outputs lists up to 50 matching workspace files ordered by modification time. The scan can include source materials. Show in tree switches to Files and reveals the path.

Command definitions are persisted with the user's app settings, not inside business workspaces. Workspace commands use the stable workspace ID, so changing the sidebar name keeps them. Updates patch one scope at a time; serialized, atomic settings writes keep concurrent scope edits and existing settings intact.

On settings load, global built-in prompts with registered historical fingerprints are updated only when their ID and complete prompt SHA-256 match the shipped text. Replacements and retirement require the stock label and description as well. Custom IDs, edited prompt bodies and workspace-specific copies are preserved. Migration is persisted during settings initialization and is idempotent. It changes preset text; running a preset remains a separate user action, and no workspace files are renamed by the application. Users with customized prompts can edit them manually or choose Restore Defaults.

Selecting a command captures the workspace, prompt and normal new-conversation preferences. A single request creates a separate conversation and sends its prompt as a visible user message, leaving the prior conversation and draft untouched. An unavailable agent leaves the new conversation and its prompt recoverable. Repeated clicks share the in-flight request. Remote acknowledgement loss checks the existing durable receipt; pending, unknown or missing receipts never authorize automatic replay.

## Validation

- `bun run check`, `bun run test`, `bun run audit`.
- Delivery tests cover repeated clicks, prompt snapshots, receipt recovery, delayed/missing receipts and confirmed unsent failures.
- Router tests verify the selected workspace, new conversation, original conversation preservation and unavailable-agent recovery without running a model.
- Settings tests cover separate scope edits, explicit deletions, reload persistence and existing setting preservation.
- Legacy preset fixtures verify registered historical versions (including Organize Workspace and Dreaming from `1509a26`), single-character edit preservation, custom IDs, workspace copies, ordering, startup persistence and repeated loads.
- Bounded Ego browser checks use synthetic business workspaces and the actual client/router/settings/event store with a stubbed agent: the then-current five default commands and one custom command each created their own conversation; drafts, scope isolation, workspace renames, management, reloads, shortcut values, desktop menus and a 390px click-open menu are checked.

The historical screenshots contain synthetic records and a generic machine name. The default prompts are not executed against real user files during validation.

![Workspace submenu](menu.png)

![Global prompt settings](settings.png)

![Workspace command editor](workspace.png)

![Narrow-screen command menu](mobile.png)
