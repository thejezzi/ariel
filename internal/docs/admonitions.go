package docs

import (
	"regexp"
	"strings"

	xhtml "golang.org/x/net/html"
	htmlatom "golang.org/x/net/html/atom"
)

var admonitionAliases = map[string]string{"info": "note", "danger": "caution"}
var knownAdmonitions = map[string]bool{
	"note": true, "tip": true, "important": true, "warning": true, "caution": true,
}
var admonitionMarker = regexp.MustCompile(`^\[!([A-Za-z][\w-]*)\]\s*`)

func transformAdmonitions(root *xhtml.Node) {
	var quotes []*xhtml.Node
	walkHTML(root, func(node *xhtml.Node) {
		if node.Type == xhtml.ElementNode && node.Data == "blockquote" {
			quotes = append(quotes, node)
		}
	})
	for _, quote := range quotes {
		paragraph := firstChildElement(quote, "p")
		if paragraph == nil {
			continue
		}
		textNode := firstTextNode(paragraph)
		if textNode == nil {
			continue
		}
		match := admonitionMarker.FindStringSubmatch(textNode.Data)
		if match == nil {
			continue
		}
		rawType := match[1]
		typeName := strings.ToLower(rawType)
		if alias := admonitionAliases[typeName]; alias != "" {
			typeName = alias
		}
		textNode.Data = strings.TrimPrefix(textNode.Data, match[0])
		if strings.TrimSpace(nodeText(paragraph)) == "" {
			quote.RemoveChild(paragraph)
		}
		custom := !knownAdmonitions[typeName]
		className := "admonition admonition-" + typeName
		if custom {
			className = "admonition admonition-custom"
		}
		quote.Data = "div"
		quote.DataAtom = htmlatom.Div
		quote.Attr = []xhtml.Attribute{{Key: "class", Val: className}}
		title := element("div", "class", "admonition-title")
		if !custom {
			title.AppendChild(parseFragment(admonitionIcon(typeName)))
		}
		label := element("span", "class", "admonition-label")
		label.AppendChild(&xhtml.Node{Type: xhtml.TextNode, Data: titleWord(rawType)})
		if custom {
			title.AppendChild(label)
		} else {
			iconWrapper := element("span", "class", "admonition-icon")
			for child := title.FirstChild; child != nil; {
				next := child.NextSibling
				title.RemoveChild(child)
				iconWrapper.AppendChild(child)
				child = next
			}
			title.AppendChild(iconWrapper)
			title.AppendChild(label)
		}
		quote.InsertBefore(title, quote.FirstChild)
	}
}

func titleWord(value string) string {
	if value == "" {
		return value
	}
	return strings.ToUpper(value[:1]) + strings.ToLower(value[1:])
}

func firstChildElement(node *xhtml.Node, name string) *xhtml.Node {
	for child := node.FirstChild; child != nil; child = child.NextSibling {
		if child.Type == xhtml.ElementNode && child.Data == name {
			return child
		}
	}
	return nil
}

func firstTextNode(node *xhtml.Node) *xhtml.Node {
	for child := node.FirstChild; child != nil; child = child.NextSibling {
		if child.Type == xhtml.TextNode {
			return child
		}
	}
	return nil
}

func nodeText(node *xhtml.Node) string {
	if node.Type == xhtml.TextNode {
		return node.Data
	}
	var result strings.Builder
	for child := node.FirstChild; child != nil; child = child.NextSibling {
		result.WriteString(nodeText(child))
	}
	return result.String()
}

func element(name, key, value string) *xhtml.Node {
	return &xhtml.Node{
		Type: xhtml.ElementNode, Data: name, DataAtom: htmlatom.Lookup([]byte(name)),
		Attr: []xhtml.Attribute{{Key: key, Val: value}},
	}
}

func parseFragment(source string) *xhtml.Node {
	context := &xhtml.Node{Type: xhtml.ElementNode, Data: "div", DataAtom: htmlatom.Div}
	nodes, err := xhtml.ParseFragment(strings.NewReader(source), context)
	if err != nil || len(nodes) == 0 {
		return &xhtml.Node{Type: xhtml.TextNode, Data: ""}
	}
	return nodes[0]
}

func admonitionIcon(typeName string) string {
	const opening = `<svg viewBox="0 0 16 16" width="16" height="16" ` +
		`fill="none" stroke="currentColor" stroke-width="1.4" ` +
		`stroke-linecap="round" stroke-linejoin="round" ` +
		`aria-hidden="true" focusable="false">`
	return opening + admonitionIcons[typeName] + "</svg>"
}

var admonitionIcons = map[string]string{
	"note": `<circle cx="8" cy="8" r="6.25"></circle>` +
		`<path d="M8 7.4v4.1"></path>` +
		`<circle cx="8" cy="4.85" r="0.85" fill="currentColor" stroke="none"></circle>`,
	"tip": `<path d="M8 2.2a4.1 4.1 0 0 0-2.2 7.55c.4.25.6.65.65 1.1 ` +
		`l.05.45h3l.05-.45c.05-.45.25-.85.65-1.1A4.1 4.1 0 0 0 8 2.2Z"></path>` +
		`<path d="M6.6 12.9h2.8"></path>`,
	"important": `<path d="M8 1.8 9.85 6.15 14.2 8 9.85 9.85 8 14.2 ` +
		`6.15 9.85 1.8 8l4.35-1.85L8 1.8Z"></path>`,
	"warning": `<path d="M8 2.4 14.3 13.3H1.7L8 2.4Z"></path>` +
		`<path d="M8 6.2v3.2"></path>` +
		`<circle cx="8" cy="11.4" r="0.8" fill="currentColor" stroke="none"></circle>`,
	"caution": `<path d="M5.15 1.9h5.7L14.1 5.15v5.7L10.85 14.1h-5.7 ` +
		`L1.9 10.85v-5.7L5.15 1.9Z"></path>` +
		`<path d="M8 5.3v3.3"></path>` +
		`<circle cx="8" cy="11" r="0.8" fill="currentColor" stroke="none"></circle>`,
}
