# File and service actions

Normal external HTTP(S) links open on the visiting device, including links ending
in `.html`, `.md` or an image extension. They retain the browser context menu and
never register a StillOn preview target.

| Resource | Loopback entry | Authenticated Connect workspace |
| --- | --- | --- |
| Previewable file, including images | Click: sidebar; menu: Preview, Open, Show | Click: sidebar; menu: Preview, Download |
| Other file, including DOCX/PPTX | Click: default application; menu: Open, Show | Click and menu: Download |
| Host loopback HTTP(S) service | Click: sidebar; menu: Preview, Open | Click and menu: Preview |

The menu order is Preview in sidebar, Open on this computer, Download, Show in
Finder/folder. Hidden items leave no space. Local file controls hide Download.
Explicit Open always opens the original file or service URL; Show reveals the
original file. The server rejects host actions from Connect and other remote
ingress, including forged local flags. The host platform determines Finder/folder.

Chat, Markdown body links and service controls use shared target
classification and action policy. Registering a standalone href never removes a
file/service menu. Shift+F10 and the menu key open it; Escape closes it.

Modifier/middle clicks on previewable resources open an authenticated standalone
page. They never dispatch a local application action for unsupported files.
Remote downloads return original bytes and a UTF-8 filename after checking the
response; an authentication/error page is not saved as the document.

Existing attachment cards and Markdown inline images keep their existing display.
Image path links additionally support sidebar/standalone preview. File URL and
home paths name the StillOn host, never the visiting device. Text not converted
into a link is outside this link-handling change.

## Workspace file tree

Click **Files** in a workspace conversation to browse its folder in the right
sidebar. Expand folders to load one level at a time. The tree is read-only and
shows up to 2,000 entries per directory. Use **Refresh files** after changing
files outside StillOn. The panel also refreshes when opened and when the
current agent turn ends.

The tree hides files and folders whose names start with a dot on every
platform. It also hides entries Git ignores. Git honors nested rules, local
and global excludes, and tracked files. When Git is unavailable, the directory
is outside a repository, or Git times out, StillOn uses the `ignore` package to
apply the workspace's `.gitignore` files from the root to the current folder.
This fallback cannot consult Git's index or global excludes.

File clicks and menus use the loopback and Connect actions in the table above.
The tree adds **Copy relative path** for files and folders. Use the arrow keys
to navigate, Enter to activate a row, and Shift+F10 or the menu key for actions.
Expansion and panel selection are saved in the local browser and in the
authenticated Connect tab independently. Existing chat links, preview URLs and
downloads keep their behavior. A chat link to a supported dotfile such as
`.env` can still be previewed.

The tree distinguishes **outputs** (web pages, PDF and office documents),
**materials** (notes, tables, media, archives and other file formats), and
**developer files** (source, configuration, agent instructions and extensionless
files). Outputs use type-specific colors and a stronger label.

The **Outputs** list above the tree shows recently modified outputs across the
workspace. Select a row to use the same file action as in the tree, or choose
**Show in tree** from its menu to reveal the file. The list starts with six
entries and can show up to 50. It refreshes with the tree and remembers whether
it is collapsed. The scan uses the same dotfile and Git ignore rules and stops
after 1.5 seconds, 5,000 directories or 5,000 file candidates. It reports when
the scan is incomplete. Chat links continue to use their existing preview and
download behavior.
