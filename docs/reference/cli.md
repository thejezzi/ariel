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

## Review mode

`--review` turns the reader into a documentation review tool. Select text in the
document and click **Comment** above the selection. The inline editor keeps the
selected text visible and stores the source file's line range with your comment.

- Comments are stored in `.ariel/review.json` next to the docs folder, and are
  written as agent-ready markdown to `.ariel/review.md`.
- `Cmd/Ctrl+V` inside the comment editor attaches a PNG screenshot from the
  clipboard. Screenshots are saved in `.ariel/shots/` and linked in the export.
- **Copy review** copies the numbered comments and full selected quotes to the
  clipboard, ready to paste into a coding agent.

```bash
docs-renderer ./docs --review
```

Review mode is off by default: without the flag there is no review UI and no
review endpoints.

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
