package docs

import (
	"encoding/json"
	"net/url"
	"os"
	"path/filepath"
	"strings"
)

const ConfigFile = "ariel.config.json"
const DefaultLogoPath = "/assets/ariel-logo.svg"

// ResolvedLogo points to a validated custom logo inside the docs directory.
type ResolvedLogo struct {
	URL      string
	FilePath string
}

// ResolveCustomLogo ignores invalid configuration and falls back to the logo.
func ResolveCustomLogo(docsDir string) *ResolvedLogo {
	raw, err := os.ReadFile(filepath.Join(docsDir, ConfigFile))
	if err != nil {
		return nil
	}
	var config struct {
		Logo string `json:"logo"`
	}
	if json.Unmarshal(raw, &config) != nil {
		return nil
	}
	logo := strings.TrimSpace(config.Logo)
	if logo == "" || filepath.IsAbs(logo) {
		return nil
	}
	root, _ := filepath.Abs(docsDir)
	absolute := filepath.Join(root, logo)
	if !pathWithin(root, absolute) {
		return nil
	}
	realRoot, rootErr := filepath.EvalSymlinks(root)
	realFile, fileErr := filepath.EvalSymlinks(absolute)
	if rootErr != nil || fileErr != nil || !pathWithin(realRoot, realFile) {
		return nil
	}
	stat, err := os.Stat(realFile)
	if err != nil || !stat.Mode().IsRegular() {
		return nil
	}
	relative := filepath.ToSlash(mustRelative(root, absolute))
	parts := strings.Split(relative, "/")
	for index, part := range parts {
		parts[index] = url.PathEscape(part)
	}
	return &ResolvedLogo{URL: "/docs-assets/" + strings.Join(parts, "/"), FilePath: absolute}
}

func pathWithin(root, candidate string) bool {
	relative, err := filepath.Rel(root, candidate)
	return err == nil && relative != "." && relative != ".." &&
		!strings.HasPrefix(relative, ".."+string(filepath.Separator))
}
