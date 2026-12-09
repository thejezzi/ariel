package docs

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	client "github.com/thejezzi/ariel/internal/client"
)

const mermaidURL = "https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.min.js"
const mermaidCacheName = "mermaid.esm.min.mjs"

// ExportOptions configures a self-contained HTML export.
type ExportOptions struct {
	DocsDir          string
	OutputFile       string
	SingleFile       string
	Exclude          []string
	RespectGitIgnore bool
	Mermaid          *string
}

// ExportResult summarizes the generated file.
type ExportResult struct {
	OutputFile string
	Pages      int
	Assets     int
}

type exportPage struct {
	Title           string     `json:"title"`
	RoutePath       string     `json:"routePath"`
	HTML            string     `json:"html"`
	TableOfContents []TOCEntry `json:"tableOfContents"`
	AnchorIDs       []string   `json:"anchorIds"`
	Nav             *PageNav   `json:"nav,omitempty"`
}

var exportedAssetPattern = regexp.MustCompile(`src="/docs-assets/([^"]+)"`)

var assetMIME = map[string]string{
	".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
	".gif": "image/gif", ".svg": "image/svg+xml", ".webp": "image/webp",
	".avif": "image/avif", ".ico": "image/x-icon", ".json": "application/json",
	".txt": "text/plain", ".csv": "text/csv", ".md": "text/markdown",
	".woff": "font/woff", ".woff2": "font/woff2",
}

// ExportStatic writes every visible page into one offline HTML file.
func ExportStatic(options ExportOptions) (*ExportResult, error) {
	site, err := BuildSiteData(options.DocsDir, BuildOptions{
		SingleFile: options.SingleFile, Exclude: options.Exclude,
		RespectGitIgnore: options.RespectGitIgnore,
	})
	if err != nil {
		return nil, err
	}
	pages, assetCount, err := renderExportPages(site)
	if err != nil {
		return nil, err
	}
	exportPages := make([]exportPage, len(pages))
	for index, page := range pages {
		exportPages[index] = exportPage{
			Title: page.Title, RoutePath: page.RoutePath, HTML: page.HTML,
			TableOfContents: page.TableOfContents, AnchorIDs: page.AnchorIDs, Nav: page.Nav,
		}
	}
	exportSite := SiteData{DocsDir: "", StartPage: site.StartPage, Tree: exportTree(site.Tree)}
	data := map[string]any{
		"site": exportSite, "startPage": site.StartPage, "pages": exportPages,
		"search": BuildSearchDocuments(site, pages),
	}
	mermaid := options.Mermaid
	if mermaid == nil {
		loaded := loadMermaid()
		mermaid = &loaded
	}
	elementsModule, err := elementsDataURL(options.DocsDir)
	if err != nil {
		return nil, fmt.Errorf("Could not bundle elements.js: %w", err)
	}
	htmlSource, err := injectExport(data, *mermaid, options.DocsDir, elementsModule)
	if err != nil {
		return nil, err
	}
	outputFile, err := filepath.Abs(options.OutputFile)
	if err != nil {
		return nil, err
	}
	if err := os.MkdirAll(filepath.Dir(outputFile), 0o755); err != nil {
		return nil, err
	}
	if err := os.WriteFile(outputFile, []byte(htmlSource), 0o644); err != nil {
		return nil, err
	}
	return &ExportResult{OutputFile: outputFile, Pages: len(pages), Assets: assetCount}, nil
}

func renderExportPages(site *SiteData) ([]*PageData, int, error) {
	files := FlattenFiles(site.Tree)
	pages := make([]*PageData, 0, len(files))
	assetCount := 0
	for _, node := range files {
		page, err := RenderDocument(node.FilePath, node.RoutePath)
		if err != nil {
			return nil, 0, fmt.Errorf("Could not render %s: %w", node.RoutePath, err)
		}
		inlined, count := inlineAssets(page.HTML, site.DocsDir)
		page.HTML = inlined
		assetCount += count
		pages = append(pages, page)
	}
	for index, page := range pages {
		pages[index] = AnnotateBrokenLinks(page, pages, nil)
	}
	return pages, assetCount, nil
}

func inlineAssets(source, docsDir string) (string, int) {
	replacements := make(map[string]string)
	matches := exportedAssetPattern.FindAllStringSubmatch(source, -1)
	for _, match := range matches {
		rawPath := match[1]
		if _, exists := replacements[rawPath]; exists {
			continue
		}
		absolute := docsAssetPath(docsDir, rawPath)
		if absolute == "" {
			continue
		}
		dataURL, err := fileToDataURL(absolute)
		if err != nil {
			continue
		}
		replacements[rawPath] = dataURL
	}
	result := exportedAssetPattern.ReplaceAllStringFunc(source, func(match string) string {
		parts := exportedAssetPattern.FindStringSubmatch(match)
		if replacement := replacements[parts[1]]; replacement != "" {
			return `src="` + replacement + `"`
		}
		return match
	})
	return result, len(replacements)
}

func docsAssetPath(docsDir, rawPath string) string {
	filePart, _ := splitHash(rawPath)
	if filePart == "" {
		return ""
	}
	decoded, err := url.PathUnescape(filePart)
	if err != nil {
		return ""
	}
	root, _ := filepath.Abs(docsDir)
	absolute := filepath.Join(root, filepath.FromSlash(decoded))
	if !pathWithin(root, absolute) {
		return ""
	}
	return absolute
}

func fileToDataURL(filePath string) (string, error) {
	data, err := os.ReadFile(filePath)
	if err != nil {
		return "", err
	}
	mime := assetMIME[strings.ToLower(filepath.Ext(filePath))]
	if mime == "" {
		mime = "application/octet-stream"
	}
	return bytesToDataURL(mime, data), nil
}

func bytesToDataURL(mime string, data []byte) string {
	return "data:" + mime + ";base64," + base64.StdEncoding.EncodeToString(data)
}

func exportTree(nodes []*DocNode) []*DocNode {
	result := make([]*DocNode, len(nodes))
	for index, node := range nodes {
		copy := *node
		copy.FilePath = ""
		copy.Children = exportTree(node.Children)
		result[index] = &copy
	}
	return result
}

func injectExport(
	data map[string]any, mermaid, docsDir, elementsModule string,
) (string, error) {
	encoded, err := json.Marshal(data)
	if err != nil {
		return "", err
	}
	inlineJSON := strings.ReplaceAll(string(encoded), "<", `\u003c`)
	logoData := bytesToDataURL("image/svg+xml", client.ArielLogoSVG)
	if logo := ResolveCustomLogo(docsDir); logo != nil {
		logoData, err = fileToDataURL(logo.FilePath)
		if err != nil {
			return "", err
		}
	}
	scripts := []string{`<script>window.__DOCS_DATA__ = ` + inlineJSON + `;</script>`}
	if mermaid != "" {
		scripts = append(scripts, `<script>`+escapeInlineScript(mermaid)+`</script>`)
	}
	scripts = append(scripts, `<script>`+escapeInlineScript(client.AppJS)+`</script>`)
	result := client.IndexHTML
	if elementsModule != "" {
		result = strings.Replace(
			result, "<body>", `<body data-elements="`+elementsModule+`">`, 1,
		)
	}
	result = strings.Replace(
		result,
		`<link rel="stylesheet" href="/assets/styles.css" />`,
		"<style>\n"+client.StylesCSS+"\n</style>", 1,
	)
	result = strings.Replace(result, `src="`+DefaultLogoPath+`"`, `src="`+logoData+`"`, 1)
	result = strings.Replace(
		result, `<script type="module" src="/assets/app.js"></script>`,
		strings.Join(scripts, "\n"), 1,
	)
	return strings.Replace(result, "<title>Docs Renderer</title>", "<title>Docs</title>", 1), nil
}

var scriptEndPattern = regexp.MustCompile(`(?i)</script`)

func escapeInlineScript(source string) string {
	source = scriptEndPattern.ReplaceAllString(source, `<\/script`)
	return strings.ReplaceAll(source, "<!--", `<\!--`)
}

func loadMermaid() string {
	cacheDir := os.Getenv("XDG_CACHE_HOME")
	if cacheDir == "" {
		home, err := os.UserHomeDir()
		if err == nil {
			cacheDir = filepath.Join(home, ".cache")
		}
	}
	cacheFile := filepath.Join(cacheDir, "docs-renderer", mermaidCacheName)
	if cached, err := os.ReadFile(cacheFile); err == nil {
		return string(cached)
	}
	client := &http.Client{Timeout: 30 * time.Second}
	response, err := client.Get(mermaidURL)
	if err != nil {
		log.Printf("Mermaid could not be downloaded: %v; diagrams will show their source.", err)
		return ""
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		log.Printf("Mermaid returned %s; diagrams will show their source.", response.Status)
		return ""
	}
	var source bytes.Buffer
	if _, err := source.ReadFrom(response.Body); err != nil {
		return ""
	}
	if err := os.MkdirAll(filepath.Dir(cacheFile), 0o755); err == nil {
		_ = os.WriteFile(cacheFile, source.Bytes(), 0o644)
	}
	return source.String()
}
