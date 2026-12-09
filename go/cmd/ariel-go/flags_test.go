package main

import (
	"bytes"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func TestRenderAcceptsLocalAndGlobalOptions(t *testing.T) {
	root := t.TempDir()
	writeCLIFiles(t, root, map[string]string{
		"README.md":   "# Home\n",
		"ignored.md":  "# Git ignored\n",
		"excluded.md": "# Explicitly excluded\n",
		".gitignore":  "ignored.md\n",
	})
	command := exec.Command("git", "init", "-q")
	command.Dir = root
	if output, err := command.CombinedOutput(); err != nil {
		t.Fatalf("git init: %v: %s", err, output)
	}
	cases := []struct {
		name   string
		args   []string
		output string
	}{
		{
			name: "local after paths",
			args: []string{
				"render", filepath.Join(root, "local.html"), root,
				"--git", "--exclude", "excluded.md",
			},
			output: "local.html",
		},
		{
			name: "global before render",
			args: []string{
				"--git", "--exclude", "excluded.md", "render",
				filepath.Join(root, "global.html"), root,
			},
			output: "global.html",
		},
	}
	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			var output bytes.Buffer
			if err := run(testCase.args, &output); err != nil {
				t.Fatal(err)
			}
			if !strings.Contains(output.String(), "1 pages") {
				t.Fatalf("output = %s", output.String())
			}
			content, err := os.ReadFile(filepath.Join(root, testCase.output))
			if err != nil {
				t.Fatal(err)
			}
			text := string(content)
			if strings.Contains(text, "Git ignored") || strings.Contains(text, "Explicitly excluded") {
				t.Fatal("filtered page leaked into export")
			}
		})
	}
}

func TestRenderHelpIncludesGitFlag(t *testing.T) {
	var output bytes.Buffer
	if err := run([]string{"render", "--help"}, &output); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(output.String(), "--git") ||
		!strings.Contains(output.String(), "--exclude") {
		t.Fatalf("help = %s", output.String())
	}
}

func TestServerHelpIncludesWatcher(t *testing.T) {
	var output bytes.Buffer
	if err := run([]string{"--help"}, &output); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(output.String(), "--watcher") {
		t.Fatalf("help = %s", output.String())
	}
}

func writeCLIFiles(t *testing.T, root string, files map[string]string) {
	t.Helper()
	for name, content := range files {
		if err := os.WriteFile(filepath.Join(root, name), []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
}
