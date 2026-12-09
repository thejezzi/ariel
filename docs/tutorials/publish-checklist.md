# Publish Checklist

Use this before sharing docs broadly.

## Content

- [ ] the sidebar order is intentional (`.order` files, no stray files)
- [ ] every page has one `h1` and sections as `##`
- [ ] code blocks are fenced with a language, so they highlight
- [ ] diagrams render in both light and dark themes
- [ ] no `TODO` or placeholder text left behind

## Links and navigation

- [ ] no inline broken-link markers on any page
- [ ] `previous`/`next` frontmatter points at pages that exist
- [ ] the start page (`README.md`) reads as an entry point
- [ ] folder routes open the page you expect

## Search

- [ ] the obvious terms for each page find it
- [ ] excluded folders do not show up in results

## Static export

- [ ] `ariel render out.html` reports the expected page count
- [ ] `out.html` opens from the filesystem with no console errors
- [ ] images and the logo still show (they are inlined as data URLs)
- [ ] diagrams render; the Mermaid build was inlined on export

## Packaging

- [ ] `go test ./...` and `npm test` pass
- [ ] `npm run build` succeeds from a clean checkout
- [ ] the version in `package.json` matches what you announce
