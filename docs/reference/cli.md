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
| `--review` | enable review mode: comment on blocks, screenshots, copy as markdown (see below) |

## Review mode

`--review` turns the reader into a documentation review tool. Hover any block and
press `+` to leave a comment; the comment is anchored to the block's line numbers
in the source file.

- Comments are stored in `.ariel/review.json` next to the docs folder, and are
  written as agent-ready markdown to `.ariel/review.md`.
- Each comment gets a PNG of the commented block, captured in a headless Chrome
  (needs `playwright-core` + a local Chrome). `Cmd/Ctrl+V` inside the comment box
  uploads a pasted screenshot instead.
- **Copy review** copies the markdown to the clipboard, numbered and ready to
  paste into a coding agent.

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
