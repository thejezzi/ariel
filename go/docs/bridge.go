package docs

import (
	"bufio"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
)

// NodeError preserves the HTTP status and error code from the Node implementation.
type NodeError struct {
	Message string
	Status  int
	Code    string
}

func (err *NodeError) Error() string { return err.Message }

type bridgeRequest struct {
	ID        int            `json:"id"`
	Action    string         `json:"action"`
	FilePath  string         `json:"filePath,omitempty"`
	RoutePath string         `json:"routePath,omitempty"`
	DocsDir   string         `json:"docsDir,omitempty"`
	Name      string         `json:"name,omitempty"`
	Input     map[string]any `json:"input,omitempty"`
}

type bridgeResponse struct {
	ID     int             `json:"id"`
	OK     bool            `json:"ok"`
	Result json.RawMessage `json:"result"`
	Error  *NodeError      `json:"error"`
}

// nodeBridge is a lazy, serialized JSON-lines connection to the JS features.
type nodeBridge struct {
	mu      sync.Mutex
	command *exec.Cmd
	stdin   io.WriteCloser
	reader  *bufio.Reader
	nextID  int
}

var sharedNodeBridge = &nodeBridge{}

func (bridge *nodeBridge) call(request bridgeRequest, result any) error {
	bridge.mu.Lock()
	defer bridge.mu.Unlock()
	if bridge.command == nil {
		if err := bridge.start(); err != nil {
			return err
		}
	}
	bridge.nextID++
	request.ID = bridge.nextID
	if err := json.NewEncoder(bridge.stdin).Encode(request); err != nil {
		bridge.stop()
		return err
	}
	line, err := bridge.reader.ReadBytes('\n')
	if err != nil {
		bridge.stop()
		return fmt.Errorf("Node bridge stopped: %w", err)
	}
	var response bridgeResponse
	if err := json.Unmarshal(line, &response); err != nil {
		return fmt.Errorf("invalid Node bridge response: %w", err)
	}
	if !response.OK {
		if response.Error != nil {
			return response.Error
		}
		return fmt.Errorf("Node bridge request failed")
	}
	if result == nil {
		return nil
	}
	return json.Unmarshal(response.Result, result)
}

func (bridge *nodeBridge) start() error {
	helper, err := findBridgeHelper()
	if err != nil {
		return err
	}
	command := exec.Command("node", helper)
	stdin, err := command.StdinPipe()
	if err != nil {
		return err
	}
	stdout, err := command.StdoutPipe()
	if err != nil {
		return err
	}
	command.Stderr = os.Stderr
	if err := command.Start(); err != nil {
		return err
	}
	bridge.command = command
	bridge.stdin = stdin
	bridge.reader = bufio.NewReader(stdout)
	return nil
}

func (bridge *nodeBridge) stop() {
	if bridge.stdin != nil {
		_ = bridge.stdin.Close()
	}
	if bridge.command != nil {
		_ = bridge.command.Process.Kill()
		_, _ = bridge.command.Process.Wait()
	}
	bridge.command = nil
	bridge.stdin = nil
	bridge.reader = nil
}

func findBridgeHelper() (string, error) {
	if configured := os.Getenv("ARIEL_GO_BRIDGE"); configured != "" {
		return configured, nil
	}
	workingDir, _ := os.Getwd()
	candidates := []string{filepath.Join(workingDir, "dist", "go-bridge.mjs")}
	if _, sourceFile, _, ok := runtime.Caller(0); ok {
		moduleRoot := filepath.Join(filepath.Dir(sourceFile), "..", "..")
		candidates = append(candidates, filepath.Join(moduleRoot, "dist", "go-bridge.mjs"))
	}
	if executable, err := os.Executable(); err == nil {
		candidates = append(candidates,
			filepath.Join(filepath.Dir(executable), "..", "dist", "go-bridge.mjs"))
	}
	if output, err := exec.Command("npm", "root", "-g").Output(); err == nil {
		globalRoot := strings.TrimSpace(string(output))
		candidates = append(candidates,
			filepath.Join(globalRoot, "docs-renderer", "dist", "go-bridge.mjs"))
	}
	for _, candidate := range candidates {
		if stat, err := os.Stat(candidate); err == nil && stat.Mode().IsRegular() {
			return candidate, nil
		}
	}
	return "", fmt.Errorf(
		"MDX and browser features require Node and dist/go-bridge.mjs; " +
			"install the npm package or set ARIEL_GO_BRIDGE",
	)
}

func renderMDXDocument(filePath, routePath, docsDir string) (*PageData, error) {
	var page PageData
	err := sharedNodeBridge.call(bridgeRequest{
		Action: "render", FilePath: filePath, RoutePath: routePath, DocsDir: docsDir,
	}, &page)
	return &page, err
}

func elementsDataURL(docsDir string) (string, error) {
	var result string
	err := sharedNodeBridge.call(
		bridgeRequest{Action: "elements", DocsDir: docsDir}, &result,
	)
	return result, err
}

func runNodeQuery(docsDir, name string, input map[string]any) (json.RawMessage, error) {
	var result json.RawMessage
	err := sharedNodeBridge.call(bridgeRequest{
		Action: "query", DocsDir: docsDir, Name: name, Input: input,
	}, &result)
	return result, err
}

func loginNodeService(docsDir, name string) error {
	return sharedNodeBridge.call(bridgeRequest{
		Action: "login", DocsDir: docsDir, Name: name,
	}, nil)
}
