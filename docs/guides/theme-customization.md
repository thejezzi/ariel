# Theme Customization

## Built-in themes

The Settings menu (`Cmd/Ctrl+,`) offers:

- **System** — follows `prefers-color-scheme` and switches live when the OS does
- **Light**
- **Dark**
- **Dracula**
- **Tokyo Night**
- **Catppuccin**
- **Sublime**

The choice is stored in `localStorage` under `docs-renderer-theme`. Switching a
theme also re-renders Mermaid diagrams, because they bake their colors into the
SVG.

## Design tokens

Everything that changes per theme is a CSS variable on `<html>`, defined twice:
once in `:root` (light, dark) and once per custom theme
(`html.theme-dracula`, `html.theme-tokyo-night`, …) in `src/client/styles.css`.

| token | use |
|---|---|
| `--app-bg` | page and control background |
| `--app-fg` | body text |
| `--app-strong` | headings, emphasized text, active labels |
| `--app-muted` | secondary text, icon buttons |
| `--app-faint` | the quietest text |
| `--app-border` | every separator and outline |
| `--app-surface-hover` | hover and pressed states |
| `--app-code-bg` | code blocks |
| `--app-code-inline-bg`, `--app-code-inline-fg` | inline code |
| `--app-link`, `--app-link-hover` | links |
| `--app-accent` | accent marks |
| `--app-highlight-bg`, `--app-highlight-fg`, `--app-highlight-current-bg` | search hits and the anchor flash |

Components read these variables instead of Tailwind color classes, so a new
theme only needs a token block — no component changes.

## Adding a theme

1. Add the class and its tokens in `src/client/styles.css`: `html.theme-<name>`
   at the top, and a `html.theme-<name>` token block at the bottom.
2. Register the class in `CUSTOM_THEME_CLASSES`, and in `CUSTOM_DARK_THEMES` for
   a dark theme, in `src/client/app.js`.
3. Add the syntax colors: a key in `SHIKI_THEME_KEYS` and a mapping in
   `getShikiThemeKey`, plus a `shiki-theme-<key>` rule group in `styles.css`.
4. Add the Shiki theme name to `prettyCodeOptions.theme` in `src/render.ts`.
5. Add the `<option>` in `src/client/index.html`.

Keep spacing and typography identical, swap only colors, and check contrast in
code blocks and link hovers.
