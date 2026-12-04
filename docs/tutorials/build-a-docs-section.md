# Build a Docs Section

A short walkthrough: add a section, control its order, and check it.

## Step 1 — create the folder

```bash
mkdir -p docs/operations
```

## Step 2 — add content

```bash
cat > docs/operations/overview.md <<'EOF'
# Operations overview

How the service runs day to day.
EOF

cat > docs/operations/runbook.md <<'EOF'
# Runbook

What to do when the pager goes off.
EOF
```

## Step 3 — control the order

Create `docs/operations/.order`:

```txt
overview.md
runbook.md
```

Anything not listed follows alphabetically. A `README.md` in the folder is used
as its entry point; without it, the first entry in `.order` is.

## Step 4 — check it in the sidebar

Run ariel from the project root:

```bash
node dist/cli.js . --watcher
```

The new **Operations** section appears in the nav. With `--watcher`, edits to
either file land in the open page without a reload. Without it, restart the
server.

## Step 5 — wire it into the tree

Folders sort alphabetically unless the root `.order` names them. To place the
section deliberately, add it to `docs/.order`:

```txt
README.md
guides
concepts
operations
tutorials
reference
```

## Step 6 — verify before you share

- `/operations` opens `overview` (first page of the folder)
- both pages show up in search (`/` or `Cmd/Ctrl+K`)
- no inline broken-link markers on either page
- `node dist/cli.js render /tmp/docs.html` includes the section
