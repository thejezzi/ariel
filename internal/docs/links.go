package docs

import (
	"net/url"
	"regexp"
	"strings"
)

var anchorPattern = regexp.MustCompile(`(?s)<a([^>]*?)href="([^"]+)"([^>]*)>(.*?)</a>`)

type linkTarget struct {
	routePath string
	hash      string
}

// AnnotateBrokenLinks adds the markers used by the existing client link UI.
func AnnotateBrokenLinks(page *PageData, pages []*PageData, existingRoutes []string) *PageData {
	pageMap := make(map[string]*PageData, len(pages))
	for _, candidate := range pages {
		pageMap[candidate.RoutePath] = candidate
	}
	for _, routePath := range existingRoutes {
		if _, exists := pageMap[routePath]; !exists {
			pageMap[routePath] = nil
		}
	}

	result := *page
	result.HTML = anchorPattern.ReplaceAllStringFunc(page.HTML, func(anchor string) string {
		match := anchorPattern.FindStringSubmatch(anchor)
		target := resolveHrefTarget(match[2], page.RoutePath)
		if target == nil {
			return anchor
		}
		errorKind := brokenLinkKind(target, pageMap)
		if errorKind == "" {
			return anchor
		}
		title := strings.ReplaceAll(errorKind, "-", " ")
		return `<a` + match[1] + `href="` + match[2] + `"` + match[3] +
			` data-link-status="broken" data-link-error="` + errorKind + `"` +
			` title="Broken link: ` + title + `">` + match[4] +
			`<span class="broken-link-indicator" aria-label="Broken link">⚠</span></a>`
	})
	return &result
}

func resolveHrefTarget(href, currentRoutePath string) *linkTarget {
	trimmed := strings.TrimSpace(href)
	if nonDocScheme.MatchString(trimmed) || strings.HasPrefix(trimmed, "//") {
		return nil
	}
	if strings.HasPrefix(trimmed, "#") {
		return &linkTarget{routePath: currentRoutePath, hash: normalizeHash(trimmed[1:])}
	}
	pathPart, hash := splitHash(trimmed)
	if !strings.HasPrefix(pathPart, "/") {
		return nil
	}
	routePath := strings.Trim(strings.TrimLeft(pathPart, "/"), "/")
	return &linkTarget{routePath: routePath, hash: normalizeHash(strings.TrimPrefix(hash, "#"))}
}

func normalizeHash(hash string) string {
	decoded, err := url.PathUnescape(hash)
	if err != nil {
		decoded = hash
	}
	return strings.TrimSpace(decoded)
}

func brokenLinkKind(target *linkTarget, pages map[string]*PageData) string {
	page, exists := pages[target.routePath]
	if !exists {
		return "missing-page"
	}
	if target.hash == "" || page == nil {
		return ""
	}
	anchors := page.AnchorIDs
	if len(anchors) == 0 {
		for _, entry := range page.TableOfContents {
			anchors = append(anchors, entry.ID)
		}
	}
	for _, id := range anchors {
		if normalizeHash(id) == target.hash {
			return ""
		}
	}
	if len(anchors) == 0 {
		return ""
	}
	return "missing-anchor"
}
