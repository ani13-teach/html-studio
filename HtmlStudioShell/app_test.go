package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestDesktopOriginProxy(t *testing.T) {
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Host == "wails.localhost" || r.Header.Get("Sec-Fetch-Site") != "" {
			t.Error("desktop headers reached backend")
		}
		if r.Method == "POST" && (r.Header.Get("Origin") != "http://"+r.Host || r.Header.Get("X-Local-Token") != "test-token") {
			t.Error("request credentials were changed")
		}
		w.Header().Set("Content-Security-Policy", "default-src 'self'")
		w.Write([]byte(r.URL.RequestURI()))
	}))
	defer backend.Close()
	handler := (&App{url: backend.URL}).handler()
	for _, route := range []string{"/", "/styles.css", "/app.js", "/api/state", "/api/result?id=test"} {
		request := httptest.NewRequest("GET", shellOrigin+route, nil)
		request.Header.Set("Sec-Fetch-Site", "same-origin")
		result := httptest.NewRecorder()
		handler.ServeHTTP(result, request)
		if result.Code != 200 || result.Body.String() != route || result.Header().Get("Content-Security-Policy") == "" {
			t.Fatalf("route %s: %d %s", route, result.Code, result.Body.String())
		}
	}
	request := httptest.NewRequest("POST", shellOrigin+"/api/settings", strings.NewReader("{}"))
	request.Header.Set("Origin", shellOrigin)
	request.Header.Set("X-Local-Token", "test-token")
	result := httptest.NewRecorder()
	handler.ServeHTTP(result, request)
	if result.Code != 200 {
		t.Fatal(result.Code)
	}
	for _, headers := range []map[string]string{{"Origin": "https://evil.example"}, {"Origin": "null"}, {"Sec-Fetch-Site": "cross-site"}} {
		request := httptest.NewRequest("POST", shellOrigin+"/api/settings", strings.NewReader("{}"))
		for k, v := range headers {
			request.Header.Set(k, v)
		}
		result := httptest.NewRecorder()
		handler.ServeHTTP(result, request)
		if result.Code != 403 {
			t.Fatal("foreign request was accepted")
		}
	}
	request = httptest.NewRequest("GET", "http://evil.example/api/state", nil)
	result = httptest.NewRecorder()
	handler.ServeHTTP(result, request)
	if result.Code != 403 {
		t.Fatal("foreign host was accepted")
	}
}

func TestRealBackendLifecycle(t *testing.T) {
	temp := t.TempDir()
	t.Setenv("HTML_STUDIO_DATA_DIR", filepath.Join(temp, "data"))
	root, err := projectRoot()
	if err != nil {
		t.Fatal(err)
	}
	app := NewApp()
	if err := app.start(root); err != nil {
		t.Fatal(err)
	}
	defer app.shutdown(context.Background())
	handler := app.handler()
	result := httptest.NewRecorder()
	handler.ServeHTTP(result, httptest.NewRequest("GET", shellOrigin+"/", nil))
	if result.Code != 200 || !strings.Contains(result.Body.String(), "generate-button") {
		t.Fatal("homepage not loaded")
	}
	result = httptest.NewRecorder()
	handler.ServeHTTP(result, httptest.NewRequest("GET", shellOrigin+"/api/state", nil))
	var state struct{ Token string }
	if err := json.Unmarshal(result.Body.Bytes(), &state); err != nil {
		t.Fatal(err)
	}
	request := httptest.NewRequest("POST", shellOrigin+"/api/settings", strings.NewReader("{\"reasoningLevel\":\"medium\"}"))
	request.Header.Set("Origin", shellOrigin)
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("X-Local-Token", state.Token)
	result = httptest.NewRecorder()
	handler.ServeHTTP(result, request)
	if result.Code != 200 {
		t.Fatal(result.Code, result.Body.String())
	}
	request = httptest.NewRequest("POST", shellOrigin+"/api/settings", strings.NewReader("{}"))
	request.Header.Set("Origin", shellOrigin)
	result = httptest.NewRecorder()
	handler.ServeHTTP(result, request)
	if result.Code != 403 {
		t.Fatal("token protection missing")
	}
	app.shutdown(context.Background())
	select {
	case <-app.done:
	default:
		t.Fatal("backend still running")
	}
	if response, err := localClient(0).Get(app.url + "/api/state"); err == nil {
		response.Body.Close()
		t.Fatal("backend port still open")
	}
	config, err := os.ReadFile(filepath.Join(temp, "data", "config.json"))
	if err != nil || !strings.Contains(string(config), "medium") {
		t.Fatal("settings were not persisted")
	}
}
