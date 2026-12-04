# Content Model

Ariel renders whatever `.md` and `.mdx` files it finds; the only contract is the
folder itself. The rest is a convention that keeps a docs set navigable.

## Every document should be one of these

- **Guide** (task oriented) — how do I do this?
- **Concept** (understanding oriented) — how does this work?
- **Tutorial** (step-by-step oriented) — walk me through it once
- **Reference** (exact lookup oriented) — what are the flags, keys, defaults?

## Minimal page contract

Each page should include:

- a clear `h1` title
- 1–2 sentence intro
- structured sections (`##`)
- at least one concrete artifact (table, code, or diagram)

## How files become pages

| source | becomes |
|---|---|
| `docs/guides/install.md` | route `guides/install` |
| `docs/api.mdx` | route `api`, rendered as MDX |
| `docs/README.md` | route `README`, the start page |
| `docs/media/logo.svg` | `/docs-assets/media/logo.svg` |
| other file types | ignored by the tree, still servable from `/docs-assets` |

- Frontmatter `title` replaces the generated one; otherwise the file name is
  title-cased (`theme-customization` → "Theme Customization").
- A `.order` file controls sibling order; otherwise `README` first, then
  alphabetical.
- Anything excluded with `--exclude` disappears from the tree, the search index
  and the export alike.

## Frontmatter

```md
---
title: Install guides
previous: intro.md
next: ../reference/cli.md
---
```

`previous` and `next` take a relative `.md`/`.mdx` path or a bare route, and
`false` removes the button. Details in
[Configuration](../reference/configuration.md).
