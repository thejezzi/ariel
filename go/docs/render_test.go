package docs

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func renderTestPage(t *testing.T, source string) *PageData {
	t.Helper()
	filePath := filepath.Join(t.TempDir(), "guide.md")
	if err := os.WriteFile(filePath, []byte(source), 0o644); err != nil {
		t.Fatal(err)
	}
	page, err := RenderDocument(filePath, "guide")
	if err != nil {
		t.Fatal(err)
	}
	return page
}

func TestRenderDocumentFrontmatterHeadingsAndLinks(t *testing.T) {
	page := renderTestPage(t, `---
title: Install Guide
next: advanced.md
previous: false
---

# Install

See [Advanced](advanced.md#setup).

![Logo](media/logo.svg)

## Setup

Run it.
`)
	if page.Title != "Install Guide" {
		t.Fatalf("title = %q", page.Title)
	}
	if page.Nav == nil || page.Nav.Next.Route == nil || *page.Nav.Next.Route != "advanced" {
		t.Fatalf("next override = %#v", page.Nav)
	}
	if page.Nav.Previous.Route != nil {
		t.Fatalf("previous override = %#v", page.Nav.Previous)
	}
	assertContains(t, page.HTML, `<h1 id="install"`)
	assertContains(t, page.HTML, `<a href="#install">Install</a>`)
	assertContains(t, page.HTML, `href="/advanced#setup"`)
	assertContains(t, page.HTML, `src="/docs-assets/media/logo.svg"`)
	if len(page.TableOfContents) != 2 || page.TableOfContents[1].ID != "setup" {
		t.Fatalf("toc = %#v", page.TableOfContents)
	}
}

func TestRenderDocumentGFMMermaidAdmonitionAndCode(t *testing.T) {
	page := renderTestPage(t, "# Features\n\n"+
		"| A | B |\n| --- | --- |\n| 1 | 2 |\n\n"+
		"> [!NOTE]\n> Remember this.\n\n"+
		"```mermaid\ngraph TD\n A-->B\n```\n\n"+
		"```go\nfunc main() {}\n```\n")
	assertContains(t, page.HTML, "<table>")
	assertContains(t, page.HTML, `class="admonition admonition-note"`)
	assertContains(t, page.HTML, `class="admonition-label"`)
	assertContains(t, page.HTML, `class="mermaid"`)
	assertContains(t, page.HTML, `data-mermaid-source=`)
	assertContains(t, page.HTML, "--shiki-light:")
	assertContains(t, page.HTML, "--shiki-dark:")
	if strings.Contains(page.HTML, "--shiki-light:#ffffff") {
		t.Fatalf("light code theme contains unreadable white foreground tokens:\n%s", page.HTML)
	}
}

func TestRenderDocumentHoistsGluedReferenceDefinition(t *testing.T) {
	page := renderTestPage(t, "# Ref\n\nSee [target][1].\n[1]: https://example.com\n")
	assertContains(t, page.HTML, `href="https://example.com"`)
}

func TestRenderDocumentRendersMDXComponents(t *testing.T) {
	root := t.TempDir()
	filePath := filepath.Join(root, "component.mdx")
	source := "import Badge from \"./Badge.jsx\"\n\n# Hello\n\n<Badge>inside</Badge>\n"
	component := "export default function Badge({ children }) " +
		"{ return <span className=\"badge\">{children}</span>; }\n"
	if err := os.WriteFile(filePath, []byte(source), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "Badge.jsx"), []byte(component), 0o644); err != nil {
		t.Fatal(err)
	}
	page, err := RenderDocument(filePath, "component")
	if err != nil {
		t.Fatal(err)
	}
	assertContains(t, page.HTML, `<span class="badge">inside</span>`)
}

func TestExcludeMatcher(t *testing.T) {
	matches := CreateExcludeMatcher([]string{"drafts", "**/*.tmp.md", "*.md"})
	cases := map[string]bool{
		"README.md": true, "guides/intro.md": false, "a/drafts/x.md": true,
		"guides/old.tmp.md": true, "guides/old.md": false,
	}
	for path, expected := range cases {
		if got := matches(path); got != expected {
			t.Errorf("matches(%q) = %v, want %v", path, got, expected)
		}
	}
}

func assertContains(t *testing.T, value, substring string) {
	t.Helper()
	if !strings.Contains(value, substring) {
		t.Fatalf("missing %q in:\n%s", substring, value)
	}
}
