# docs-renderer

Local documentation renderer for a simple `docs/` folder.

## Features

- Markdown and MDX support, including components imported from sibling files
- Mermaid diagrams with expand and fullscreen (pan and zoom); images open full size on click
- Tables with expand, a fullscreen view and a header that pins while you scroll
- Syntax highlighting with a copy button per code block
- Sidebar tree from directory structure, collapsible into a narrow rail
- `.order` files for explicit ordering
- Start page resolved from the highest-level `README.md`
- Local full-text search with keyboard shortcuts, `n`/`N` match stepping and a `?` shortcut list
- Hover previews for internal links (target page, heading, excerpt)
- Static HTML export for offline reading (`docs-renderer render`)
- Settings menu for review mode, live reload, page width and theme
- Live updates behind `--watcher`: a save swaps the page in place, keeping your scroll position
- GitHub-style admonitions such as `> [!NOTE]`, with an icon per type
- Broken internal link warnings with inline indicators
- Custom logo via `ariel.config.json`
- CLI starts a local webserver and opens the browser

## Install

Run version 1.1.0 directly with npx. The launcher downloads the matching Go
release for your platform and verifies its SHA-256 checksum:

```bash
npx --yes github:[REDACTED]/ariel
```

Install the same command with Go:

```bash
go install github.com/thejezzi/ariel/cmd/ariel@v1.1.0
```

For a source checkout, `make go` builds `bin/ariel` without requiring an
npm build. The generated client assets are already included.

Markdown works without Node. MDX, `elements.js`, queries and browser login use
the packaged Node bridge. npx configures it automatically. For `go install`,
install it globally when you need those features:

```bash
npm install -g github:[REDACTED]/ariel#v1.1.0
```

## Use

If your current folder contains `./docs` and no Markdown of its own, just run:

```bash
ariel
```

A folder that has documentation at its root is served as-is instead, so point
the CLI at the subfolder explicitly:

```bash
ariel ./docs
```

You can also point it at either:

- a docs folder directly, or
- a project folder that contains `docs/`
- a single `.md` / `.mdx` file (single-file mode renders only that file)

Examples:

```bash
ariel .
ariel my/docs/folder
ariel my/project/with/docs
ariel docs/guides/install.md   # single-file mode
```

In single-file mode the nearest `docs/` ancestor is used as the docs directory,
so the file's natural route is preserved (e.g. `docs/guides/install.md` is served
at `/guides/install`). If no `docs/` ancestor exists, the file's parent folder
becomes the docs directory and the route is the file basename.

Only `.md` and `.mdx` files are supported in single-file mode; other files exit
with a clear error.

## Excluding files and folders

`--exclude` (or `-e`) leaves files, folders or globs out of the site, relative
to the docs folder. Repeat it for several patterns:

```bash
ariel --exclude drafts --exclude "**/*.tmp.md"
ariel render docs.html --exclude drafts
```

- A plain name (`drafts`, `CHANGELOG.md`) matches at any depth.
- A pattern with `/` or `*` matches the whole relative path, so `*.md` only hits
  top-level files and `guides/*` covers that folder.
- Excluded folders are never read, so excluding a large folder also makes the
  start faster.
- The sidebar, search index and static export all follow the same list. If the
  start page is excluded, the next page becomes the start page.

`--git` (`-g`) does the same with Git's own rules. It works in the server and
in the export:

```bash
ariel docs --git
ariel render docs.html --git
```

It reads every `.gitignore` plus the configured excludes such as
`core.excludesFile`, so `--exclude` is only needed for rules Git does not know.

## Settings

The button next to the collapse toggle at the bottom of the nav opens the
**Settings** menu (`Cmd/Ctrl+,`), which holds every control:

- **Review mode** — off by default. Switching it on enables commenting on selected
  text, tables, images, code blocks and diagrams, plus the overview and the
  markdown export. The choice is stored under `docs-renderer-review-mode`.
- **Live reload** — Auto / On click / Off; see below. Hidden without `--watcher`.
- **Width** — Expanded (the default) drops the width caps so the text grows up to
  the "On this page" column; Compact keeps the reading column. Stored under
  `docs-renderer-width`. While the page is expanded, the per-artifact **Expand**
  button is hidden: there is no wider column left to break out into.
- **Theme** — System, Light, Dark, Dracula, Tokyo Night, Catppuccin, Sublime.
  Stored under `docs-renderer-theme`.

Clicking the logo at the top of the nav jumps to the start page.

## Live reload

Watching is opt-in:

```bash
ariel docs --watcher
```

Without the flag nothing is watched and the Live reload row is gone. Watching a
large docs folder costs file descriptors and wakes up on every save, so it is not
on by default.

With the flag there are three modes:

- **Auto** — a changed file swaps the page in place: no page load, so the scroll
  position and the open menu stay as they are. New pages also land in the
  search index.
- **On click** — a change to the page you are reading shows a "Docs changed —
  click to reload" banner; clicking it applies the update and dismisses the
  banner. A change that lands during that refresh gets its own banner. Edits to
  other pages raise nothing here, and opening another page applies them, so the
  banner only ever appears when it would actually change what you see.
- **Off** — changes are ignored.

The choice is stored in `localStorage` under `docs-renderer-reload-mode`.

## Collapsing the nav

The panel button at the bottom left of the nav folds it into a narrow rail and
the content takes the freed column. The rail keeps the collapse and settings
buttons, so nothing becomes unreachable. The choice is remembered under
`docs-renderer-nav`. On a phone the nav is an overlay instead, opened with the
**Menu** button above the page.

Pick a port explicitly:

```bash
ariel --port 3232
ariel my/project/with/docs --port 4567
ariel docs/guides/install.md --port 4567
```

If the requested port is already occupied, the CLI automatically falls back to a free port and tells you which one it chose.

## Static export

Write the whole site to a single HTML file you can keep and open offline:

```bash
ariel render my-docs.html
ariel render my-docs.html my/project/with/docs
ariel render my-docs.html docs/guides/install.md   # single file
ariel render my-docs.html --git                 # respect Git ignore rules
```

The file is self-contained: CSS, the app, every page, the search index, local
images and the logo are inlined, so there is no `assets/` folder and nothing to
download. Pass `-g` or `--git` from a Git working tree to omit Git-ignored
pages, including rules from configured excludes such as `core.excludesFile`.
Navigation uses `#/route` links. The Mermaid build is inlined on first export
(cached under `~/.cache/docs-renderer`) so diagrams also work
without a network. Opening the file directly works; review mode, live reload
and the "Processing links…" step are not part of an export.

With `npx` from GitHub:

```bash
npx --yes github:thejezzi/ariel render docs.html my/project
```

With `npx` from a local repo path later:

```bash
npx /link/to/my/repo
npx /link/to/my/repo my/docs/folder
npx /link/to/my/repo my/project/with/docs --port 3232
npx /link/to/my/repo docs/guides/install.md
```

Directly from GitHub via `prepare`:

```bash
npx --yes github:thejezzi/ariel
npx --yes github:thejezzi/ariel my/project
npx --yes github:thejezzi/ariel ./docs --port 3232
npx --yes github:thejezzi/ariel my/project --port 3232
npx --yes github:thejezzi/ariel docs/guides/install.md
```

Or during development:

```bash
npm run dev
```

## Go implementation

Go is the default implementation as of version 1.0.0. Version 1.1.0
renames the command from `ariel-go` to `ariel` and moves the packages to the
standard Go layout. The TypeScript renderer
remains available for reference and parity testing. MDX, elements bundling and
browser login execute the existing JavaScript implementations through a Node
helper. The architecture and the `npm run parity` measurement are documented
in [GO_PORT.md](GO_PORT.md).

## Docs structure

- Any `.md` or `.mdx` file becomes a route
- Directories become sidebar sections
- Add a `.order` file in any directory to control file/folder order
- Frontmatter `title` overrides the generated page title
- Frontmatter `previous` / `next` override the automatic Previous/Next nav (`false` removes a button)
- Internal links to missing pages or missing heading anchors are marked inline
- GitHub-style admonitions are supported

Admonition example:

```md
> [!NOTE]
> This note renders as a styled callout with an icon.

> [!QUESTION]
> An unknown type keeps its own word as the label.
```

`note`, `tip`, `important`, `warning` and `caution` (plus their spellings `info`
and `danger`) show an icon and take the type's accent colour. Any other type
renders as a custom callout with its word visible and a neutral colour. See the
[configuration reference](docs/reference/configuration.md#callouts).

Example `.order`:

```txt
README.md
guides
api.mdx
```

## Development

```bash
npm test
npm run build
```

## Playwright MCP

Installed locally:

```bash
npm run mcp:playwright
```

It exposes an MCP endpoint at `http://localhost:8931/mcp`. A client config looks
like this:

```json
{
  "mcpServers": {
    "playwright": { "url": "http://localhost:8931/mcp" }
  }
}
```

## Global-ish local execution

After building, you can also use:

```bash
npm link
docs-renderer
docs-renderer my/docs/folder
docs-renderer my/project/with/docs --port 3232
```

## Packaging notes

- `prepare` runs the build automatically when installed from GitHub
- path resolution is based on the caller directory (`INIT_CWD`), so `npx` from GitHub/local packages uses your working directory, not the temporary install directory
- if the requested port is already busy, the CLI automatically switches to a free port instead of failing or accidentally talking to another already-running instance
- published/git-installed package contents are limited to the files needed to run the CLI

## Queries against other services (optional)

A docs folder can ship `ariel.queries.json`. Pages ask ariel for a named query, ariel runs it
server-side (no CORS) and returns the JSON. Pages never pass a URL, so this is not an open proxy.
Only localhost browsers may use it. Run with `playwright` installed if a service needs a login.

```json
{
  "services": {
    "api": { "url": "https://api.example", "auth": { "env": "API_TOKEN" } },
    "web": { "url": "https://web.example", "session": true, "loginPathPrefix": "/sso", "headers": { "x-foo": "1" } }
  },
  "queries": {
    "errors": { "service": "api", "method": "POST", "path": "/search",
      "body": { "q": "supplier:${va}" }, "params": { "va": "[A-Z]{3}" } }
  }
}
```

- `GET /api/query/<name>?va=COR` runs the query. Parameters must match their regex completely.
- `auth.env` names an environment variable holding the token (never stored in the repo).
- `session: true` services redirect to a login. `POST /api/login/<service>` opens a browser window,
  and the cookies stay in memory. `loginPathPrefix` marks paths that still belong to the login flow.
- The login opens in the default browser of whoever runs ariel, without any download:
  Firefox, Zen, LibreWolf and Waterfox are opened as-is, and ariel reads the session cookies for
  the service host from that browser's profile. Chrome, Edge and Brave are started through
  Playwright; Safari and Chromium forks without a channel fall back to Chrome.
- If the docs folder contains `elements.js`, ariel loads it from `/docs-assets/elements.js`.
  Use it to register custom elements for MDX pages. A static export bundles the file with
  its imports and carries it as a data URL, so custom elements upgrade there too. Styles,
  images and literal `/docs-assets/` data paths an element imports or fetches are inlined
  as well; `/api/query/…` endpoints cannot exist in a file, so those elements render their
  empty state offline.
- Raw HTML works in `.md` (via `rehype-raw`, Markdown inside it still parses) and in
  `.mdx` as JSX — use `className`, not `class`.
- An `.mdx` page can import a component next to it (`import Card from "./components/Card.jsx"`),
  including `.tsx`/`.ts` and nested imports. The graph is bundled into the page, so the
  static export stays one file. A `.css` import lands as a `<style>` in that page, an
  imported image becomes a data URL. Component state is not kept: pages render once to
  static markup, so interactivity belongs in `elements.js`.

## Logo (optional)

By default, ariel shows its own logo at the top of the sidebar. To use a custom logo, add
`ariel.config.json` to your docs folder with a path relative to that folder:

```json
{
  "logo": "assets/logo.svg"
}
```

Both the local server and the static HTML export pick it up automatically. Paths that
resolve outside the docs folder, or do not point at a file, are ignored and the bundled
logo stays. `.svg`, `.png`, `.jpg`/`.jpeg`, `.gif`, `.webp`, `.avif` and `.ico` work; the
export inlines the file as a data URL, so a custom logo needs no `assets/` folder either.
The logo is a button that jumps to the start page.
