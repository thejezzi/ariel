package docs

import (
	"bufio"
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestServerServesExistingClientContract(t *testing.T) {
	root := t.TempDir()
	writeTestFiles(t, root, map[string]string{
		"README.md":         "# Home\n\nWelcome to the searchable docs.\n",
		"guides/install.md": "# Install\n\nRun it.\n",
	})
	server, err := NewServer(ServerOptions{DocsDir: root})
	if err != nil {
		t.Fatal(err)
	}
	httpServer := httptest.NewServer(server)
	defer httpServer.Close()

	var pageResponse struct {
		Site              *SiteData `json:"site"`
		ResolvedRoutePath string    `json:"resolvedRoutePath"`
		Page              *PageData `json:"page"`
	}
	getJSON(t, httpServer.URL+"/api/page/guides/install", &pageResponse)
	if pageResponse.Page == nil || pageResponse.Page.Title != "Install" {
		t.Fatalf("page response = %#v", pageResponse)
	}
	if pageResponse.ResolvedRoutePath != "guides/install" {
		t.Fatalf("resolved route = %q", pageResponse.ResolvedRoutePath)
	}
	if pageResponse.Site.StartPage != "README" {
		t.Fatalf("start page = %q", pageResponse.Site.StartPage)
	}

	var search []SearchDocument
	getJSON(t, httpServer.URL+"/api/search-index", &search)
	if len(search) != 2 || search[0].BodyText == "" {
		t.Fatalf("search = %#v", search)
	}
	response, err := http.Get(httpServer.URL + "/guides/install")
	if err != nil {
		t.Fatal(err)
	}
	response.Body.Close()
	if response.Header.Get("Content-Type") != "text/html; charset=utf-8" {
		t.Fatalf("SPA content type = %q", response.Header.Get("Content-Type"))
	}
}

func TestServerReturns404ForUnknownPage(t *testing.T) {
	root := t.TempDir()
	writeTestFiles(t, root, map[string]string{"README.md": "# Home"})
	server, err := NewServer(ServerOptions{DocsDir: root})
	if err != nil {
		t.Fatal(err)
	}
	request := httptest.NewRequest(http.MethodGet, "/api/page/missing", nil)
	response := httptest.NewRecorder()
	server.ServeHTTP(response, request)
	if response.Code != http.StatusNotFound {
		t.Fatalf("status = %d", response.Code)
	}
}

func TestServerServesEmptyReviewStore(t *testing.T) {
	root := t.TempDir()
	writeTestFiles(t, root, map[string]string{"README.md": "# Home"})
	server, err := NewServer(ServerOptions{DocsDir: root})
	if err != nil {
		t.Fatal(err)
	}
	httpServer := httptest.NewServer(server)
	defer httpServer.Close()
	var review struct {
		Comments []ReviewComment `json:"comments"`
		Markdown string          `json:"markdown"`
	}
	getJSON(t, httpServer.URL+"/api/review", &review)
	if review.Comments == nil || len(review.Comments) != 0 {
		t.Fatalf("comments = %#v", review.Comments)
	}
	if review.Markdown != "## Review: docs\n\n"+
		"I reviewed the documentation and have the following comments. Please address them.\n\n"+
		"No comments yet.\n" {
		t.Fatalf("markdown = %q", review.Markdown)
	}
}

func TestReviewWriteLifecycle(t *testing.T) {
	root := t.TempDir()
	writeTestFiles(t, root, map[string]string{"README.md": "# Home\n\nReview this.\n"})
	server, err := NewServer(ServerOptions{DocsDir: root})
	if err != nil {
		t.Fatal(err)
	}
	httpServer := httptest.NewServer(server)
	defer httpServer.Close()

	png := append([]byte("\x89PNG\r\n\x1a\n"), []byte("test-image")...)
	request := httptest.NewRequest(http.MethodPost, "/api/review/screenshots", bytes.NewReader(png))
	request.Header.Set("Content-Type", "image/png")
	response := httptest.NewRecorder()
	server.ServeHTTP(response, request)
	var upload struct {
		Screenshot string `json:"screenshot"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &upload); err != nil {
		t.Fatal(err)
	}
	if upload.Screenshot == "" {
		t.Fatalf("upload response = %s", response.Body.String())
	}

	payload := fmt.Sprintf(`{"routePath":"README","line":1,"lineEnd":1,`+
		`"quote":"Home","text":"First comment","kind":"text","screenshot":%q}`,
		upload.Screenshot)
	created := requestJSON(t, httpServer.URL+"/api/review", http.MethodPost, payload)
	if len(created.Comments) != 1 {
		t.Fatalf("created = %#v", created)
	}
	id := created.Comments[0].ID
	updated := requestJSON(t, httpServer.URL+"/api/review/"+id, http.MethodPatch,
		`{"text":"Updated comment"}`)
	if updated.Comments[0].Text != "Updated comment" ||
		!strings.Contains(updated.Markdown, "Updated comment") {
		t.Fatalf("updated = %#v", updated)
	}
	deleted := requestJSON(t, httpServer.URL+"/api/review/"+id, http.MethodDelete, "")
	if len(deleted.Comments) != 0 {
		t.Fatalf("deleted = %#v", deleted)
	}
	screenshot := filepath.Join(ReviewDirFor(root), filepath.FromSlash(upload.Screenshot))
	if _, err := os.Stat(screenshot); !os.IsNotExist(err) {
		t.Fatalf("screenshot still exists: %v", err)
	}
}

func TestQueryEndpointAndLoopbackProtection(t *testing.T) {
	backend := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		writeJSON(writer, map[string]int{"answer": 42})
	}))
	defer backend.Close()
	root := t.TempDir()
	config := map[string]any{
		"services": map[string]any{"local": map[string]any{"url": backend.URL}},
		"queries": map[string]any{"answer": map[string]any{
			"service": "local", "path": "/answer",
		}},
	}
	rawConfig, _ := json.Marshal(config)
	writeTestFiles(t, root, map[string]string{
		"README.md": "# Home", "ariel.queries.json": string(rawConfig),
	})
	server, err := NewServer(ServerOptions{DocsDir: root})
	if err != nil {
		t.Fatal(err)
	}
	httpServer := httptest.NewServer(server)
	defer httpServer.Close()
	var result map[string]int
	getJSON(t, httpServer.URL+"/api/query/answer", &result)
	if result["answer"] != 42 {
		t.Fatalf("query result = %#v", result)
	}

	request := httptest.NewRequest(http.MethodGet, "/api/query/answer", nil)
	request.RemoteAddr = "192.0.2.1:1234"
	response := httptest.NewRecorder()
	server.ServeHTTP(response, request)
	if response.Code != http.StatusForbidden {
		t.Fatalf("non-local status = %d", response.Code)
	}
}

type reviewResponse struct {
	Comments []ReviewComment `json:"comments"`
	Markdown string          `json:"markdown"`
}

func requestJSON(t *testing.T, url, method, body string) reviewResponse {
	t.Helper()
	request, err := http.NewRequest(method, url, strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	request.Header.Set("Content-Type", "application/json")
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		t.Fatalf("%s %s: %s", method, url, response.Status)
	}
	var result reviewResponse
	if err := json.NewDecoder(response.Body).Decode(&result); err != nil {
		t.Fatal(err)
	}
	return result
}

func TestWatcherSendsReloadAndInvalidatesPages(t *testing.T) {
	root := t.TempDir()
	writeTestFiles(t, root, map[string]string{"README.md": "# Before\n"})
	server, err := NewServer(ServerOptions{DocsDir: root, Watcher: true})
	if err != nil {
		t.Fatal(err)
	}
	defer server.Close()
	httpServer := httptest.NewServer(server)
	defer httpServer.Close()

	response, err := http.Get(httpServer.URL + "/api/reload")
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	reader := bufio.NewReader(response.Body)
	if _, err := reader.ReadString('\n'); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "README.md"), []byte("# After\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	event := make(chan string, 1)
	go func() {
		for {
			line, err := reader.ReadString('\n')
			if err != nil {
				event <- "error: " + err.Error()
				return
			}
			if strings.HasPrefix(line, "event: reload") {
				event <- line
				return
			}
		}
	}()
	select {
	case line := <-event:
		if !strings.HasPrefix(line, "event: reload") {
			t.Fatal(line)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for reload event")
	}
	var pageResponse struct {
		Page *PageData `json:"page"`
	}
	getJSON(t, httpServer.URL+"/api/page/README", &pageResponse)
	assertContains(t, pageResponse.Page.HTML, ">After<")
}

func getJSON(t *testing.T, url string, target any) {
	t.Helper()
	response, err := http.Get(url)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		t.Fatalf("GET %s: %s", url, response.Status)
	}
	if err := json.NewDecoder(response.Body).Decode(target); err != nil {
		t.Fatal(err)
	}
}
