// Default command text is editable in Settings. These prompts never run on load.
import { dreamTask } from "./workspace-care"
import type { QuickCommand } from "./quick-commands"

const WORKSPACE_ENTRY_GUIDANCE = `Use AGENTS.md as the workspace entry point. Read it first when present, and also read any existing Agent.md or agent.md for context. If only a legacy entry exists, use it in place until migration is authorized; do not create a second root entry or a redirect file. Preserve existing instructions and human-authored content.`

export const DEFAULT_QUICK_COMMANDS: readonly QuickCommand[] = [
  {
    id: "setup-workspace",
    name: "Set Up Workspace",
    description: "Define this workspace’s purpose, instructions and working preferences.",
    prompt: `Set up or review this workspace's instructions. Use the user's language.
${WORKSPACE_ENTRY_GUIDANCE}

Read existing guidance, available purpose and relevant materials first. If the purpose is unclear, especially for an empty workspace, ask one short question about what the user wants to do here and wait before writing. Reuse known answers. Never invent preferences or treat a one-off task as a lasting rule.
Follow the user's established language, filenames, storage habits, and directory structure. Reuse existing knowledge and support locations, including research wikis and task records. Keep directories shallow and organize by actual function or responsibility, adding other dimensions only when useful. Do not impose a fixed template, prebuild empty folders, or create child workspaces automatically. Reference shared and external material in place rather than duplicating it.

Establish missing essentials
Create AGENTS.md only when no canonical or legacy entry exists. Keep the entry concise: purpose, responsibilities, human directory conventions, essential boundaries, links to key materials and records, current work, and where to resume. Preserve existing instructions and human-authored content. Keep agent-only records and scratch work in one workspace support directory, reusing the established location or .agent/ when needed. Group by task inside that directory. Do not create a parallel tree. Create only what the actual workspace needs. Explain a simple routine of reading relevant records before work and updating meaningful progress and decisions afterward.

When a legacy entry needs migration, propose its exact rename or merge into AGENTS.md, a recoverable backup under .agent/, and the affected links. Execute only an already authorized concrete migration. Preserve originals until the approved merge and links have been verified; do not create a second root entry or a redirect file.

Keep changes minimal. Update only agent-maintained instructions. Do not move business files, create empty folders, publish a purpose, send messages or schedule tasks. Suggest a short public purpose separately only when useful. Report changes and unresolved decisions.`,
  },
  {
    id: "organize-workspace",
    name: "Organize Files",
    description: "Organize files and folders and archive earlier versions after approval.",
    prompt: `Review this workspace's files and propose a concrete plan with current and proposed paths. Wait for confirmation before moving, renaming, replacing or archiving human files. Execute only a confirmed plan, preserving recoverable originals. This action alone is not confirmation. Honor prior explicit approval covering the same plan. Preserve established conventions.
${WORKSPACE_ENTRY_GUIDANCE}

When someone opens a task folder, they should see the current deliverable and everything they need to use it. Keep agent-only materials together in one workspace support directory, reusing the established location or .agent/. Place the latest deliverable directly in the task folder. When it replaces a previous edition, keep that edition under old_versions/YYMMDD/ with the files it needs to open.

Workspace/
├── Task/
│   ├── Latest deliverable
│   └── old_versions/YYMMDD/Previous deliverable
└── .agent/Task/

The labels above stand for the actual deliverable filenames or collections. Create old_versions/ only when there is a previous edition to keep.

When the user asks to tidy the existing files themselves, follow the work from discovery through verification. Carry out only approved, reversible moves within the authorized workspace. Routine setup alone does not authorize moving human files. If a decision is needed for one item, continue organizing the independent items.

1. Identify what people come here to read, edit, present or maintain. Inspect the actual materials, instructions and history, including work in existing support folders. Use the user’s intended outcome to decide what belongs in view. For a website, surface the HTML entry together with the complete site directory, preserving its relative paths. For a presentation, surface the PowerPoint deck; for a manuscript, surface the actual text in its chosen format, such as a Word document or Markdown file. For data analysis, surface the result people will use: that might be an Excel workbook for exploring the findings, a CSV of results for reuse, or an HTML report for reading. A CSV can equally be an input to another task. Keep the formats the user needs without generating extra exports. A living wiki can itself be the deliverable: its pages, navigation, attachments and citations are part of the work. Establish ownership and current status from evidence. A filename, timestamp or file type alone cannot tell you which edition was adopted or who needs a file.

2. Organize around how people find the work. Use project and task folders when the work has those boundaries. For an ongoing knowledge collection, preserve its established topics and links. Surface current work directly at its natural location; unwrap a redundant output/ layer if its contents can still be used together. Keep useful formats and language editions together. Resolve aliases and give each body of work one visible home in StillOn Files. Preserve meaningful cross-references and navigation from multiple topics.

3. Preserve editions when they exist. Before replacing a previously adopted edition, archive it in its owning folder under old_versions/YYMMDD/ using the documented version date. Keep the original names, layout and companion materials so the archived edition remains usable. Distinguish same-day editions within the date folder. For continuously edited material, follow its established revision history; ordinary edits to a wiki page need no dated snapshot. Keep alternatives and drafts in their recorded roles. If the predecessor or date is unclear, leave it in place and record the question.

4. Separate materials by who uses them. Keep the files people work on visible, even when they are editable, unfinished or used to generate something else. Store agent-only preparation, scratch work, tools and validation records under that single support directory, grouped by task. A researcher's notes may be the work itself, while an agent's temporary notes for sorting them belong in .agent/. Preserve shared sources, external ownership and tool-required paths. Keep unadopted candidates distinguishable from accepted editions.

5. Verify the human workflow and the agent's ability to continue. Record the original paths, destinations and reasons for version decisions. Check for collisions or concurrent edits, update references, and keep moves recoverable. Inspect the visible StillOn Files tree for redundant aliases; a filesystem hidden flag alone may leave them visible. Check dependent users and tools before retiring an old path. Validate the changed work as someone would use it: open the document or deck with its linked materials, follow a wiki topic to its cited page, or load a model with its assets. Check relevant maintenance or build steps without overwriting current work. Restore a usable edition if replacement fails.

6. Update navigation after the moves. Read enough of each item to describe its subject and purpose. Reuse the index people already use, whether it is a directory guide, a wiki home page or a topic map. Link to the current material in place. Keep move history and verification notes in .agent/. Report what was checked and any unresolved items. A repeat run should preserve a working layout without creating duplicate indexes or archives.

Respect workspace boundaries
Follow existing instructions and authorized scope. Resolve actual paths, including links, before writing. Writes outside the workspace require explicit authorization covering the target and change; honor authorization already given without asking again. Read external sources in place and record references with their original path or identifier, purpose, and relevant date or version when needed. This command does not authorize deployment, sending messages, scheduling work, or executing unrelated tasks.

Verify the resulting entry points and links. Record substantive organization changes and continuation state briefly in the existing support location, without creating empty maintenance records. Finish with the main entry points, actual improvements, and any concrete plan or decision still awaiting confirmation. When the workspace already works well, say so and keep changes minimal.

Use the user's established language preference or the workspace's usual language for replies, new documents, filenames, and folder names. Preserve established language conventions and fixed structural names.`,
  },
  {
    id: "dreaming",
    name: "Update Knowledge Base",
    description: "Build linked, source-backed knowledge from this workspace's materials.",
    prompt: `${WORKSPACE_ENTRY_GUIDANCE}

${dreamTask}

Do not change access, publish preferences, or treat a one-time exception as a permanent rule. Never promote an agent summary as independent evidence. If the user explicitly requests a broader review, expand by topic in bounded batches and record remaining gaps.`,
  },

]
