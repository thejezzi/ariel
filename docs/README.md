---
title: Introduction
---

# Introduction

Ariel renders a plain `docs/` folder as a browsable, searchable site — the app
you are reading right now is its own documentation.

## Quick start

```bash
go install github.com/thejezzi/ariel/cmd/ariel@latest
ariel ./docs
```

Ariel serves the folder on [http://localhost:3232](http://localhost:3232) and
opens the browser. Point it at a different folder or a single file instead:

```bash
ariel my/project/with/docs
ariel docs/guides/getting-started.mdx
```

A bare `ariel` looks for `docs/` in the current folder, but only when
the folder itself holds no Markdown — a root `README.md` (as in this repo) wins
and the folder is served as-is.

## What this docs set contains

- **Guides** — setup and the visual system
- **Concepts** — the content model and the three-column shell
- **Tutorials** — add a section, then publish it
- **Reference** — CLI flags, config keys and Markdown support

## Architecture sketch

```mermaid
flowchart LR
  Docs[Markdown/MDX files] --> Scanner[Tree scanner]
  Scanner --> Renderer[Markdown + MDX renderer]
  Renderer --> UI[Docs web UI]
  UI --> Search[Search index]
  Renderer --> Export[Single-file HTML]
```

## Reading path

1. Start with **Guides / Getting Started**
2. Continue with **Concepts / Information Architecture**
3. Use **Reference** while implementing

## Everyday shortcuts

| action | keys |
|---|---|
| open search | `/` or `Cmd/Ctrl+K` |
| next / previous match | `n` / `N`, `F3` / `Shift+F3`, `Cmd/Ctrl+G` |
| clear highlights | `Esc` |
| open settings | `Cmd/Ctrl+,` |
| shortcut list | `?` |
| close menu, search or dialog | `Esc` |
