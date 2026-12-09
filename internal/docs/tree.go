package docs

import (
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

// BuildOptions controls which documentation files enter the site tree.
type BuildOptions struct {
	SingleFile       string
	Exclude          []string
	RespectGitIgnore bool
}

// BuildSiteData builds the visible documentation tree.
func BuildSiteData(docsDir string, options BuildOptions) (*SiteData, error) {
	resolvedDocsDir, err := filepath.Abs(docsDir)
	if err != nil {
		return nil, err
	}
	stat, err := os.Stat(resolvedDocsDir)
	if err != nil || !stat.IsDir() {
		return nil, fmt.Errorf("Docs directory not found: %s", resolvedDocsDir)
	}
	if options.SingleFile != "" {
		node, err := buildSingleFileNode(resolvedDocsDir, options.SingleFile)
		if err != nil {
			return nil, err
		}
		if options.RespectGitIgnore {
			ignored, err := CheckGitIgnoredPaths(resolvedDocsDir, []string{node.FullPath})
			if err != nil {
				return nil, err
			}
			if ignored[node.FullPath] {
				return nil, fmt.Errorf("File is ignored by Git: %s", node.FullPath)
			}
		}
		return &SiteData{
			DocsDir: resolvedDocsDir, StartPage: node.RoutePath, Tree: []*DocNode{node},
		}, nil
	}

	tree, err := buildNodes(
		resolvedDocsDir,
		resolvedDocsDir,
		CreateExcludeMatcher(options.Exclude),
		options.RespectGitIgnore,
	)
	if err != nil {
		return nil, err
	}
	files := FlattenFiles(tree)
	if len(files) == 0 {
		return nil, fmt.Errorf("No .md or .mdx files found in %s", resolvedDocsDir)
	}
	return &SiteData{
		DocsDir: resolvedDocsDir, StartPage: FindStartPage(files).RoutePath, Tree: tree,
	}, nil
}

func buildNodes(
	rootDir string,
	currentDir string,
	excluded func(string) bool,
	respectGitIgnore bool,
) ([]*DocNode, error) {
	entries, err := os.ReadDir(currentDir)
	if err != nil {
		return nil, err
	}
	var nodes []*DocNode
	for _, entry := range entries {
		if IgnoredDirNames[entry.Name()] {
			continue
		}
		if !entry.IsDir() && !IsDocFile(entry.Name()) {
			continue
		}
		absolutePath := filepath.Join(currentDir, entry.Name())
		relativePath := filepath.ToSlash(mustRelative(rootDir, absolutePath))
		kind := "file"
		if entry.IsDir() {
			kind = "directory"
		}
		node := &DocNode{
			Kind: kind, Name: entry.Name(), Title: TitleFromName(entry.Name()),
			FullPath: relativePath, RoutePath: RouteFromRelativePath(relativePath),
		}
		if !entry.IsDir() {
			node.FilePath = absolutePath
			node.Extension = strings.ToLower(filepath.Ext(entry.Name()))
		}
		nodes = append(nodes, node)
	}
	ordered := readOrder(currentDir)
	SortNames(nodes, ordered)

	paths := make([]string, len(nodes))
	for index, node := range nodes {
		paths[index] = node.FullPath
	}
	gitIgnored := make(map[string]bool)
	if respectGitIgnore {
		gitIgnored, err = CheckGitIgnoredPaths(rootDir, paths)
		if err != nil {
			return nil, err
		}
	}

	result := make([]*DocNode, 0, len(nodes))
	for _, node := range nodes {
		if excluded(node.FullPath) || gitIgnored[node.FullPath] {
			continue
		}
		if node.Kind == "directory" {
			children, err := buildNodes(
				rootDir, filepath.Join(currentDir, node.Name), excluded, respectGitIgnore,
			)
			if err != nil {
				return nil, err
			}
			if len(children) == 0 {
				continue
			}
			node.Children = children
			moveReadmeFirst(node.Children)
		}
		result = append(result, node)
	}
	return result, nil
}

func mustRelative(rootDir, absolutePath string) string {
	relative, _ := filepath.Rel(rootDir, absolutePath)
	return relative
}

func readOrder(dir string) []string {
	content, err := os.ReadFile(filepath.Join(dir, ".order"))
	if err != nil {
		return nil
	}
	return ParseOrderFile(string(content))
}

func moveReadmeFirst(nodes []*DocNode) {
	for index, node := range nodes {
		if node.Kind == "file" && readmeName.MatchString(node.Name) {
			if index > 0 {
				copy(nodes[1:index+1], nodes[0:index])
				nodes[0] = node
			}
			return
		}
	}
}

// FlattenFiles returns every file in depth-first tree order.
func FlattenFiles(nodes []*DocNode) []*DocNode {
	var result []*DocNode
	for _, node := range nodes {
		if node.Kind == "file" {
			result = append(result, node)
		} else {
			result = append(result, FlattenFiles(node.Children)...)
		}
	}
	return result
}

// FindStartPage prefers the shallowest README and otherwise the first page.
func FindStartPage(files []*DocNode) *DocNode {
	var readmes []*DocNode
	for _, file := range files {
		if readmeName.MatchString(file.Name) {
			readmes = append(readmes, file)
		}
	}
	if len(readmes) == 0 {
		return files[0]
	}
	sort.SliceStable(readmes, func(left, right int) bool {
		return strings.Count(readmes[left].FullPath, "/") <
			strings.Count(readmes[right].FullPath, "/")
	})
	return readmes[0]
}

func buildSingleFileNode(docsDir, relativeFile string) (*DocNode, error) {
	absolutePath := filepath.Join(docsDir, relativeFile)
	stat, err := os.Stat(absolutePath)
	if err != nil || !stat.Mode().IsRegular() {
		return nil, fmt.Errorf("File not found: %s", relativeFile)
	}
	if !IsDocFile(filepath.Base(absolutePath)) {
		return nil, fmt.Errorf("Single-file mode only supports .md or .mdx files: %s", relativeFile)
	}
	relativePath := filepath.ToSlash(mustRelative(docsDir, absolutePath))
	return &DocNode{
		Kind: "file", Name: filepath.Base(absolutePath),
		Title: TitleFromName(filepath.Base(absolutePath)), FullPath: relativePath,
		RoutePath: RouteFromRelativePath(relativePath), FilePath: absolutePath,
		Extension: strings.ToLower(filepath.Ext(absolutePath)),
	}, nil
}

// FindNodeByRoute finds a file node by its exact route.
func FindNodeByRoute(nodes []*DocNode, routePath string) *DocNode {
	for _, node := range nodes {
		if node.Kind == "file" && node.RoutePath == routePath {
			return node
		}
		if found := FindNodeByRoute(node.Children, routePath); found != nil {
			return found
		}
	}
	return nil
}

// FindPageNodeByRoute also resolves directory routes to their first file.
func FindPageNodeByRoute(nodes []*DocNode, routePath string) *DocNode {
	for _, node := range nodes {
		if node.Kind == "file" && node.RoutePath == routePath {
			return node
		}
		if node.Kind == "directory" {
			if node.RoutePath == routePath {
				return FirstFileInDirectory(node)
			}
			if found := FindPageNodeByRoute(node.Children, routePath); found != nil {
				return found
			}
		}
	}
	return nil
}

func FirstFileInDirectory(node *DocNode) *DocNode {
	if node.Kind == "file" {
		return node
	}
	for _, child := range node.Children {
		if found := FirstFileInDirectory(child); found != nil {
			return found
		}
	}
	return nil
}
