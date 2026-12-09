package docs

import (
	"crypto/rand"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"
)

// ReviewComment mirrors the stored comment format shared with the Node server.
type ReviewComment struct {
	ID         string `json:"id"`
	Number     int    `json:"number"`
	RoutePath  string `json:"routePath"`
	FilePath   string `json:"filePath"`
	Line       int    `json:"line"`
	LineEnd    int    `json:"lineEnd"`
	TextStart  *int   `json:"textStart,omitempty"`
	TextEnd    *int   `json:"textEnd,omitempty"`
	Quote      string `json:"quote"`
	Kind       string `json:"kind,omitempty"`
	Text       string `json:"text"`
	Screenshot string `json:"screenshot,omitempty"`
	CreatedAt  string `json:"createdAt"`
}

// ReviewStore is the on-disk .ariel/review.json shape.
type ReviewStore struct {
	Version  int             `json:"version"`
	DocsDir  string          `json:"docsDir"`
	Comments []ReviewComment `json:"comments"`
}

// ReviewDirFor keeps review artifacts outside a directory named docs.
func ReviewDirFor(docsDir string) string {
	base := docsDir
	if strings.EqualFold(filepath.Base(docsDir), "docs") {
		base = filepath.Dir(docsDir)
	}
	return filepath.Join(base, ".ariel")
}

// LoadReview reads existing comments without changing their storage format.
func LoadReview(docsDir string) (*ReviewStore, error) {
	store := &ReviewStore{Version: 1, DocsDir: docsDir, Comments: []ReviewComment{}}
	filePath := filepath.Join(ReviewDirFor(docsDir), "review.json")
	raw, err := os.ReadFile(filePath)
	if os.IsNotExist(err) {
		return store, nil
	}
	if err != nil {
		return nil, err
	}
	if err := json.Unmarshal(raw, store); err != nil {
		return nil, err
	}
	if store.Comments == nil {
		return nil, fmt.Errorf("invalid review store: %s", filePath)
	}
	store.Version = 1
	store.DocsDir = docsDir
	return store, nil
}

// RenderReviewMarkdown preserves the agent-ready format of the Node server.
func RenderReviewMarkdown(store *ReviewStore) string {
	reviewDir := ReviewDirFor(store.DocsDir)
	projectRoot := filepath.Dir(reviewDir)
	docsLabel := filepath.ToSlash(mustRelative(projectRoot, store.DocsDir))
	if docsLabel == "." || docsLabel == "" {
		docsLabel = "docs"
	}
	lines := []string{
		"## Review: " + docsLabel,
		"",
		"I reviewed the documentation and have the following comments. Please address them.",
		"",
	}
	if len(store.Comments) == 0 {
		lines = append(lines, "No comments yet.")
		return strings.Join(lines, "\n") + "\n"
	}
	lines = append(lines, "## Comments", "")
	comments := append([]ReviewComment(nil), store.Comments...)
	sort.SliceStable(comments, func(left, right int) bool {
		return comments[left].Number < comments[right].Number
	})
	for _, comment := range comments {
		lines = appendReviewComment(lines, comment)
	}
	return strings.TrimRight(strings.Join(lines, "\n"), "\n") + "\n"
}

func appendReviewComment(lines []string, comment ReviewComment) []string {
	anchor := fmt.Sprintf("%s:%d", comment.FilePath, comment.Line)
	if comment.LineEnd > comment.Line {
		anchor = fmt.Sprintf("%s:%d-%d", comment.FilePath, comment.Line, comment.LineEnd)
	}
	heading := fmt.Sprintf("%d. `%s`", comment.Number, anchor)
	if comment.Kind != "" && comment.Kind != "text" {
		heading += " [" + comment.Kind + "]"
	}
	lines = append(lines, heading, "")
	if quote := collapseWhitespace(comment.Quote); quote != "" {
		lines = append(lines, "   > "+quote, "")
	}
	if comment.Screenshot != "" {
		lines = append(lines, "   ![screenshot](.ariel/"+comment.Screenshot+")", "")
	}
	for _, line := range strings.Split(strings.TrimSpace(comment.Text), "\n") {
		lines = append(lines, "   "+line)
	}
	return append(lines, "")
}

// NextCommentNumber returns the next stable user-facing comment number.
func NextCommentNumber(store *ReviewStore) int {
	next := 1
	for _, comment := range store.Comments {
		if comment.Number >= next {
			next = comment.Number + 1
		}
	}
	return next
}

// SaveReview writes both the JSON store and its agent-ready Markdown rendering.
func SaveReview(store *ReviewStore) (string, error) {
	reviewDir := ReviewDirFor(store.DocsDir)
	if err := os.MkdirAll(reviewDir, 0o755); err != nil {
		return "", err
	}
	markdown := RenderReviewMarkdown(store)
	raw, err := json.MarshalIndent(store, "", "  ")
	if err != nil {
		return "", err
	}
	if err := os.WriteFile(
		filepath.Join(reviewDir, "review.json"), append(raw, '\n'), 0o644,
	); err != nil {
		return "", err
	}
	if err := os.WriteFile(
		filepath.Join(reviewDir, "review.md"), []byte(markdown), 0o644,
	); err != nil {
		return "", err
	}
	return markdown, nil
}

func collapseWhitespace(value string) string {
	return strings.TrimSpace(whitespacePattern.ReplaceAllString(value, " "))
}

var screenshotPath = regexp.MustCompile(`^shots/[0-9a-f-]{36}\.png$`)

// reviewRequest is the write payload used by the browser client.
type reviewRequest struct {
	RoutePath  string  `json:"routePath"`
	Line       int     `json:"line"`
	LineEnd    int     `json:"lineEnd"`
	Quote      string  `json:"quote"`
	Text       string  `json:"text"`
	Screenshot *string `json:"screenshot"`
	Kind       string  `json:"kind"`
	TextStart  *int    `json:"textStart"`
	TextEnd    *int    `json:"textEnd"`
}

func (server *Server) serveReviewRequest(writer http.ResponseWriter, request *http.Request) {
	server.reviewMu.Lock()
	defer server.reviewMu.Unlock()
	path := request.URL.Path
	switch {
	case path == "/api/review" && request.Method == http.MethodGet:
		server.writeReviewStore(writer)
	case path == "/api/review" && request.Method == http.MethodPost:
		server.addReviewComment(writer, request)
	case path == "/api/review/markdown" && request.Method == http.MethodGet:
		server.writeReviewMarkdown(writer)
	case path == "/api/review/screenshots" && request.Method == http.MethodPost:
		server.uploadReviewScreenshot(writer, request)
	case strings.HasPrefix(path, "/api/review/") && request.Method == http.MethodPatch:
		server.editReviewComment(writer, request, strings.TrimPrefix(path, "/api/review/"))
	case strings.HasPrefix(path, "/api/review/") && request.Method == http.MethodDelete:
		server.deleteReviewComment(writer, strings.TrimPrefix(path, "/api/review/"))
	default:
		writeJSONError(writer, http.StatusNotFound, "Review endpoint not found")
	}
}

func (server *Server) writeReviewStore(writer http.ResponseWriter) {
	store, err := LoadReview(server.options.DocsDir)
	if err != nil {
		writeJSONError(writer, http.StatusInternalServerError, err.Error())
		return
	}
	writeReviewStoreJSON(writer, store)
}

func writeReviewStoreJSON(writer http.ResponseWriter, store *ReviewStore) {
	writeJSON(writer, map[string]any{
		"version": store.Version, "docsDir": store.DocsDir,
		"comments": store.Comments, "markdown": RenderReviewMarkdown(store),
	})
}

func (server *Server) addReviewComment(writer http.ResponseWriter, request *http.Request) {
	var input reviewRequest
	if err := json.NewDecoder(request.Body).Decode(&input); err != nil {
		writeJSONError(writer, http.StatusBadRequest, "Invalid JSON body")
		return
	}
	if message := validateReviewRequest(input); message != "" {
		writeJSONError(writer, http.StatusBadRequest, message)
		return
	}
	site, err := server.currentSite()
	if err != nil {
		writeJSONError(writer, http.StatusInternalServerError, err.Error())
		return
	}
	node := FindPageNodeByRoute(site.Tree, cleanRoute(input.RoutePath, site.StartPage))
	if node == nil || node.FilePath == "" {
		writeJSONError(writer, http.StatusBadRequest, "Unknown page for comment")
		return
	}
	if input.Screenshot != nil && !server.validScreenshot(*input.Screenshot) {
		writeJSONError(writer, http.StatusBadRequest, "Invalid screenshot")
		return
	}
	store, err := LoadReview(server.options.DocsDir)
	if err != nil {
		writeJSONError(writer, http.StatusInternalServerError, err.Error())
		return
	}
	kind := input.Kind
	if kind == "" {
		kind = "text"
	}
	comment := ReviewComment{
		ID: newUUID(), Number: NextCommentNumber(store), RoutePath: node.RoutePath,
		FilePath: filepath.ToSlash(mustRelative(server.options.DocsDir, node.FilePath)),
		Line:     input.Line, LineEnd: input.LineEnd, TextStart: input.TextStart,
		TextEnd: input.TextEnd, Quote: input.Quote, Kind: kind,
		Text: strings.TrimSpace(input.Text), CreatedAt: time.Now().UTC().Format(
			"2006-01-02T15:04:05.000Z",
		),
	}
	if input.Screenshot != nil {
		comment.Screenshot = *input.Screenshot
	}
	store.Comments = append(store.Comments, comment)
	server.saveReviewResponse(writer, store)
}

func validateReviewRequest(input reviewRequest) string {
	if strings.TrimSpace(input.Text) == "" {
		return "Comment text is required"
	}
	if input.Line < 1 || input.LineEnd < input.Line || strings.TrimSpace(input.Quote) == "" {
		return "A review target is required"
	}
	if input.TextStart != nil {
		if input.TextEnd == nil || *input.TextStart < 0 || *input.TextEnd <= *input.TextStart {
			return "Invalid text offsets"
		}
	}
	if input.Kind == "" {
		return ""
	}
	switch input.Kind {
	case "text", "table", "image", "code", "mermaid":
		return ""
	default:
		return "Invalid review target type"
	}
}

func (server *Server) validScreenshot(path string) bool {
	if !screenshotPath.MatchString(path) {
		return false
	}
	_, err := os.Stat(filepath.Join(ReviewDirFor(server.options.DocsDir), path))
	return err == nil
}

func (server *Server) editReviewComment(
	writer http.ResponseWriter, request *http.Request, id string,
) {
	store, comment := server.loadReviewComment(writer, id)
	if comment == nil {
		return
	}
	var input struct {
		Text *string `json:"text"`
	}
	if err := json.NewDecoder(request.Body).Decode(&input); err != nil {
		writeJSONError(writer, http.StatusBadRequest, "Invalid JSON body")
		return
	}
	if input.Text != nil {
		comment.Text = *input.Text
	}
	server.saveReviewResponse(writer, store)
}

func (server *Server) deleteReviewComment(writer http.ResponseWriter, id string) {
	store, comment := server.loadReviewComment(writer, id)
	if comment == nil {
		return
	}
	comments := make([]ReviewComment, 0, len(store.Comments)-1)
	for _, candidate := range store.Comments {
		if candidate.ID != id {
			comments = append(comments, candidate)
		}
	}
	store.Comments = comments
	if comment.Screenshot != "" && screenshotPath.MatchString(comment.Screenshot) {
		_ = os.Remove(filepath.Join(ReviewDirFor(server.options.DocsDir), comment.Screenshot))
	}
	server.saveReviewResponse(writer, store)
}

func (server *Server) loadReviewComment(
	writer http.ResponseWriter, id string,
) (*ReviewStore, *ReviewComment) {
	store, err := LoadReview(server.options.DocsDir)
	if err != nil {
		writeJSONError(writer, http.StatusInternalServerError, err.Error())
		return nil, nil
	}
	for index := range store.Comments {
		if store.Comments[index].ID == id {
			return store, &store.Comments[index]
		}
	}
	writeJSONError(writer, http.StatusNotFound, "Comment not found")
	return nil, nil
}

func (server *Server) saveReviewResponse(writer http.ResponseWriter, store *ReviewStore) {
	markdown, err := SaveReview(store)
	if err != nil {
		writeJSONError(writer, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(writer, map[string]any{
		"version": store.Version, "docsDir": store.DocsDir,
		"comments": store.Comments, "markdown": markdown,
	})
}

func (server *Server) writeReviewMarkdown(writer http.ResponseWriter) {
	store, err := LoadReview(server.options.DocsDir)
	if err != nil {
		writeJSONError(writer, http.StatusInternalServerError, err.Error())
		return
	}
	writeAsset(writer, "text/markdown; charset=utf-8", []byte(RenderReviewMarkdown(store)))
}

func (server *Server) uploadReviewScreenshot(writer http.ResponseWriter, request *http.Request) {
	body := http.MaxBytesReader(writer, request.Body, 20<<20)
	data, err := io.ReadAll(body)
	if err != nil || len(data) < 8 || string(data[:8]) != "\x89PNG\r\n\x1a\n" {
		writeJSONError(writer, http.StatusBadRequest, "Expected a PNG body")
		return
	}
	directory := filepath.Join(ReviewDirFor(server.options.DocsDir), "shots")
	if err := os.MkdirAll(directory, 0o755); err != nil {
		writeJSONError(writer, http.StatusInternalServerError, err.Error())
		return
	}
	name := newUUID() + ".png"
	if err := os.WriteFile(filepath.Join(directory, name), data, 0o644); err != nil {
		writeJSONError(writer, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(writer, map[string]string{"screenshot": "shots/" + name})
}

func newUUID() string {
	var value [16]byte
	if _, err := rand.Read(value[:]); err != nil {
		return fmt.Sprintf("%d", time.Now().UnixNano())
	}
	value[6] = (value[6] & 0x0f) | 0x40
	value[8] = (value[8] & 0x3f) | 0x80
	return fmt.Sprintf(
		"%08x-%04x-%04x-%04x-%012x",
		value[0:4], value[4:6], value[6:8], value[8:10], value[10:16],
	)
}
