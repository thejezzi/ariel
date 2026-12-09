package docs

import (
	"strings"
	"testing"
)

func TestBuildSearchDocuments(t *testing.T) {
	site := &SiteData{Tree: []*DocNode{{Kind: "file", RoutePath: "guide"}}}
	page := &PageData{
		Title: "Guide", RoutePath: "guide",
		HTML: `<h1 id="guide"><a href="#guide">Guide</a></h1>` +
			`<pre><code><span>otdsversion mismatch</span></code></pre>` +
			`<pre class="mermaid">graph TD; A-->B</pre>`,
		TableOfContents: []TOCEntry{{Depth: 1, Text: "Guide", ID: "guide"}},
	}
	documents := BuildSearchDocuments(site, []*PageData{page})
	if len(documents) != 1 {
		t.Fatalf("documents = %d", len(documents))
	}
	if !strings.Contains(documents[0].BodyText, "otdsversion mismatch") {
		t.Fatalf("body = %q", documents[0].BodyText)
	}
	if strings.Contains(documents[0].BodyText, "graph TD") {
		t.Fatalf("mermaid leaked into search: %q", documents[0].BodyText)
	}
	if documents[0].TableOfContents[0].Text != "Guide" {
		t.Fatalf("toc = %#v", documents[0].TableOfContents)
	}
}

func TestAnnotateBrokenLinks(t *testing.T) {
	page := &PageData{
		RoutePath: "guide",
		HTML: `<a href="/missing">Missing</a>` +
			`<a href="/other#unknown">Anchor</a>` +
			`<a href="/other#known">Known</a>`,
	}
	other := &PageData{RoutePath: "other", AnchorIDs: []string{"known"}}
	result := AnnotateBrokenLinks(page, []*PageData{page, other}, nil)
	assertContains(t, result.HTML, `data-link-error="missing-page"`)
	assertContains(t, result.HTML, `data-link-error="missing-anchor"`)
	assertContains(t, result.HTML, `<a href="/other#known">Known</a>`)
}
