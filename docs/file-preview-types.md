# File path renderer inventory

Source of truth: `src/shared/file-renderers.ts` and the text allowlists in
`src/shared/project-file-urls.ts`. This inventory describes file path links;
existing attachment-specific renderers remain separate and unchanged.

| Type | Renderer | MIME/behavior |
| --- | --- | --- |
| .html, .htm | Isolated HTML DOM | text/html; never executed on the app origin |
| .md, .markdown, .mdown | Shared Markdown | Original text, formatting and relative resources |
| .png, .jpg, .jpeg, .webp, .gif, .svg, .avif, .apng, .bmp, .ico | AttachmentImage/native img | Explicit image MIME; SVG stays an image |
| Listed text/code types below | Escaped text | Tags/scripts do not execute |
| .doc | Binary Word | Read-only body, tables, text revisions and separate comment list. No macros, external links or comment anchors. |
| .docx | Read-only OOXML | Simplified text, tables, embedded PNG/JPEG and review markup. |
| .pptx | Sandboxed slide viewer | Original canvas aspect, positioned objects, theme and embedded media. No external media, script actions or editing. |
| .csv, .tsv | Read-only grid | Delimited text preserves identifiers, quotes and multiline fields. UTF-8, UTF-16 BOM, GB18030 fallback and manual encoding selection. |
| .xls | Binary Excel grid | Visible sheets and stored values. No macros or formula evaluation. |
| .xlsx | Read-only worksheet grid | Visible sheets, formatted cached values or formula text. No recalculation, charts or merged layout. |
| .pdf | PDF.js canvas | One page at a time, no interactive forms or document scripts. |
| Other paths, including PPT/PSD/RAW | No new path renderer | Local default app; authenticated remote original-byte download |

A directory keeps local Open/Show and does not acquire Preview or remote Download.
A decoded/authorized resource description determines its final capabilities;
preparing an opaque URL does not determine menu visibility.

## Text/code extensions

`.c`, `.cc`, `.cfg`, `.conf`, `.cpp`, `.cs`, `.css`, `.diff`, `.env`, `.go`, `.graphql`, `.h`, `.hpp`, `.ini`, `.java`, `.js`, `.json`, `.jsonc`, `.jsx`, `.kt`, `.log`, `.lua`, `.mjs`, `.patch`, `.php`, `.pl`, `.properties`, `.py`, `.rb`, `.rs`, `.scss`, `.sh`, `.sql`, `.swift`, `.toml`, `.ts`, `.tsx`, `.txt`, `.vue`, `.xml`, `.yaml`, `.yml`, `.zsh`.

## Text/code filenames

`.gitignore`, `.npmrc`, `.prettierrc`, `Dockerfile`, `Makefile`, `Gemfile`, `Procfile`.

Office and PDF renderers load on demand and fetch the existing authorized content
endpoint (25 MiB limit). No external conversion service, write-back or installed
office suite is required. DOCX/XLSX preview limits are 4096 entries, 12 MiB per
selected part and 32 MiB total selected data. Refresh to reread a changed file.
Use the original file for print fidelity and unsupported content.

CSV, TSV and binary XLS use a dedicated browser worker with a 15-second
timeout, up to 100,000 rows and 500,000 parsed cells (2,048 columns for
delimited text). The same file authorization, size limit and download actions
apply. Files renamed from HTML or XML to XLS are unsupported.

## Word review

DOCX body revisions and comments enable Display for Review. All Markup (default)
shows insertions, deletions and moves with author/date tooltips. Simple Markup
shows revised text with margin bars. No Markup shows revised text without
annotations. Original shows pre-revision text. Both markup views support
Inline comments (below the containing block) and Balloons (right margin).
The preview reads standard comments and commentsExtended reply relationships.
Changes are never accepted or rejected. Complex formatting history, paragraph
merges, headers, footnotes and exact print pagination require the original file.
