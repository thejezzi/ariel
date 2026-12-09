package docs

import (
	"bytes"
	"fmt"
	"regexp"
	"strings"

	xhtml "golang.org/x/net/html"
	htmlatom "golang.org/x/net/html/atom"
)

var tocPattern = regexp.MustCompile(`(?s)<h([1-6]) id="([^"]+)"[^>]*>(.*?)</h[1-6]>`)
var idPattern = regexp.MustCompile(` id="([^"]+)"`)
var tagPattern = regexp.MustCompile(`<[^>]+>`)

// RenderDocument renders one Markdown page into the existing PageData contract.

func ExtractTableOfContents(source string) []TOCEntry {
	matches := tocPattern.FindAllStringSubmatch(source, -1)
	result := make([]TOCEntry, 0, len(matches))
	for _, match := range matches {
		result = append(result, TOCEntry{
			Depth: int(match[1][0] - '0'), ID: match[2],
			Text: strings.TrimSpace(tagPattern.ReplaceAllString(match[3], "")),
		})
	}
	return result
}

func ExtractAnchorIDs(source string) []string {
	matches := idPattern.FindAllStringSubmatch(source, -1)
	result := make([]string, 0, len(matches))
	for _, match := range matches {
		result = append(result, match[1])
	}
	return result
}

func postProcessHTML(source, routePath string) (string, error) {
	document, err := xhtml.Parse(strings.NewReader(source))
	if err != nil {
		return "", err
	}
	body := findElement(document, "body")
	if body == nil {
		return "", fmt.Errorf("rendered HTML has no body")
	}
	transformAdmonitions(body)
	wrapHeadings(body)
	rewriteLinksAndAssets(body, routePath)
	var output bytes.Buffer
	for child := body.FirstChild; child != nil; child = child.NextSibling {
		if err := xhtml.Render(&output, child); err != nil {
			return "", err
		}
	}
	return output.String(), nil
}

func findElement(node *xhtml.Node, name string) *xhtml.Node {
	if node.Type == xhtml.ElementNode && node.Data == name {
		return node
	}
	for child := node.FirstChild; child != nil; child = child.NextSibling {
		if found := findElement(child, name); found != nil {
			return found
		}
	}
	return nil
}

func walkHTML(node *xhtml.Node, visit func(*xhtml.Node)) {
	visit(node)
	for child := node.FirstChild; child != nil; child = child.NextSibling {
		walkHTML(child, visit)
	}
}

func wrapHeadings(root *xhtml.Node) {
	var headings []*xhtml.Node
	walkHTML(root, func(node *xhtml.Node) {
		if node.Type == xhtml.ElementNode && regexp.MustCompile(`^h[1-6]$`).MatchString(node.Data) {
			headings = append(headings, node)
		}
	})
	for _, heading := range headings {
		id := attribute(heading, "id")
		if id == "" {
			continue
		}
		anchor := &xhtml.Node{
			Type: xhtml.ElementNode, Data: "a", DataAtom: htmlatom.A,
			Attr: []xhtml.Attribute{{Key: "href", Val: "#" + id}},
		}
		for child := heading.FirstChild; child != nil; {
			next := child.NextSibling
			heading.RemoveChild(child)
			anchor.AppendChild(child)
			child = next
		}
		heading.AppendChild(anchor)
	}
}

func rewriteLinksAndAssets(root *xhtml.Node, routePath string) {
	walkHTML(root, func(node *xhtml.Node) {
		if node.Type != xhtml.ElementNode {
			return
		}
		for index, attr := range node.Attr {
			if attr.Key == "href" {
				node.Attr[index].Val = NormalizeDocHref(attr.Val, routePath)
			}
			if attr.Key == "src" {
				node.Attr[index].Val = NormalizeAssetSrc(attr.Val, routePath)
			}
		}
	})
}

func attribute(node *xhtml.Node, key string) string {
	for _, attr := range node.Attr {
		if attr.Key == key {
			return attr.Val
		}
	}
	return ""
}
