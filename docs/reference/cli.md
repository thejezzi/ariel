# CLI Reference

## Basic usage

```bash
docs-renderer [path]
```

## Options

| option | description |
|---|---|
| `--port <n>` | preferred server port |
| `--no-open` | don't auto-open browser |
| `--review` | enable review mode: comment on selected text, screenshots, copy as markdown |
| `-e, --exclude <pattern>` | leave out a file, folder or glob relative to the docs folder; repeatable |

## Review mode

`--review` turns the reader into a documentation review tool. Select text in the
document and click **Comment** above the selection. Click a table, image, code
block or Mermaid diagram to review that element directly. The anchored callout
keeps the target visible and stores the source file's line range.

- Comments are stored in `.ariel/review.json` next to the docs folder, and are
  written as agent-ready markdown to `.ariel/review.md`.
- Reviewed text stays highlighted in the document. Tables, images, code blocks
  and Mermaid diagrams get a visible outline. Click an annotation to read its
  saved comment; the marks are restored after navigation and reloads.
- `Cmd/Ctrl+V` inside the comment editor attaches a PNG screenshot from the
  clipboard. Screenshots are saved in `.ariel/shots/` and linked in the export.
- **Copy review** copies the numbered comments and full selected quotes to the
  clipboard, ready to paste into a coding agent.
- **Overview** opens `/__review`: all comments with target type, source position,
  screenshot and text. You can jump to the source or delete a comment.

```bash
docs-renderer ./docs --review
```

Review mode is off by default: without the flag there is no review UI and no
review endpoints.

## Static export

`render` writes every page into one self-contained HTML file for offline reading:

```bash
docs-renderer render my-docs.html
docs-renderer render my-docs.html ./docs
docs-renderer render my-docs.html guides/install.md
```

CSS, the app, the search index and local images are inlined, so the result needs
no `assets/` folder and no network. Routes become `#/route` links, which is why
`index.html#/guides/install` opens a page directly. Review mode and live reload
are server features and are not part of an export.

## Excluding pages

`--exclude` skips files and folders for both the server and the export:

```bash
docs-renderer ./docs --exclude drafts --exclude "**/*.tmp.md"
docs-renderer render my-docs.html ./docs --exclude drafts
```

A plain name matches at any depth; a pattern with `/` or `*` is matched against
the whole path relative to the docs folder, so `*.md` only hits top-level files.
Excluded folders are not read at all, which also speeds up the start.

## Examples

```bash
docs-renderer

docs-renderer ./docs --port 3232

docs-renderer my-project --port 4567
```

## Notes

- Directory routes fall back to the first page in that directory.
- Internal broken links are marked inline in rendered docs.
- Search can be opened with `/` or `Cmd/Ctrl+K`.
