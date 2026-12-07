# Styling Principles

A good docs layout is optimized for reading speed, not decoration.

## Rules of thumb

### 1. Keep the type scale tight

Four sizes carry the whole UI:

| size | use |
|---|---|
| 11–13px | labels, metadata, breadcrumbs |
| 14px (`text-sm`) | nav entries, settings, controls |
| 17px | body text |
| 2rem | the page `h1` |

Sections step down from there: `h2` at 1.5rem, `h3` at 1.25rem.

### 2. Prefer structure over effects

- separators beat cards
- neutral spacing beats giant container gaps
- one consistent rhythm beats visual surprises

### 3. Optimize for scanability

- short paragraphs
- visible section headings
- predictable nav labels
- a stable "On this page" column

### 4. Let the reader take space

The reading column is capped at roughly 70 characters. Anything wider — tables,
diagrams, standalone images — gets an **Expand** toggle that breaks out to the
full main column, so the prose stays readable and the wide artifact still fits.
Diagrams open **Fullscreen**, where they can be zoomed and panned, and so does
an image when you click it; a table opens there as a scrolling view with its
header pinned.

The page itself starts **Expanded**; Compact in the settings brings the reading
column back. On the expanded width the column is already gone, so there is
nothing left to break out into and the **Expand** control is hidden.

A long table also pins its header inside the page: once the header scrolls out
of view, a fixed copy stands in at the top of the window and follows the table's
horizontal scroll, so the column labels stay readable.

### 5. Color lives in tokens

Every themed color is a CSS variable (`--app-bg`, `--app-border`, …) set once per
theme in `src/client/styles.css`. Components never hardcode a palette color, so
adding a theme is a token block, not a refactor. See
[Theme Customization](../guides/theme-customization.md).

### 6. Quiet links

Body links rely on color at rest and underline on hover, which keeps long
paragraphs calm while staying discoverable. Internal links also preview their
target on hover: path, page title, heading and a short excerpt.
