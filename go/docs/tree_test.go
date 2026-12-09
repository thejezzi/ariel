package docs

import (
	"os"
	"os/exec"
	"path/filepath"
	"testing"
)

func writeTestFiles(t *testing.T, root string, files map[string]string) {
	t.Helper()
	for name, content := range files {
		filePath := filepath.Join(root, filepath.FromSlash(name))
		if err := os.MkdirAll(filepath.Dir(filePath), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filePath, []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
}

func TestBuildSiteDataOrderAndExclude(t *testing.T) {
	root := t.TempDir()
	writeTestFiles(t, root, map[string]string{
		"README.md":           "# Home",
		"guides/intro.md":     "# Intro",
		"guides/advanced.mdx": "# Advanced",
		"guides/old.tmp.md":   "# Old",
		"drafts/deep/idea.md": "# Idea",
		".order":              "guides\nREADME.md\n",
		"guides/.order":       "advanced.mdx\nintro.md\n",
	})
	site, err := BuildSiteData(root, BuildOptions{
		Exclude: []string{"drafts", "**/*.tmp.md"},
	})
	if err != nil {
		t.Fatal(err)
	}
	if site.StartPage != "README" {
		t.Fatalf("start page = %q", site.StartPage)
	}
	if len(site.Tree) != 2 || site.Tree[0].Name != "guides" {
		t.Fatalf("unexpected tree: %#v", site.Tree)
	}
	children := site.Tree[0].Children
	if len(children) != 2 || children[0].Name != "advanced.mdx" || children[1].Name != "intro.md" {
		t.Fatalf("unexpected children: %#v", children)
	}
}

func TestBuildSiteDataRespectsGitAndConfiguredExcludes(t *testing.T) {
	root := t.TempDir()
	globalIgnore := filepath.Join(root, "global-ignore")
	writeTestFiles(t, root, map[string]string{
		"README.md":     "# Home",
		"ignored.md":    "# Repo ignored",
		"drafts/wip.md": "# Ignored folder",
		"global.md":     "# Config ignored",
		".gitignore":    "ignored.md\ndrafts/\n",
		"global-ignore": "global.md\n",
	})
	runGit(t, root, "init", "-q")
	runGit(t, root, "config", "core.excludesFile", globalIgnore)

	unfiltered, err := BuildSiteData(root, BuildOptions{})
	if err != nil {
		t.Fatal(err)
	}
	if got := len(FlattenFiles(unfiltered.Tree)); got != 4 {
		t.Fatalf("unfiltered pages = %d", got)
	}
	filtered, err := BuildSiteData(root, BuildOptions{RespectGitIgnore: true})
	if err != nil {
		t.Fatal(err)
	}
	files := FlattenFiles(filtered.Tree)
	if len(files) != 1 || files[0].RoutePath != "README" {
		t.Fatalf("filtered files = %#v", files)
	}
}

func TestBuildSiteDataRejectsIgnoredSingleFile(t *testing.T) {
	root := t.TempDir()
	writeTestFiles(t, root, map[string]string{
		".gitignore": "ignored.md\n",
		"ignored.md": "# Ignored",
	})
	runGit(t, root, "init", "-q")
	_, err := BuildSiteData(root, BuildOptions{
		SingleFile: "ignored.md", RespectGitIgnore: true,
	})
	if err == nil {
		t.Fatal("expected an ignored-file error")
	}
}

func runGit(t *testing.T, dir string, args ...string) {
	t.Helper()
	command := exec.Command("git", args...)
	command.Dir = dir
	if output, err := command.CombinedOutput(); err != nil {
		t.Fatalf("git %v: %v: %s", args, err, output)
	}
}
