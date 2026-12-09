package docs

import (
	"path"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"unicode"
)

var nonDocScheme = regexp.MustCompile(`^[a-z][a-z\d+.-]*:`)
var docExtension = regexp.MustCompile(`(?i)\.(md|mdx)$`)
var readmeName = regexp.MustCompile(`(?i)^readme\.(md|mdx)$`)
var acronym = regexp.MustCompile(`(?i)\b(api|cli|ui|ux|url|html|css|json|mdx|faq|sdk|http|sql)\b`)

// IgnoredDirNames contains implementation directories that never become docs.
var IgnoredDirNames = map[string]bool{
	"node_modules": true,
	".git":         true,
	".a5c":         true,
	".ariel":       true,
	"dist":         true,
	"coverage":     true,
}

func IsDocFile(name string) bool {
	return docExtension.MatchString(name)
}

func RouteFromRelativePath(relativePath string) string {
	return docExtension.ReplaceAllString(filepath.ToSlash(relativePath), "")
}

func TitleFromName(name string) string {
	base := docExtension.ReplaceAllString(name, "")
	if strings.EqualFold(base, "readme") {
		return "README"
	}
	words := regexp.MustCompile(`[-_]+`).ReplaceAllString(base, " ")
	var result []rune
	capitalize := true
	for _, char := range words {
		if capitalize && unicode.IsLetter(char) {
			char = unicode.ToUpper(char)
		}
		capitalize = unicode.IsSpace(char)
		result = append(result, char)
	}
	return acronym.ReplaceAllStringFunc(string(result), strings.ToUpper)
}

func naturalLess(left, right string) bool {
	leftRunes := []rune(strings.ToLower(left))
	rightRunes := []rune(strings.ToLower(right))
	for len(leftRunes) > 0 && len(rightRunes) > 0 {
		if unicode.IsDigit(leftRunes[0]) && unicode.IsDigit(rightRunes[0]) {
			leftEnd := digitPrefix(leftRunes)
			rightEnd := digitPrefix(rightRunes)
			leftNumber, _ := strconv.Atoi(string(leftRunes[:leftEnd]))
			rightNumber, _ := strconv.Atoi(string(rightRunes[:rightEnd]))
			if leftNumber != rightNumber {
				return leftNumber < rightNumber
			}
			leftRunes = leftRunes[leftEnd:]
			rightRunes = rightRunes[rightEnd:]
			continue
		}
		if leftRunes[0] != rightRunes[0] {
			return leftRunes[0] < rightRunes[0]
		}
		leftRunes = leftRunes[1:]
		rightRunes = rightRunes[1:]
	}
	if len(leftRunes) != len(rightRunes) {
		return len(leftRunes) == 0
	}
	return left < right
}

func digitPrefix(value []rune) int {
	index := 0
	for index < len(value) && unicode.IsDigit(value[index]) {
		index++
	}
	return index
}

// ParseOrderFile reads the optional per-directory ordering file.
func ParseOrderFile(content string) []string {
	var result []string
	for _, line := range strings.Split(strings.ReplaceAll(content, "\r\n", "\n"), "\n") {
		line = strings.TrimSpace(line)
		if line != "" && !strings.HasPrefix(line, "#") {
			result = append(result, line)
		}
	}
	return result
}

// SortNames applies .order, README-first and case-insensitive natural sorting.
func SortNames(items []*DocNode, orderedNames []string) {
	order := make(map[string]int, len(orderedNames))
	for index, name := range orderedNames {
		order[name] = index
	}
	sort.SliceStable(items, func(left, right int) bool {
		leftIndex, leftOrdered := order[items[left].Name]
		rightIndex, rightOrdered := order[items[right].Name]
		if leftOrdered && rightOrdered {
			return leftIndex < rightIndex
		}
		if leftOrdered != rightOrdered {
			return leftOrdered
		}
		leftReadme := readmeName.MatchString(items[left].Name)
		rightReadme := readmeName.MatchString(items[right].Name)
		if leftReadme != rightReadme {
			return leftReadme
		}
		return naturalLess(items[left].Name, items[right].Name)
	})
}

// CreateExcludeMatcher implements the same name and glob rules as --exclude.
func CreateExcludeMatcher(patterns []string) func(string) bool {
	plain := make(map[string]bool)
	var globs []*regexp.Regexp
	for _, raw := range patterns {
		pattern := strings.TrimSpace(filepath.ToSlash(raw))
		pattern = strings.TrimPrefix(pattern, "./")
		pattern = strings.TrimRight(pattern, "/")
		if pattern == "" {
			continue
		}
		if strings.ContainsAny(pattern, "*?") || strings.Contains(pattern, "/") {
			globs = append(globs, globToRegexp(pattern))
		} else {
			plain[pattern] = true
		}
	}
	if len(plain) == 0 && len(globs) == 0 {
		return func(string) bool { return false }
	}
	return func(relativePath string) bool {
		posix := filepath.ToSlash(relativePath)
		for _, segment := range strings.Split(posix, "/") {
			if plain[segment] {
				return true
			}
		}
		for _, glob := range globs {
			if glob.MatchString(posix) {
				return true
			}
		}
		return false
	}
}

func globToRegexp(pattern string) *regexp.Regexp {
	var source strings.Builder
	for index := 0; index < len(pattern); index++ {
		char := pattern[index]
		switch char {
		case '*':
			if index+1 < len(pattern) && pattern[index+1] == '*' {
				index++
				if index+1 < len(pattern) && pattern[index+1] == '/' {
					index++
					source.WriteString(`(?:.*/)?`)
				} else {
					source.WriteString(`.*`)
				}
			} else {
				source.WriteString(`[^/]*`)
			}
		case '?':
			source.WriteString(`[^/]`)
		default:
			source.WriteString(regexp.QuoteMeta(string(char)))
		}
	}
	return regexp.MustCompile(`^` + source.String() + `$`)
}

func resolveRouteRelativePath(targetPath, currentRoutePath string) string {
	if strings.HasPrefix(targetPath, "/") {
		return strings.TrimLeft(targetPath, "/")
	}
	currentDir := path.Dir(filepath.ToSlash(currentRoutePath))
	if currentDir == "." {
		currentDir = ""
	}
	return path.Clean(path.Join(currentDir, targetPath))
}

func splitHash(value string) (string, string) {
	parts := strings.SplitN(value, "#", 2)
	if len(parts) == 1 {
		return parts[0], ""
	}
	return parts[0], "#" + parts[1]
}

func NormalizeDocHref(href, currentRoutePath string) string {
	trimmed := strings.TrimSpace(href)
	if nonDocScheme.MatchString(trimmed) || strings.HasPrefix(trimmed, "//") {
		return href
	}
	if strings.HasPrefix(trimmed, "#") {
		return trimmed
	}
	pathPart, hash := splitHash(trimmed)
	if !docExtension.MatchString(pathPart) {
		return href
	}
	return "/" + RouteFromRelativePath(resolveRouteRelativePath(pathPart, currentRoutePath)) + hash
}

func NormalizeRouteRef(reference, currentRoutePath string) string {
	trimmed := strings.TrimSpace(reference)
	if nonDocScheme.MatchString(trimmed) || strings.HasPrefix(trimmed, "//") {
		return trimmed
	}
	pathPart, hash := splitHash(trimmed)
	pathPart = docExtension.ReplaceAllString(pathPart, "")
	return RouteFromRelativePath(resolveRouteRelativePath(pathPart, currentRoutePath)) + hash
}

func NormalizeAssetSrc(src, currentRoutePath string) string {
	trimmed := strings.TrimSpace(src)
	if trimmed == "" || nonDocScheme.MatchString(trimmed) ||
		strings.HasPrefix(trimmed, "//") || strings.HasPrefix(trimmed, "#") {
		return src
	}
	pathPart, hash := splitHash(trimmed)
	resolved := resolveRouteRelativePath(pathPart, currentRoutePath)
	return "/docs-assets/" + resolved + hash
}
