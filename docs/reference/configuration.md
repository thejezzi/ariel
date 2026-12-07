# Configuration Reference

## `ariel.config.json`

Optional file inside the docs folder. It is read on every page request and on
export, so edits apply without a restart.

```json
{
  "logo": "assets/logo.svg"
}
```

| key | effect |
|---|---|
| `logo` | path relative to the docs folder for the sidebar logo |

The default is Ariel's bundled logo. The path must stay inside the docs folder
and point at a readable file; anything else is ignored and the bundled logo
stays. Supported types are `.svg`, `.png`, `.jpg`/`.jpeg`, `.gif`, `.webp`,
`.avif` and `.ico`. The server serves the file from `/docs-assets/…`, the static
export inlines it as a data URL.

The logo doubles as a home button and jumps to the start page.

## Page frontmatter

Optional YAML block at the top of a page, fenced by `---`:

```md
---
title: Install guides
previous: intro.md
next: ../reference/cli.md
---

# Install guides

Page body.
```

| key | effect |
|---|---|
| `title` | overrides the generated page title |
| `previous` | route for the Previous button instead of the previous page in the tree |
| `next` | route for the Next button instead of the next page in the tree |
| `previous: false` / `next: false` | removes that button |

`previous`/`next` accept a `.md`/`.mdx` path relative to the current page
(`intro.md`, `../reference/cli.md`), or a route without extension
(`guides/install`). A leading `/` means docs root. The target need not be
adjacent; titles come from the sidebar entry when the page exists there.

## `.order` file

Controls ordering in each directory.

- one filename or folder name per line
- `#` for comments
- unspecified entries follow alphabetically

Without a `.order` file, a `README` page sorts first in its directory and the
rest follow alphabetically, with numbers compared numerically (`9-x` before
`10-x`).

## Browser storage

The settings menu keeps its state per browser under these keys:

| key | description |
|---|---|
| `docs-renderer-theme` | selected theme (`system`, `light`, `dark`, `dracula`, `tokyo-night`, `catppuccin`, `sublime`) |
| `docs-renderer-width` | `compact` or `expanded` reading width; expanded hides the per-artifact Expand buttons |
| `docs-renderer-nav` | `open` or `collapsed`; the desktop nav rail vs. the full sidebar |
| `docs-renderer-reload-mode` | `auto`, `manual` or `off`; only present with `--watcher` |
| `docs-renderer-review-mode` | `on` or `off`; review is opt-in per browser |

Nothing is sent to a server; clearing the site data resets everything.

## Search

Ariel builds the search index on the server and exposes it at
`/api/search-index`; a static export embeds it. The browser supports:

- click-to-open centered search UI
- `/` keyboard shortcut
- `Cmd/Ctrl+K` keyboard shortcut
- `n` / `N` (Neovim-style), `F3` / `Shift+F3` and `Cmd/Ctrl+G` to step through
  in-page matches; matches form a ring, so stepping past the ends wraps
- `Esc` clears the in-page highlights (and closes search or a menu first)
- `?` opens the shortcut list
- result highlighting in titles and snippets
- persistent in-page highlights until manually cleared

Search matches titles, headings and body text, tolerates typos in single words
and accepts abbreviations (`DasgutTit` finds "Das ist ein guter Title").

## Admonitions

GitHub-style admonitions are supported.

Example:

```md
> [!NOTE]
> This is a note.
```

Supported callout types:

- `NOTE`
- `TIP`
- `IMPORTANT`
- `WARNING`
- `CAUTION`

## Broken links

Internal links are validated against local pages and heading anchors.

When a target page or anchor is missing, Ariel renders an inline warning indicator next to the link.

## Elements

If the docs folder contains `elements.js`, the page loads it from
`/docs-assets/elements.js` and can register custom elements for MDX pages. A
static export carries the same file as a data URL, so custom elements upgrade
there too. The file is plain browser JavaScript — relative imports inside it
resolve against `/docs-assets/`, and in an export they resolve against nothing,
so keep it self-contained.

## MDX and inline HTML

| source | works in `.md` | works in `.mdx` |
|---|---|---|
| Markdown | yes | yes |
| raw HTML block or inline tag | yes | yes |
| JSX component defined in the same file | no | yes |
| `import` of another file | no | see below |
| custom element from `elements.js` | yes | yes |

Inline raw HTML in `.md` goes through `rehype-raw`, so `<kbd>`, `<span>`,
`<details>` and friends stay as written and Markdown inside them still parses.
Attributes keep their HTML spelling (`class`, not `className`).

In `.mdx`, files are compiled and run through React, so the same tags work but
must be valid JSX: `class` logs a React warning and is dropped — use
`className`. `import` statements are compiled, but resolution is left to Node
from the compiled `dist/` folder, so importing a sibling `.jsx` file does not
work. Define components inline in the page, or use `elements.js`.

## Callouts

GitHub-style admonitions work in both `.md` and `.mdx`:

```md
> [!NOTE]
> Body text.

> [!TIP]
> Also `[!IMPORTANT]`, `[!WARNING]` and `[!CAUTION]`.
```

The type is case-insensitive. Text after the marker becomes part of the body,
not a custom title, and an unknown type such as `[!QUESTION]` stays a plain
blockquote.

## Queries

`ariel.queries.json` in the docs folder configures named, server-side requests
against other services. See the project README for the schema; a page calls
`GET /api/query/<name>` and never passes a URL.
