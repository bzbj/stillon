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
**developer files** (source, configuration and extensionless
files). Outputs use type-specific colors and a stronger label.

The separate **Outputs** panel lists workspace files linked or embedded as
images in final assistant replies. Open it from a conversation for **This Chat**
or from home for **Workspace**. Switch to Workspace to see deliveries across
accessible conversations. Files are grouped by path, newest delivery first,
with 50 paths per page. A linked reference can appear here. A file created
without a link will only appear in Files.

**Go to Message** opens the original reply, including for missing files.
Expand **Earlier deliveries** for older replies. Opening a file shows its
current contents. Choose **Show in Files** from its menu to reveal its path.
Hidden and Git-ignored files are excluded. Owners can **Remove from Outputs**
across the workspace without deleting files or messages. A new delivery of
the same path makes it visible again.
