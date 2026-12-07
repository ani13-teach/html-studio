package main

import (
	"context"
	"github.com/wailsapp/wails/v2"
	"github.com/wailsapp/wails/v2/pkg/options"
	"github.com/wailsapp/wails/v2/pkg/options/assetserver"
	"github.com/wailsapp/wails/v2/pkg/options/windows"
	"os"
	"path/filepath"
)

func main() {
	app := NewApp()
	root, err := projectRoot()
	if err == nil {
		err = app.start(root)
	}
	if err != nil {
		showError(err.Error())
		return
	}
	defer app.shutdown(context.Background())
	profile := ""
	if data := os.Getenv("HTML_STUDIO_DATA_DIR"); data != "" {
		profile = filepath.Join(data, "desktop-profile")
	}
	err = wails.Run(&options.App{
		Title: "HTML Studio", Width: 1100, Height: 700, MinWidth: 900, MinHeight: 560,
		Frameless: false, Fullscreen: false, DisableResize: false,
		WindowStartState: options.Maximised,
		Windows:          &windows.Options{Theme: windows.Light, WebviewUserDataPath: profile},
		AssetServer:      &assetserver.Options{Handler: app.handler()},
		BackgroundColour: &options.RGBA{R: 248, G: 249, B: 250, A: 255},
		OnShutdown:       app.shutdown,
	})
	if err != nil {
		showError(err.Error())
	}
}
