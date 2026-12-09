package docs

import (
	"encoding/json"
	"errors"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/fsnotify/fsnotify"
	client "github.com/thejezzi/ariel/internal/client"
)

// ServerOptions configures the documentation HTTP server.
type ServerOptions struct {
	DocsDir          string
	SingleFile       string
	Exclude          []string
	RespectGitIgnore bool
	Watcher          bool
}

// Server serves the unchanged client and its JSON API.
type Server struct {
	options     ServerOptions
	site        *SiteData
	pageMu      sync.Mutex
	pageCache   map[string]*PageData
	pages       []*PageData
	pagesLoaded bool
	failedURLs  []string
	reviewMu    sync.Mutex
	watcher     *fsnotify.Watcher
	reloadMu    sync.Mutex
	reloadTimer *time.Timer
	sseMu       sync.Mutex
	sseClients  map[chan struct{}]struct{}
}

// NewServer validates the documentation root before the listener is opened.
func NewServer(options ServerOptions) (*Server, error) {
	site, err := BuildSiteData(options.DocsDir, BuildOptions{
		SingleFile: options.SingleFile, Exclude: options.Exclude,
		RespectGitIgnore: options.RespectGitIgnore,
	})
	if err != nil {
		return nil, err
	}
	server := &Server{
		options: options, site: site, pageCache: make(map[string]*PageData),
		sseClients: make(map[chan struct{}]struct{}),
	}
	if options.Watcher {
		if err := server.startWatcher(); err != nil {
			return nil, err
		}
	}
	return server, nil
}

// StartPage is the route printed by the CLI.
func (server *Server) StartPage() string {
	return server.site.StartPage
}

func (server *Server) ServeHTTP(writer http.ResponseWriter, request *http.Request) {
	if !allowedMethod(request.Method) {
		writeJSONError(writer, http.StatusMethodNotAllowed, "Method not allowed")
		return
	}
	path := request.URL.Path
	if strings.HasPrefix(path, "/api/") {
		server.serveAPI(writer, request)
		return
	}
	server.serveStatic(writer, request)
}

func (server *Server) serveAPI(writer http.ResponseWriter, request *http.Request) {
	path := request.URL.Path
	switch {
	case path == "/api/site":
		server.serveSite(writer)
	case strings.HasPrefix(path, "/api/page-processed/"):
		server.servePage(writer, strings.TrimPrefix(path, "/api/page-processed/"), true)
	case strings.HasPrefix(path, "/api/page/"):
		server.servePage(writer, strings.TrimPrefix(path, "/api/page/"), false)
	case path == "/api/search-index":
		server.serveSearchIndex(writer)
	case path == "/api/review" || strings.HasPrefix(path, "/api/review/"):
		server.serveReviewRequest(writer, request)
	case path == "/api/reload":
		server.serveReload(writer, request)
	case strings.HasPrefix(path, "/api/query/") && request.Method == http.MethodGet:
		server.serveQuery(writer, request)
	case strings.HasPrefix(path, "/api/login/") && request.Method == http.MethodPost:
		server.serveLogin(writer, request)
	default:
		writeJSONError(writer, http.StatusNotFound, "Not found")
	}
}

func (server *Server) serveStatic(writer http.ResponseWriter, request *http.Request) {
	path := request.URL.Path
	switch {
	case strings.HasPrefix(path, "/assets/"):
		server.serveClientAsset(writer, strings.TrimPrefix(path, "/assets/"))
	case strings.HasPrefix(path, "/docs-assets/"):
		server.serveDocsAsset(writer, request)
	case strings.HasPrefix(path, "/review-assets/"):
		root := http.Dir(ReviewDirFor(server.options.DocsDir))
		http.StripPrefix("/review-assets/", http.FileServer(root)).ServeHTTP(writer, request)
	default:
		server.serveClientIndex(writer)
	}
}

func (server *Server) serveSite(writer http.ResponseWriter) {
	site, err := server.currentSite()
	if err != nil {
		writeJSONError(writer, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(writer, site)
}

func (server *Server) serveSearchIndex(writer http.ResponseWriter) {
	site, err := server.currentSite()
	if err != nil {
		writeJSONError(writer, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(writer, BuildSearchDocuments(site, server.allPages()))
}

func (server *Server) servePage(writer http.ResponseWriter, route string, processed bool) {
	site, err := server.currentSite()
	if err != nil {
		writeJSONError(writer, http.StatusInternalServerError, err.Error())
		return
	}
	node := FindPageNodeByRoute(site.Tree, cleanRoute(route, site.StartPage))
	if node == nil || node.Kind != "file" || node.FilePath == "" {
		writeJSONError(writer, http.StatusNotFound, "Page not found")
		return
	}
	page, err := server.renderedPage(node)
	if err != nil {
		writeJSONError(writer, http.StatusInternalServerError, err.Error())
		return
	}
	if processed {
		page = AnnotateBrokenLinks(page, server.allPages(), server.failedURLs)
	}
	writeJSON(writer, map[string]any{
		"site": site, "resolvedRoutePath": page.RoutePath, "page": page,
	})
}

func cleanRoute(route, startPage string) string {
	route = strings.Trim(route, "/")
	if route == "" {
		return startPage
	}
	return route
}

func (server *Server) currentSite() (*SiteData, error) {
	server.pageMu.Lock()
	defer server.pageMu.Unlock()
	return server.currentSiteLocked()
}

func (server *Server) currentSiteLocked() (*SiteData, error) {
	if server.site != nil {
		return server.site, nil
	}
	site, err := BuildSiteData(server.options.DocsDir, BuildOptions{
		SingleFile: server.options.SingleFile, Exclude: server.options.Exclude,
		RespectGitIgnore: server.options.RespectGitIgnore,
	})
	if err != nil {
		return nil, err
	}
	server.site = site
	return site, nil
}

func (server *Server) renderedPage(node *DocNode) (*PageData, error) {
	server.pageMu.Lock()
	defer server.pageMu.Unlock()
	return server.renderPageLocked(node)
}

func (server *Server) renderPageLocked(node *DocNode) (*PageData, error) {
	if page := server.pageCache[node.RoutePath]; page != nil {
		return page, nil
	}
	page, err := RenderDocument(node.FilePath, node.RoutePath)
	if err != nil {
		return nil, err
	}
	server.pageCache[node.RoutePath] = page
	return page, nil
}

func (server *Server) allPages() []*PageData {
	server.pageMu.Lock()
	defer server.pageMu.Unlock()
	if server.pagesLoaded {
		return server.pages
	}
	site, err := server.currentSiteLocked()
	if err != nil {
		log.Printf("Could not rebuild site: %v", err)
		return nil
	}
	server.pages = nil
	server.failedURLs = nil
	for _, node := range FlattenFiles(site.Tree) {
		page, err := server.renderPageLocked(node)
		if err != nil {
			log.Printf("Could not render %s: %v", node.RoutePath, err)
			server.failedURLs = append(server.failedURLs, node.RoutePath)
			continue
		}
		server.pages = append(server.pages, page)
	}
	server.pagesLoaded = true
	return server.pages
}

func (server *Server) invalidateCache() {
	server.pageMu.Lock()
	defer server.pageMu.Unlock()
	server.site = nil
	server.pages = nil
	server.pagesLoaded = false
	server.failedURLs = nil
	server.pageCache = make(map[string]*PageData)
}

func (server *Server) startWatcher() error {
	watcher, err := fsnotify.NewWatcher()
	if err != nil {
		return err
	}
	server.watcher = watcher
	if err := server.addWatchedDirectories(server.options.DocsDir); err != nil {
		_ = watcher.Close()
		return err
	}
	go server.watchEvents()
	return nil
}

func (server *Server) addWatchedDirectories(root string) error {
	return filepath.Walk(root, func(path string, info os.FileInfo, err error) error {
		if err != nil {
			return nil
		}
		if !info.IsDir() {
			return nil
		}
		if path != root && IgnoredDirNames[info.Name()] {
			return filepath.SkipDir
		}
		return server.watcher.Add(path)
	})
}

func (server *Server) watchEvents() {
	for {
		select {
		case event, ok := <-server.watcher.Events:
			if !ok {
				return
			}
			if server.ignoredWatchPath(event.Name) {
				continue
			}
			if event.Has(fsnotify.Create) {
				if info, err := os.Stat(event.Name); err == nil && info.IsDir() {
					_ = server.addWatchedDirectories(event.Name)
				}
			}
			server.invalidateCache()
			server.scheduleReload()
		case err, ok := <-server.watcher.Errors:
			if !ok {
				return
			}
			log.Printf("Watcher error: %v", err)
		}
	}
}

func (server *Server) ignoredWatchPath(name string) bool {
	relative := filepath.ToSlash(mustRelative(server.options.DocsDir, name))
	if relative == "." || relative == "" {
		return false
	}
	return IgnoredDirNames[strings.Split(relative, "/")[0]]
}

// Close releases filesystem watches. HTTP connections are owned by net/http.
func (server *Server) Close() error {
	if server.watcher != nil {
		return server.watcher.Close()
	}
	return nil
}

func (server *Server) scheduleReload() {
	server.reloadMu.Lock()
	defer server.reloadMu.Unlock()
	if server.reloadTimer != nil {
		server.reloadTimer.Stop()
	}
	server.reloadTimer = time.AfterFunc(150*time.Millisecond, server.broadcastReload)
}

func (server *Server) broadcastReload() {
	server.sseMu.Lock()
	defer server.sseMu.Unlock()
	for client := range server.sseClients {
		select {
		case client <- struct{}{}:
		default:
		}
	}
}

func (server *Server) serveReload(writer http.ResponseWriter, request *http.Request) {
	if !server.options.Watcher {
		writeJSONError(writer, http.StatusNotFound, "Watcher ist aus (--watcher)")
		return
	}
	flusher, ok := writer.(http.Flusher)
	if !ok {
		writeJSONError(writer, http.StatusInternalServerError, "Streaming unavailable")
		return
	}
	writer.Header().Set("Content-Type", "text/event-stream")
	writer.Header().Set("Cache-Control", "no-cache, no-transform")
	writer.Header().Set("Connection", "keep-alive")
	_, _ = io.WriteString(writer, ":ok\n\n")
	flusher.Flush()

	client := make(chan struct{}, 1)
	server.sseMu.Lock()
	server.sseClients[client] = struct{}{}
	server.sseMu.Unlock()
	defer func() {
		server.sseMu.Lock()
		delete(server.sseClients, client)
		server.sseMu.Unlock()
	}()
	heartbeat := time.NewTicker(30 * time.Second)
	defer heartbeat.Stop()
	for {
		select {
		case <-request.Context().Done():
			return
		case <-client:
			_, _ = io.WriteString(writer, "event: reload\ndata: \n\n")
			flusher.Flush()
		case <-heartbeat.C:
			_, _ = io.WriteString(writer, ":heartbeat\n\n")
			flusher.Flush()
		}
	}
}

func (server *Server) serveClientAsset(writer http.ResponseWriter, name string) {
	switch name {
	case "app.js":
		writeAsset(writer, "text/javascript; charset=utf-8", []byte(client.AppJS))
	case "styles.css":
		writeAsset(writer, "text/css; charset=utf-8", []byte(client.StylesCSS))
	case "ariel-logo.svg":
		writeAsset(writer, "image/svg+xml", client.ArielLogoSVG)
	default:
		writeJSONError(writer, http.StatusNotFound, "Asset not found")
	}
}

func (server *Server) serveDocsAsset(writer http.ResponseWriter, request *http.Request) {
	root := http.Dir(server.options.DocsDir)
	handler := http.StripPrefix("/docs-assets/", http.FileServer(root))
	handler.ServeHTTP(writer, request)
}

func (server *Server) serveClientIndex(writer http.ResponseWriter) {
	source := client.IndexHTML
	var attributes []string
	if server.options.Watcher {
		attributes = append(attributes, `data-watcher="on"`)
	}
	elementsPath := filepath.Join(server.options.DocsDir, "elements.js")
	if stat, err := os.Stat(elementsPath); err == nil && stat.Mode().IsRegular() {
		attributes = append(attributes, `data-elements="on"`)
	}
	if len(attributes) > 0 {
		source = strings.Replace(
			source, "<body>", "<body "+strings.Join(attributes, " ")+">", 1,
		)
	}
	if logo := ResolveCustomLogo(server.options.DocsDir); logo != nil {
		source = strings.Replace(
			source, `src="`+DefaultLogoPath+`"`, `src="`+logo.URL+`"`, 1,
		)
	}
	writeAsset(writer, "text/html; charset=utf-8", []byte(source))
}

func allowedMethod(method string) bool {
	switch method {
	case http.MethodGet, http.MethodHead, http.MethodPost, http.MethodPatch, http.MethodDelete:
		return true
	default:
		return false
	}
}

func (server *Server) serveQuery(writer http.ResponseWriter, request *http.Request) {
	if !isLocalRequest(request) {
		writeJSONError(writer, http.StatusForbidden, "Nur lokal erlaubt")
		return
	}
	input := make(map[string]any)
	for key, values := range request.URL.Query() {
		if len(values) == 1 {
			input[key] = values[0]
		} else {
			input[key] = values
		}
	}
	name := strings.TrimPrefix(request.URL.Path, "/api/query/")
	result, err := runNodeQuery(server.options.DocsDir, name, input)
	if err != nil {
		writeNodeError(writer, err)
		return
	}
	writer.Header().Set("Content-Type", "application/json; charset=utf-8")
	_, _ = writer.Write(result)
}

func (server *Server) serveLogin(writer http.ResponseWriter, request *http.Request) {
	if !isLocalRequest(request) || request.Header.Get("Sec-Fetch-Site") == "cross-site" {
		writeJSONError(writer, http.StatusForbidden, "Nur lokal erlaubt")
		return
	}
	name := strings.TrimPrefix(request.URL.Path, "/api/login/")
	if err := loginNodeService(server.options.DocsDir, name); err != nil {
		writeNodeError(writer, err)
		return
	}
	writeJSON(writer, map[string]bool{"ok": true})
}

func isLocalRequest(request *http.Request) bool {
	host, _, err := net.SplitHostPort(request.RemoteAddr)
	if err != nil {
		host = request.RemoteAddr
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

func writeNodeError(writer http.ResponseWriter, err error) {
	status := http.StatusInternalServerError
	code := ""
	var nodeError *NodeError
	if errors.As(err, &nodeError) {
		status = nodeError.Status
		code = nodeError.Code
	}
	payload := map[string]any{"error": err.Error()}
	if code != "" {
		payload["code"] = code
	}
	writer.Header().Set("Content-Type", "application/json; charset=utf-8")
	writer.WriteHeader(status)
	if err := json.NewEncoder(writer).Encode(payload); err != nil {
		log.Printf("Could not encode query error: %v", err)
	}
}

func writeJSON(writer http.ResponseWriter, value any) {
	writer.Header().Set("Content-Type", "application/json; charset=utf-8")
	if err := json.NewEncoder(writer).Encode(value); err != nil {
		log.Printf("Could not encode response: %v", err)
	}
}

func writeJSONError(writer http.ResponseWriter, status int, message string) {
	writer.Header().Set("Content-Type", "application/json; charset=utf-8")
	writer.WriteHeader(status)
	if err := json.NewEncoder(writer).Encode(map[string]string{"error": message}); err != nil {
		log.Printf("Could not encode error response: %v", err)
	}
}

func writeAsset(writer http.ResponseWriter, contentType string, content []byte) {
	writer.Header().Set("Content-Type", contentType)
	_, _ = writer.Write(content)
}
