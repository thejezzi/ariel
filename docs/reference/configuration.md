# Configuration Reference

## Page frontmatter

Optional YAML block at the top of a page, fenced by `---`:

```md
---
title: Install guides
previous: intro.md
next: ../reference/cli.md
---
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

## Theme persistence

Selected theme is stored in browser localStorage.

| key | description |
|---|---|
| `docs-renderer-theme` | currently selected UI theme |

## Search

Ariel exposes a local search index to the browser and supports:

- click-to-open centered search UI
- `/` keyboard shortcut
- `Cmd/Ctrl+K` keyboard shortcut
- result highlighting in titles and snippets
- persistent in-page highlights until manually cleared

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
