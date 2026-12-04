# Information Architecture

Ariel's shell has three columns once the window is wide enough:

1. **Left:** hierarchy navigation
2. **Center:** article content
3. **Right:** section TOC ("On this page")

Below `lg` the left column becomes an overlay behind the **Menu** button, and
below `xl` the right column is dropped.

## Why this structure works

- the left rail answers *where am I in the docs tree?*
- the center answers *what is this topic?*
- the right rail answers *where in this page am I?*
- breadcrumbs above the article repeat the tree path once the nav is collapsed

## Where things live

| element | position |
|---|---|
| logo and home link | top of the nav |
| search trigger | below the logo |
| page tree | middle, scrolls on its own |
| collapse and settings | bottom of the nav |

## Trade-offs

- very wide sidebars reduce reading width
- very narrow sidebars break long labels
- card-heavy designs add cognitive noise, so the layout uses separators instead

## Collapsing

The collapse button folds the nav into a narrow rail and the content takes the
freed column. The rail keeps the collapse and settings buttons, so nothing
becomes unreachable; the settings menu opens to the right instead of the left.
The state persists under `docs-renderer-nav`.
