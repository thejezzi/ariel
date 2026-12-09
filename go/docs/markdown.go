package docs

import (
	"bytes"
	"fmt"
	stdhtml "html"
	"strings"
	"unicode"

	"github.com/alecthomas/chroma/v2"
	"github.com/alecthomas/chroma/v2/lexers"
	"github.com/alecthomas/chroma/v2/styles"
	"github.com/yuin/goldmark"
	"github.com/yuin/goldmark/ast"
	"github.com/yuin/goldmark/extension"
	"github.com/yuin/goldmark/parser"
	"github.com/yuin/goldmark/renderer"
	gmhtml "github.com/yuin/goldmark/renderer/html"
	"github.com/yuin/goldmark/text"
	"github.com/yuin/goldmark/util"
)

type headingTransformer struct{}

func (transformer *headingTransformer) Transform(
	document *ast.Document, reader text.Reader, context parser.Context,
) {
	used := make(map[string]int)
	_ = ast.Walk(document, func(node ast.Node, entering bool) (ast.WalkStatus, error) {
		heading, ok := node.(*ast.Heading)
		if !entering || !ok {
			return ast.WalkContinue, nil
		}
		base := githubSlug(string(heading.Text(reader.Source())))
		count := used[base]
		used[base] = count + 1
		id := base
		if count > 0 {
			id = fmt.Sprintf("%s-%d", base, count)
		}
		heading.SetAttributeString("id", []byte(id))
		return ast.WalkContinue, nil
	})
}

func githubSlug(value string) string {
	value = strings.ToLower(strings.TrimSpace(value))
	var result strings.Builder
	for _, char := range value {
		switch {
		case unicode.IsLetter(char), unicode.IsDigit(char), char == '_', char == '-':
			result.WriteRune(char)
		case unicode.IsSpace(char):
			result.WriteByte('-')
		}
	}
	return result.String()
}

type markdownRenderer struct {
	lineMap           []int
	frontmatterOffset int
}

func (renderer *markdownRenderer) RegisterFuncs(registerer renderer.NodeRendererFuncRegisterer) {
	registerer.Register(ast.KindHeading, renderer.renderHeading)
	registerer.Register(ast.KindFencedCodeBlock, renderer.renderCodeBlock)
}

func (renderer *markdownRenderer) sourceLines(node ast.Node, source []byte) (int, int) {
	lines := node.Lines()
	if lines == nil || lines.Len() == 0 {
		return 0, 0
	}
	start := bytes.Count(source[:lines.At(0).Start], []byte("\n")) + 1
	end := bytes.Count(source[:lines.At(lines.Len()-1).Stop], []byte("\n")) + 1
	mapLine := func(line int) int {
		if line > 0 && line <= len(renderer.lineMap) {
			line = renderer.lineMap[line-1]
		}
		return line + renderer.frontmatterOffset
	}
	return mapLine(start), mapLine(end)
}

func (renderer *markdownRenderer) renderHeading(
	writer util.BufWriter, source []byte, node ast.Node, entering bool,
) (ast.WalkStatus, error) {
	heading := node.(*ast.Heading)
	if entering {
		id, _ := heading.AttributeString("id")
		start, end := renderer.sourceLines(node, source)
		_, _ = fmt.Fprintf(
			writer, `<h%d id="%s" data-md-line="%d" data-md-end-line="%d">`,
			heading.Level, stdhtml.EscapeString(string(id.([]byte))), start, end,
		)
	} else {
		_, _ = fmt.Fprintf(writer, "</h%d>\n", heading.Level)
	}
	return ast.WalkContinue, nil
}

func (renderer *markdownRenderer) renderCodeBlock(
	writer util.BufWriter, source []byte, node ast.Node, entering bool,
) (ast.WalkStatus, error) {
	if !entering {
		return ast.WalkContinue, nil
	}
	block := node.(*ast.FencedCodeBlock)
	var code strings.Builder
	for index := 0; index < block.Lines().Len(); index++ {
		line := block.Lines().At(index)
		code.Write(line.Value(source))
	}
	language := string(block.Language(source))
	start, end := renderer.sourceLines(node, source)
	if language == "mermaid" {
		value := strings.TrimRight(code.String(), "\n")
		format := `<pre class="mermaid" data-mermaid-source="%s" ` +
			`data-md-line="%d" data-md-end-line="%d">%s</pre>`
		_, _ = fmt.Fprintf(
			writer, format,
			stdhtml.EscapeString(value), start, end, stdhtml.EscapeString(value),
		)
		return ast.WalkSkipChildren, nil
	}
	format := `<figure data-rehype-pretty-code-figure>` +
		`<pre data-theme="one-light one-dark-pro" ` +
		`data-md-line="%d" data-md-end-line="%d"><code>`
	_, _ = fmt.Fprintf(writer, format, start, end)
	writer.WriteString(highlightCode(code.String(), language))
	writer.WriteString("</code></pre></figure>\n")
	return ast.WalkSkipChildren, nil
}

var themeStyles = []struct {
	variable          string
	chromaName        string
	defaultForeground string
}{
	{"--shiki-light", "github", "#1f2328"},
	{"--shiki-dark", "onedark", "#abb2bf"},
	{"--shiki-dracula", "dracula", "#f8f8f2"},
	{"--shiki-tokyo", "tokyonight-night", "#c0caf5"},
	{"--shiki-catppuccin", "catppuccin-mocha", "#cdd6f4"},
	{"--shiki-sublime", "monokai", "#f8f8f2"},
}

func highlightCode(code, language string) string {
	lexer := lexers.Get(language)
	if lexer == nil {
		lexer = lexers.Fallback
	}
	iterator, err := chroma.Coalesce(lexer).Tokenise(nil, code)
	if err != nil {
		return stdhtml.EscapeString(code)
	}
	var result strings.Builder
	for _, token := range iterator.Tokens() {
		var declarations []string
		for _, theme := range themeStyles {
			style := styles.Get(theme.chromaName)
			colour := style.Get(token.Type).Colour
			if token.Type.InCategory(chroma.Text) || token.Type == chroma.Background {
				colour = chroma.MustParseColour(theme.defaultForeground)
			}
			if colour.IsSet() {
				declarations = append(declarations, theme.variable+":"+colour.String())
			}
		}
		value := stdhtml.EscapeString(token.Value)
		if len(declarations) == 0 {
			result.WriteString(value)
		} else {
			result.WriteString(`<span style="` + strings.Join(declarations, ";") + `">`)
			result.WriteString(value)
			result.WriteString("</span>")
		}
	}
	return result.String()
}

func newMarkdown(lineMap []int, frontmatterOffset int) goldmark.Markdown {
	return goldmark.New(
		goldmark.WithExtensions(extension.GFM),
		goldmark.WithParserOptions(
			parser.WithASTTransformers(util.Prioritized(&headingTransformer{}, 1000)),
		),
		goldmark.WithRenderer(renderer.NewRenderer(
			gmhtml.WithUnsafe(),
			renderer.WithNodeRenderers(
				util.Prioritized(gmhtml.NewRenderer(), 1000),
				util.Prioritized(&markdownRenderer{
					lineMap: lineMap, frontmatterOffset: frontmatterOffset,
				}, 500),
			),
		)),
	)
}

func renderMarkdown(source string, lineMap []int, frontmatterOffset int) (string, error) {
	var output bytes.Buffer
	err := newMarkdown(lineMap, frontmatterOffset).Convert([]byte(source), &output)
	return output.String(), err
}

// ExtractTableOfContents reads the normalized rendered heading markup.
