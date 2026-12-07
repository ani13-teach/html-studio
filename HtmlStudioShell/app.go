package main

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

const shellOrigin = "http://wails.localhost"

type App struct {
	node     *exec.Cmd
	url      string
	done     chan struct{}
	stopOnce sync.Once
}

func NewApp() *App { return &App{} }

func projectRoot() (string, error) {
	if root := os.Getenv("HTML_STUDIO_ROOT"); root != "" {
		if _, err := os.Stat(filepath.Join(root, "server.mjs")); err != nil {
			return "", fmt.Errorf("找不到本地服务：%w", err)
		}
		return root, nil
	}
	executable, err := os.Executable()
	if err != nil {
		return "", err
	}
	working, _ := os.Getwd()
	for _, base := range []string{filepath.Dir(executable), working} {
		for root, i := base, 0; i < 6; root, i = filepath.Dir(root), i+1 {
			if _, err := os.Stat(filepath.Join(root, "server.mjs")); err == nil {
				return root, nil
			}
		}
	}
	return "", fmt.Errorf("找不到 server.mjs，请从 HTML Studio 项目目录启动")
}

func (a *App) start(root string) error {
	a.node = exec.Command("node", "server.mjs")
	a.node.Dir = root
	a.node.Env = append(os.Environ(), "PORT=0", "HTML_STUDIO_NO_TRAY=1")
	hideConsole(a.node)
	output, err := a.node.StdoutPipe()
	if err != nil {
		return err
	}
	a.node.Stderr = io.Discard
	if err = a.node.Start(); err != nil {
		return fmt.Errorf("启动服务失败，请检查 Node.js：%w", err)
	}
	ready := make(chan string, 1)
	scanned := make(chan struct{})
	go func() {
		defer close(scanned)
		scanner := bufio.NewScanner(output)
		for scanner.Scan() {
			if line := scanner.Text(); strings.HasPrefix(line, "HTML Studio：http://127.0.0.1:") {
				select {
				case ready <- strings.TrimPrefix(line, "HTML Studio："):
				default:
				}
			}
		}
	}()
	a.done = make(chan struct{})
	go func() { <-scanned; _ = a.node.Wait(); close(a.done) }()
	select {
	case a.url = <-ready:
		client := localClient(3 * time.Second)
		response, err := client.Get(a.url + "/api/state")
		if err == nil {
			defer response.Body.Close()
			var state struct {
				AppID     string `json:"appId"`
				ProcessID int    `json:"processId"`
			}
			if response.StatusCode == http.StatusOK && json.NewDecoder(response.Body).Decode(&state) == nil && state.AppID == "html-studio" && state.ProcessID == a.node.Process.Pid {
				return nil
			}
		}
		a.shutdown(context.Background())
		return fmt.Errorf("本地服务状态检查失败")
	case <-a.done:
		return fmt.Errorf("本地服务启动失败，请检查配置文件和数据目录")
	case <-time.After(15 * time.Second):
		_ = a.node.Process.Kill()
		<-a.done
		return fmt.Errorf("本地服务启动超时")
	}
}

func localClient(timeout time.Duration) *http.Client {
	return &http.Client{Timeout: timeout, Transport: &http.Transport{Proxy: nil}}
}

func (a *App) shutdown(context.Context) {
	a.stopOnce.Do(func() {
		if a.node == nil || a.node.Process == nil {
			return
		}
		select {
		case <-a.done:
			return
		default:
		}
		client := localClient(3 * time.Second)
		if response, err := client.Get(a.url + "/api/state"); err == nil {
			var state struct {
				Token string `json:"token"`
			}
			err = json.NewDecoder(response.Body).Decode(&state)
			response.Body.Close()
			if err == nil && state.Token != "" {
				request, _ := http.NewRequest(http.MethodPost, a.url+"/api/service/stop", strings.NewReader("{}"))
				request.Header.Set("Content-Type", "application/json")
				request.Header.Set("X-Local-Token", state.Token)
				if result, err := client.Do(request); err == nil {
					io.Copy(io.Discard, result.Body)
					result.Body.Close()
				}
			}
		}
		select {
		case <-a.done:
		case <-time.After(10 * time.Second):
			_ = a.node.Process.Kill()
			<-a.done
		}
	})
}

func (a *App) handler() http.Handler {
	target, _ := url.Parse(a.url)
	proxy := &httputil.ReverseProxy{
		Rewrite: func(request *httputil.ProxyRequest) {
			request.SetURL(target)
			request.Out.Host = target.Host
			// Only requests validated against the desktop origin reach this translation.
			if request.In.Header.Get("Origin") == shellOrigin {
				request.Out.Header.Set("Origin", target.String())
			}
			request.Out.Header.Del("Sec-Fetch-Site")
		},
		Transport:     &http.Transport{Proxy: nil},
		FlushInterval: -1,
		ErrorHandler: func(w http.ResponseWriter, r *http.Request, err error) {
			http.Error(w, "本地服务连接失败，请重新启动 HTML Studio。", http.StatusBadGateway)
		},
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		origin := r.Header.Get("Origin")
		if r.Host != "wails.localhost" || (origin != "" && origin != shellOrigin) || r.Header.Get("Sec-Fetch-Site") == "cross-site" {
			http.Error(w, "不接受其他网页的请求。", http.StatusForbidden)
			return
		}
		proxy.ServeHTTP(w, r)
	})
}
