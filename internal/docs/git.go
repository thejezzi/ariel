package docs

import (
	"bytes"
	"errors"
	"fmt"
	"os/exec"
	"strings"
)

// CheckGitIgnoredPaths delegates ignore semantics to Git, including configured
// global excludes and repository-local configuration.
func CheckGitIgnoredPaths(rootDir string, paths []string) (map[string]bool, error) {
	ignored := make(map[string]bool)
	if len(paths) == 0 {
		return ignored, nil
	}

	command := exec.Command("git", "check-ignore", "-z", "--stdin")
	command.Dir = rootDir
	command.Stdin = strings.NewReader(strings.Join(paths, "\x00") + "\x00")
	var stdout bytes.Buffer
	var stderr bytes.Buffer
	command.Stdout = &stdout
	command.Stderr = &stderr
	err := command.Run()
	if err != nil {
		var exitError *exec.ExitError
		if !errors.As(err, &exitError) || exitError.ExitCode() != 1 {
			message := strings.TrimSpace(stderr.String())
			if message == "" {
				message = err.Error()
			}
			return nil, fmt.Errorf("git check-ignore: %s", message)
		}
	}
	for _, path := range strings.Split(stdout.String(), "\x00") {
		if path != "" {
			ignored[path] = true
		}
	}
	return ignored, nil
}
