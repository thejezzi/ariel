package docs

import (
	"regexp"
	"strings"
)

var (
	mermaidBlockPattern = regexp.MustCompile(`(?s)<pre class="mermaid".*?</pre>`)
	codeBlockPattern    = regexp.MustCompile(`(?s)<code.*?</code>`)
	styleBlockPattern   = regexp.MustCompile(`(?s)<style.*?</style>`)
	scriptBlockPattern  = regexp.MustCompile(`(?s)<script.*?</script>`)
	htmlTagPattern      = regexp.MustCompile(`<[^>]+>`)
	whitespacePattern   = regexp.MustCompile(`\s+`)
)

// HTMLToPlainText keeps code searchable without splitting highlighted tokens.
func HTMLToPlainText(source string) string {
	text := mermaidBlockPattern.ReplaceAllString(source, " ")
	text = codeBlockPattern.ReplaceAllStringFunc(text, func(code string) string {
		return " " + htmlTagPattern.ReplaceAllString(code, "") + " "
	})
	text = styleBlockPattern.ReplaceAllString(text, " ")
	text = scriptBlockPattern.ReplaceAllString(text, " ")
	text = htmlTagPattern.ReplaceAllString(text, " ")
	replacer := strings.NewReplacer(
		"&nbsp;", " ", "&amp;", "&", "&lt;", "<", "&gt;", ">",
		"&quot;", `"`, "&#39;", "'",
	)
	return strings.TrimSpace(whitespacePattern.ReplaceAllString(replacer.Replace(text), " "))
}

// BuildSearchDocuments indexes only pages that are present in the site tree.
func BuildSearchDocuments(site *SiteData, pages []*PageData) []SearchDocument {
	visible := make(map[string]bool)
	for _, node := range FlattenFiles(site.Tree) {
		visible[node.RoutePath] = true
	}
	result := make([]SearchDocument, 0, len(pages))
	for _, page := range pages {
		if !visible[page.RoutePath] {
			continue
		}
		headings := make([]string, len(page.TableOfContents))
		toc := make([]SearchHeading, len(page.TableOfContents))
		for index, entry := range page.TableOfContents {
			headings[index] = entry.Text
			toc[index] = SearchHeading{Text: entry.Text, ID: entry.ID}
		}
		result = append(result, SearchDocument{
			ID: page.RoutePath, Title: page.Title, RoutePath: page.RoutePath,
			Headings: headings, TableOfContents: toc, BodyText: HTMLToPlainText(page.HTML),
		})
	}
	return result
}
