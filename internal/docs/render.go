package docs

import (
	"os"
	"path/filepath"
	"strings"
)

func RenderDocument(filePath, routePath string) (*PageData, error) {
	sourceBytes, err := os.ReadFile(filePath)
	if err != nil {
		return nil, err
	}
	if strings.EqualFold(filepath.Ext(filePath), ".mdx") {
		return renderMDXDocument(filePath, routePath, filepath.Dir(filePath))
	}
	content, frontmatter, frontmatterOffset := splitFrontmatter(string(sourceBytes))
	content, lineMap := hoistReferenceDefinitions(content)
	htmlSource, err := renderMarkdown(content, lineMap, frontmatterOffset)
	if err != nil {
		return nil, err
	}
	htmlSource, err = postProcessHTML(htmlSource, routePath)
	if err != nil {
		return nil, err
	}
	title := TitleFromName(filepath.Base(filePath))
	if configured, ok := frontmatter["title"].(string); ok {
		title = configured
	}
	return &PageData{
		Title: title, RoutePath: routePath, SourcePath: filePath, HTML: htmlSource,
		TableOfContents: ExtractTableOfContents(htmlSource),
		AnchorIDs:       ExtractAnchorIDs(htmlSource), Nav: pageNav(frontmatter, routePath),
	}, nil
}
