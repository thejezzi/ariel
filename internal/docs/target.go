package docs

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

// ResolvedDocsTarget identifies the docs root and optional single-file route.
type ResolvedDocsTarget struct {
	DocsDir    string
	SingleFile string
}

// ResolveDocsTarget accepts a docs directory, project directory or doc file.
func ResolveDocsTarget(input string) (*ResolvedDocsTarget, error) {
	if input == "" {
		input = "."
	}
	absolute, err := filepath.Abs(input)
	if err != nil {
		return nil, err
	}
	stat, err := os.Stat(absolute)
	if err == nil && stat.Mode().IsRegular() {
		return resolveFileTarget(absolute, input)
	}
	return resolveDirectory(absolute), nil
}

func resolveFileTarget(absolute, input string) (*ResolvedDocsTarget, error) {
	stat, err := os.Stat(absolute)
	if err != nil || !stat.Mode().IsRegular() {
		return nil, fmt.Errorf("File not found: %s", input)
	}
	if !IsDocFile(filepath.Base(absolute)) {
		return nil, fmt.Errorf("Single-file mode only supports .md or .mdx files: %s", input)
	}
	for current := filepath.Dir(absolute); ; current = filepath.Dir(current) {
		if strings.EqualFold(filepath.Base(current), "docs") {
			return &ResolvedDocsTarget{
				DocsDir: current, SingleFile: filepath.ToSlash(mustRelative(current, absolute)),
			}, nil
		}
		parent := filepath.Dir(current)
		if parent == current {
			break
		}
	}
	return &ResolvedDocsTarget{
		DocsDir: filepath.Dir(absolute), SingleFile: filepath.Base(absolute),
	}, nil
}

func resolveDirectory(base string) *ResolvedDocsTarget {
	nestedDocs := filepath.Join(base, "docs")
	if strings.EqualFold(filepath.Base(base), "docs") {
		return &ResolvedDocsTarget{DocsDir: base}
	}
	if isDirectory(nestedDocs) && !hasDocFiles(base, nestedDocs) {
		return &ResolvedDocsTarget{DocsDir: nestedDocs}
	}
	return &ResolvedDocsTarget{DocsDir: base}
}

func isDirectory(path string) bool {
	stat, err := os.Stat(path)
	return err == nil && stat.IsDir()
}

func hasDocFiles(dir, excludeDir string) bool {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return false
	}
	for _, entry := range entries {
		if IgnoredDirNames[entry.Name()] {
			continue
		}
		absolute := filepath.Join(dir, entry.Name())
		if excludeDir != "" && samePath(absolute, excludeDir) {
			continue
		}
		if entry.Type().IsRegular() && IsDocFile(entry.Name()) {
			return true
		}
		if entry.IsDir() && hasDocFiles(absolute, "") {
			return true
		}
	}
	return false
}

func samePath(left, right string) bool {
	leftAbsolute, leftErr := filepath.Abs(left)
	rightAbsolute, rightErr := filepath.Abs(right)
	return leftErr == nil && rightErr == nil && leftAbsolute == rightAbsolute
}
