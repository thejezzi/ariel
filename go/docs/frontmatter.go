package docs

import (
	"regexp"
	"strings"

	"gopkg.in/yaml.v3"
)

var frontmatterPattern = regexp.MustCompile(`(?s)^---\r?\n(.*?)\r?\n---[ \t]*(?:\r?\n|$)`)
var referenceDefinition = regexp.MustCompile(
	`^ {0,3}\[[^\]]+\]:\s*(?:<[^>]*>|\S+)\s*(?:"[^"]*"|'[^']*'|\([^)]*\))?\s*$`,
)
var fencePattern = regexp.MustCompile(`^ {0,3}(` + "```" + `{3,}|~{3,})`)

func splitFrontmatter(source string) (string, map[string]any, int) {
	empty := map[string]any{}
	match := frontmatterPattern.FindStringSubmatchIndex(source)
	if match == nil {
		return source, empty, 0
	}
	block := source[match[2]:match[3]]
	if block == "" || regexp.MustCompile(`^[ \t]*\r?\n`).MatchString(block) {
		return source, empty, 0
	}
	var data map[string]any
	if err := yaml.Unmarshal([]byte(block), &data); err != nil || data == nil {
		return source, empty, 0
	}
	return source[match[1]:], data, strings.Count(source[:match[1]], "\n")
}

func hoistReferenceDefinitions(source string) (string, []int) {
	lines := strings.Split(source, "\n")
	result := make([]string, 0, len(lines))
	lineMap := make([]int, 0, len(lines))
	inFence := false
	for index, line := range lines {
		if fencePattern.MatchString(line) {
			inFence = !inFence
		} else if !inFence && referenceDefinition.MatchString(line) && len(result) > 0 {
			previous := result[len(result)-1]
			if previous != "" && !referenceDefinition.MatchString(previous) {
				result = append(result, "")
				lineMap = append(lineMap, index+1)
			}
		}
		result = append(result, line)
		lineMap = append(lineMap, index+1)
	}
	return strings.Join(result, "\n"), lineMap
}

func pageNav(data map[string]any, routePath string) *PageNav {
	previous, previousSet := data["previous"]
	next, nextSet := data["next"]
	if !previousSet && !nextSet {
		return nil
	}
	return &PageNav{
		Previous: routeOverride(previous, previousSet, routePath),
		Next:     routeOverride(next, nextSet, routePath),
	}
}

func routeOverride(value any, set bool, routePath string) RouteOverride {
	override := RouteOverride{Set: set}
	if !set {
		return override
	}
	text, ok := value.(string)
	if !ok || strings.TrimSpace(text) == "" ||
		regexp.MustCompile(`(?i)^(false|none)$`).MatchString(strings.TrimSpace(text)) {
		return override
	}
	resolved := NormalizeRouteRef(text, routePath)
	override.Route = &resolved
	return override
}
