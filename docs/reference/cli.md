# CLI Reference

## Basic usage

```bash
docs-renderer [path]
```

`path` is the docs folder, a project folder that contains `docs/`, or a single
`.md`/`.mdx` file. It resolves relative to the directory you run the command in
and defaults to `.`.

A folder that contains no Markdown of its own hands over to its `docs/`
subfolder; a folder with documentation at its root (like this repo, with a
top-level `README.md`) is served as-is — point the CLI at `./docs` explicitly
then.

In single-file mode the nearest `docs/` ancestor becomes the docs directory, so
the file keeps its natural route (`docs/guides/install.md` → `/guides/install`).
Other file types are rejected with an error.

## Options

| option | description |
|---|---|
| `-p, --port <port>` | preferred server port, default `3232` |
| `--no-open` | don't auto-open the browser |
| `--watcher` | push file changes to open pages live (off by default) |
| `-e, --exclude <pattern>` | leave out a file, folder or glob relative to the docs folder; repeatable |
| `-g, --git` | respect Git ignore rules and configured excludes |

If the port is busy the CLI picks a free one and prints which.

The server listens on all interfaces, so others on the same network can read the
docs. The endpoints that hold secrets — `/api/query/*` and `/api/login/*` —
reject any request whose socket is not loopback, so tokens and sessions only
work from this machine.

## Review mode

Review ships with every run and is switched on in the **Settings** menu
(`Cmd/Ctrl+,`), not with a flag. Select text in the document and click **Comment** above
the selection, or click a table, image, code block or Mermaid diagram to review
that element directly. The anchored callout keeps the target visible and stores
the source file's line range.

- Comments are stored in `.ariel/review.json` next to the docs folder, and are
  written as agent-ready markdown to `.ariel/review.md`.
- Reviewed text stays highlighted in the document. Tables, images, code blocks
  and Mermaid diagrams get a visible outline. Click an annotation to read its
  saved comment; the marks are restored after navigation and reloads.
- `Cmd/Ctrl+V` inside the comment editor attaches a PNG screenshot from the
  clipboard. Screenshots are saved in `.ariel/shots/` and linked in the export.
- **Comments → Copy** copies the numbered comments and full selected quotes to
  the clipboard, ready to paste into a coding agent.
- **Overview → Open** loads `/__review`: all comments with target type, source
  position, screenshot and text. You can jump to the source or delete a comment.

The choice is remembered per browser, so a shared machine can keep it off.

## Static export

`render` writes every page into one self-contained HTML file for offline reading:

```bash
docs-renderer render my-docs.html
docs-renderer render my-docs.html ./docs
docs-renderer render my-docs.html guides/install.md
```

CSS, the app, the search index, local images and the logo are inlined, so the
result needs no `assets/` folder and no network. Routes become `#/route` links,
which is why `index.html#/guides/install` opens a page directly. Review mode and
live reload are server features and are not part of an export.

The Mermaid build is downloaded once and cached under
`~/.cache/docs-renderer` (`$XDG_CACHE_HOME` is honoured). Without a network the
diagrams fall back to showing their source.

Pass `-g` or `--git` from a Git working tree to omit Git-ignored pages. This
uses `.gitignore` files and configured excludes, such as `core.excludesFile`.

## Excluding pages

`--exclude` skips files and folders for both the server and the export:

```bash
docs-renderer ./docs --exclude drafts --exclude "**/*.tmp.md"
docs-renderer render my-docs.html ./docs --exclude drafts
```

A plain name matches at any depth; a pattern with `/` or `*` is matched against
the whole path relative to the docs folder, so `*.md` only hits top-level files.
Excluded folders are not read at all, which also speeds up the start.

## Live reload

`--watcher` streams changes to open pages over SSE (`/api/reload`). The **Live
reload** row in Settings then offers Auto, On click and Off. Without the flag no
files are watched and the row is gone. Watching a large tree costs file
descriptors, so it stays opt-in.

On click compares the change against the page you are reading: only a real
difference in that page's rendered output shows the banner. A save on another
page refreshes the search index silently, and switching pages applies it.

## Examples

```bash
docs-renderer

docs-renderer ./docs --port 3232

docs-renderer my-project --port 4567

docs-renderer ./docs --watcher

docs-renderer render docs.html my-project
```

## Notes

- Directory routes fall back to the first page in that directory.
- Internal broken links are marked inline in rendered docs.
- Search opens with `/` or `Cmd/Ctrl+K`. Matches step with `n` / `N` (as in
  Neovim), `F3` / `Shift+F3` or `Cmd/Ctrl+G`, and `Esc` clears them.
- `?` shows every shortcut in a dialog; `Esc` closes it.
