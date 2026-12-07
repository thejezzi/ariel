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
| `docs-renderer-width` | `expanded` (default) or `compact` reading width; expanded hides the per-artifact Expand buttons |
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
static export bundles the file first — including its own imports — and carries
the result as a data URL, so custom elements upgrade there too.

Everything an element reaches for travels inside the export, so a page looks the
same served and offline:

| what the element does | export |
|---|---|
| `import "./el/thing.js"` | inlined into the bundle |
| `import "./a.css"` | becomes a `<style>` in the document |
| `import icon from "./x.svg"` | becomes a data URL |
| `fetch("/docs-assets/data/x.json")` | the path is rewritten to a data URL |

Two limits remain, both structural:

- A path **built at runtime** (`\`/docs-assets/${name}.json\``) cannot be
  rewritten; only literal paths are. Pass data in as a component attribute
  instead, or keep the file reachable next to the export.
- **Server endpoints** cannot exist in a file. An element that calls
  `/api/query/<name>` or `/api/login/<service>` renders its empty state in the
  export. That is why a page with a live query looks different from one that
  only uses local data.

## MDX and inline HTML

| source | works in `.md` | works in `.mdx` |
|---|---|---|
| Markdown | yes | yes |
| raw HTML block or inline tag | yes | yes |
| JSX component defined in the same file | no | yes |
| `import` of a sibling file | no | yes |
| `import` of an asset (`.svg`, `.css`, …) | no | yes |
| custom element from `elements.js` | yes | yes |

Inline raw HTML in `.md` goes through `rehype-raw`, so `<kbd>`, `<span>`,
`<details>` and friends stay as written and Markdown inside them still parses.
Attributes keep their HTML spelling (`class`, not `className`).

In `.mdx`, files are compiled and run through React, so the same tags work but
must be valid JSX: `class` logs a React warning and is dropped — use
`className`.

### Importing components

An `.mdx` page may import a component that sits next to it:

```mdx
import Card from "./components/Card.jsx"

# Page

<Card title="From a file">Body with **markdown** inside.</Card>
```

`.jsx`, `.tsx`, `.ts`, `.js` and `.mdx` are supported, including nested imports
between them. The import graph is bundled with the page, so nothing is fetched
at runtime and a static export stays a single file. Markdown inside the
component still renders as markup.

A `.css` import is inlined as a `<style>` element in that page, so it applies
where the component is used and disappears when the reader navigates away. An
imported image or font becomes a data URL.

Imports resolve against the page's own folder, not the docs root. A bare import
such as `import { useState } from "react"` resolves from the installed packages;
anything else is looked up on disk. A missing file fails the render with a
message naming the specifier.

Component state does not survive the export: pages are rendered to static
markup once, so a counter renders its initial value and its click handler never
runs. Anything interactive belongs in `elements.js`, which runs in the browser.

## Callouts

GitHub-style admonitions work in both `.md` and `.mdx`:

```md
> [!NOTE]
> Body text.

> [!WARNING]
> Be careful.
```

### Recognised types

`note`, `tip`, `important`, `warning` and `caution` render as a filled box with
a border in the type's accent colour. The title row shows the type's **icon
only** — the word is kept in the markup as the accessible name, not painted.
`info` and `danger` are accepted as spellings of `note` and `caution`.

### Custom types

Any other type in the same bracket form renders as a custom callout: it shows
its own word as the visible label, takes no icon, and uses the neutral text
colour so it never looks like one of the recognised types.

```md
> [!QUESTION]
> Answered in the FAQ.
```

The type is case-insensitive, so `[!note]` and `[!Note]` are the same callout.
Text after the closing bracket belongs to the body, not the title. An
unbracketed `[!...]` inside ordinary prose stays plain text.

### Colours

The fill, border and title are the type accent mixed with the theme's own
tokens (`--app-bg`, `--app-fg`, `--app-strong`), so all seven themes and any
custom palette pick up the same rules without per-theme overrides. Border and
title stay at or above 4.5:1 against their background in every built-in theme.

## Queries

`ariel.queries.json` in the docs folder configures named, server-side requests
against other services. See the project README for the schema; a page calls
`GET /api/query/<name>` and never passes a URL.
