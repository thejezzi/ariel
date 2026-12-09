// Package docs implements the Go backend for the Ariel documentation renderer.
package docs

import "encoding/json"

// DocNode is a file or directory in the documentation tree.
type DocNode struct {
	Kind      string     `json:"kind"`
	Name      string     `json:"name"`
	Title     string     `json:"title"`
	FullPath  string     `json:"fullPath"`
	RoutePath string     `json:"routePath"`
	FilePath  string     `json:"filePath,omitempty"`
	Extension string     `json:"extension,omitempty"`
	Children  []*DocNode `json:"children,omitempty"`
}

// TOCEntry describes one heading in a rendered page.
type TOCEntry struct {
	Depth int    `json:"depth"`
	Text  string `json:"text"`
	ID    string `json:"id"`
}

// RouteOverride distinguishes an absent frontmatter key from an explicit null.
type RouteOverride struct {
	Set   bool
	Route *string
}

// MarshalJSON writes an absent override as no value when the parent handles it.
func (override RouteOverride) MarshalJSON() ([]byte, error) {
	if override.Route == nil {
		return []byte("null"), nil
	}
	return json.Marshal(*override.Route)
}

// PageNav contains optional frontmatter overrides for sibling navigation.
type PageNav struct {
	Previous RouteOverride
	Next     RouteOverride
}

// MarshalJSON keeps null for false and omits keys that were not configured.
func (nav PageNav) MarshalJSON() ([]byte, error) {
	result := []byte("{")
	if nav.Previous.Set {
		result = append(result, `"previous":`...)
		value, _ := nav.Previous.MarshalJSON()
		result = append(result, value...)
	}
	if nav.Next.Set {
		if nav.Previous.Set {
			result = append(result, ',')
		}
		result = append(result, `"next":`...)
		value, _ := nav.Next.MarshalJSON()
		result = append(result, value...)
	}
	return append(result, '}'), nil
}

// PageData is the JSON contract consumed by the existing browser client.
type PageData struct {
	Title           string     `json:"title"`
	RoutePath       string     `json:"routePath"`
	SourcePath      string     `json:"sourcePath"`
	HTML            string     `json:"html"`
	TableOfContents []TOCEntry `json:"tableOfContents"`
	AnchorIDs       []string   `json:"anchorIds"`
	Nav             *PageNav   `json:"nav,omitempty"`
}

// SiteData describes the documentation root and its visible tree.
type SiteData struct {
	DocsDir   string     `json:"docsDir"`
	StartPage string     `json:"startPage"`
	Tree      []*DocNode `json:"tree"`
}

// SearchHeading omits depth because the search client only needs text and id.
type SearchHeading struct {
	Text string `json:"text"`
	ID   string `json:"id"`
}

// SearchDocument is the client-side search index entry for one page.
type SearchDocument struct {
	ID              string          `json:"id"`
	Title           string          `json:"title"`
	RoutePath       string          `json:"routePath"`
	Headings        []string        `json:"headings"`
	TableOfContents []SearchHeading `json:"tableOfContents"`
	BodyText        string          `json:"bodyText"`
}
