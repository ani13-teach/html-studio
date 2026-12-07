package main

import (
	"os/exec"
	"syscall"
	"unsafe"
)

func hideConsole(command *exec.Cmd) { command.SysProcAttr = &syscall.SysProcAttr{HideWindow: true} }

func showError(message string) {
	title, _ := syscall.UTF16PtrFromString("HTML Studio")
	text, _ := syscall.UTF16PtrFromString(message)
	syscall.NewLazyDLL("user32.dll").NewProc("MessageBoxW").Call(0, uintptr(unsafe.Pointer(text)), uintptr(unsafe.Pointer(title)), 0x10)
}
