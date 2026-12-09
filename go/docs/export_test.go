package docs

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestExportStaticWritesSelfContainedSite(t *testing.T) {
	root := t.TempDir()
	writeTestFiles(t, root, map[string]string{
		"README.md":         "# Home\n\nVisible body.\n\n![Logo](media/logo.svg)\n",
		"guides/install.md": "# Install\n\nRun it.\n",
		"drafts/wip.md":     "# Wip\n\nSecret drafting notes.\n",
		"media/logo.svg":    `<svg xmlns="http://www.w3.org/2000/svg"/>`,
	})
	outputFile := filepath.Join(root, "out", "docs.html")
	noMermaid := ""
	result, err := ExportStatic(ExportOptions{
		DocsDir: root, OutputFile: outputFile, Exclude: []string{"drafts"}, Mermaid: &noMermaid,
	})
	if err != nil {
		t.Fatal(err)
	}
	if result.Pages != 2 || result.Assets != 1 {
		t.Fatalf("result = %#v", result)
	}
	content, err := os.ReadFile(outputFile)
	if err != nil {
		t.Fatal(err)
	}
	html := string(content)
	assertContains(t, html, "window.__DOCS_DATA__")
	assertContains(t, html, "data:image/svg+xml;base64,")
	assertContains(t, html, "Visible body.")
	if strings.Contains(html, "Secret drafting notes.") {
		t.Fatal("excluded page leaked into export")
	}
	if strings.Contains(html, `src="/assets/app.js"`) {
		t.Fatal("external client script survived export")
	}
	data := extractExportData(t, html)
	if len(data.Pages) != 2 || len(data.Search) != 2 {
		t.Fatalf("export data = %#v", data)
	}
	if _, exists := data.Pages[0]["sourcePath"]; exists {
		t.Fatal("sourcePath leaked into export")
	}
}

func TestExportStaticBundlesElements(t *testing.T) {
	root := t.TempDir()
	writeTestFiles(t, root, map[string]string{
		"README.md":   "# Home\n",
		"elements.js": "customElements.define('x-note', class extends HTMLElement {});\n",
	})
	noMermaid := ""
	_, err := ExportStatic(ExportOptions{
		DocsDir: root, OutputFile: filepath.Join(root, "docs.html"), Mermaid: &noMermaid,
	})
	if err != nil {
		t.Fatal(err)
	}
	content, err := os.ReadFile(filepath.Join(root, "docs.html"))
	if err != nil {
		t.Fatal(err)
	}
	assertContains(t, string(content), `data-elements="data:text/javascript;base64,`)
}

func TestExportStaticHonorsGitIgnores(t *testing.T) {
	root := t.TempDir()
	writeTestFiles(t, root, map[string]string{
		"README.md":  "# Home\n",
		"ignored.md": "# Ignored\n",
		".gitignore": "ignored.md\n",
	})
	runGit(t, root, "init", "-q")
	noMermaid := ""
	result, err := ExportStatic(ExportOptions{
		DocsDir: root, OutputFile: filepath.Join(root, "docs.html"),
		RespectGitIgnore: true, Mermaid: &noMermaid,
	})
	if err != nil {
		t.Fatal(err)
	}
	if result.Pages != 1 {
		t.Fatalf("pages = %d", result.Pages)
	}
}

type exportedData struct {
	Pages  []map[string]any `json:"pages"`
	Search []SearchDocument `json:"search"`
}

func extractExportData(t *testing.T, source string) exportedData {
	t.Helper()
	prefix := `<script>window.__DOCS_DATA__ = `
	start := strings.Index(source, prefix)
	if start < 0 {
		t.Fatal("missing export data")
	}
	source = source[start+len(prefix):]
	end := strings.Index(source, ";</script>")
	if end < 0 {
		t.Fatal("unterminated export data")
	}
	var data exportedData
	if err := json.Unmarshal([]byte(source[:end]), &data); err != nil {
		t.Fatal(err)
	}
	return data
}
