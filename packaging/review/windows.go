//go:build windows

// Native per-user review installer. No shell, elevation or scheduled task.
package main

import (
	"archive/zip"
	"bufio"
	"bytes"
	"crypto/sha256"
	_ "embed"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"time"
	"unsafe"
)

//go:embed payload.zip
var payload []byte
var ui = syscall.NewLazyDLL("user32.dll")
var shell = syscall.NewLazyDLL("shell32.dll")
var window, status, elapsed, openButton, retry uintptr
var events = make(chan string, 128)
var stop = make(chan struct{})
var started = time.Now()
var done, ready, closing bool

const address = "http://127.0.0.1:32789"

// The window thread owns these UTF-16 arguments. Keep them alive across
// lazy DLL lookup and nested callbacks until the native call returns.
var arguments []*uint16

func str(s string) uintptr {
	p := syscall.StringToUTF16Ptr(s)
	arguments = append(arguments, p)
	return uintptr(unsafe.Pointer(p))
}
func invoke(proc *syscall.LazyProc, args ...uintptr) uintptr {
	refs := arguments
	arguments = nil
	r, _, _ := proc.Call(args...)
	runtime.KeepAlive(refs)
	return r
}
func call(name string, args ...uintptr) uintptr { return invoke(ui.NewProc(name), args...) }
func label(h uintptr, s string)                 { call("SetWindowTextW", h, str(s)) }
func control(class, title string, x, y, w, h, id uintptr) uintptr {
	c := call("CreateWindowExW", 0, str(class), str(title), 0x50000000, x, y, w, h, window, id, 0, 0)
	font, _, _ := syscall.NewLazyDLL("gdi32.dll").NewProc("GetStockObject").Call(17)
	call("SendMessageW", c, 0x30, font, 1)
	return c
}
func unpack() (string, error) {
	base := os.Getenv("LOCALAPPDATA")
	if !filepath.IsAbs(base) {
		return "", fmt.Errorf("LocalAppData 不可用")
	}
	root := filepath.Join(base, "Programs", "StillOnReview")
	if e := os.MkdirAll(root, 0700); e != nil {
		return "", e
	}
	hash := sha256.Sum256(payload)
	dest := filepath.Join(root, fmt.Sprintf("%x", hash[:10]))
	if _, e := os.Stat(filepath.Join(dest, "runtime", "bun.exe")); e == nil {
		return dest, nil
	}
	tmp, e := os.MkdirTemp(root, "install-")
	if e != nil {
		return "", e
	}
	defer os.RemoveAll(tmp)
	z, e := zip.NewReader(bytes.NewReader(payload), int64(len(payload)))
	if e != nil {
		return "", e
	}
	for i, f := range z.File {
		if i%200 == 0 {
			events <- fmt.Sprintf("正在安装到当前用户目录 · %d / %d", i, len(z.File))
		}
		select {
		case <-stop:
			return "", fmt.Errorf("已取消")
		default:
		}
		if !filepath.IsLocal(f.Name) {
			return "", fmt.Errorf("文件名无效")
		}
		if f.FileInfo().IsDir() {
			continue
		}
		path := filepath.Join(tmp, f.Name)
		if e = os.MkdirAll(filepath.Dir(path), 0700); e != nil {
			return "", e
		}
		in, e := f.Open()
		if e != nil {
			return "", e
		}
		out, e := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
		if e != nil {
			in.Close()
			return "", e
		}
		_, e = io.Copy(out, in)
		in.Close()
		ce := out.Close()
		if e != nil {
			return "", e
		}
		if ce != nil {
			return "", ce
		}
	}
	return dest, os.Rename(tmp, dest)
}
func serve() error {
	dir, e := unpack()
	if e != nil {
		return e
	}
	events <- "启动运行环境 · 无需 PowerShell"
	cmd := exec.Command(filepath.Join(dir, "runtime", "bun.exe"), "--no-env-file", "packaging/review/review.ts")
	cmd.Dir = dir
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	out, e := cmd.StdoutPipe()
	if e != nil {
		return e
	}
	in, e := cmd.StdinPipe()
	if e != nil {
		return e
	}
	if e = cmd.Start(); e != nil {
		return e
	}
	ended := make(chan struct{})
	defer close(ended)
	go func() {
		select {
		case <-stop:
			in.Close()
		case <-ended:
		}
	}()
	scan := bufio.NewScanner(out)
	for scan.Scan() {
		if s := scan.Text(); strings.HasPrefix(s, "REVIEW ") {
			events <- strings.TrimPrefix(s, "REVIEW ")
		}
	}
	if scan.Err() != nil {
		in.Close()
	}
	return cmd.Wait()
}
func begin() {
	started = time.Now()
	done = false
	ready = false
	call("EnableWindow", openButton, 0)
	call("EnableWindow", retry, 0)
	label(status, "正在校验安装文件…")
	go func() {
		e := serve()
		if e != nil {
			events <- "EXIT " + e.Error()
		} else {
			events <- "EXIT 服务已停止"
		}
	}()
}

var lastError string

func handler(h, m, w, l uintptr) uintptr {
	switch m {
	case 0x10:
		if !closing {
			if !done && call("MessageBoxW", h, str("退出会停止测试服务，请先保存工作。继续退出？"), str("StillOn"), 0x24) != 6 {
				return 0
			}
			closing = true
			close(stop)
		}
		if done {
			call("DestroyWindow", h)
		} else {
			label(status, "正在停止…")
		}
	case 2:
		call("PostQuitMessage", 0)
	case 0x111:
		if w == 1 && ready {
			r := invoke(shell.NewProc("ShellExecuteW"), h, str("open"), str(address), 0, 0, 1)
			if r <= 32 {
				label(status, "请复制下方地址，用浏览器打开。")
			}
		} else if w == 2 && done && !closing {
			lastError = ""
			begin()
		}
	case 0x113:
		if !ready && !done {
			label(elapsed, fmt.Sprintf("已等待 %d 秒", int(time.Since(started).Seconds())))
		}
		for {
			select {
			case s := <-events:
				switch {
				case s == "READY":
					ready = true
					label(status, "安装完成，本地服务已通过健康检查。")
					label(elapsed, "运行中")
					call("EnableWindow", openButton, 1)
				case strings.HasPrefix(s, "ERROR "):
					lastError = s[6:]
				case strings.HasPrefix(s, "EXIT "):
					done = true
					ready = false
					if closing {
						call("DestroyWindow", h)
						return 0
					}
					if lastError == "" {
						lastError = s[5:]
					}
					label(status, lastError)
					label(elapsed, "未运行")
					call("EnableWindow", openButton, 0)
					call("EnableWindow", retry, 1)
				default:
					label(status, s)
				}
			default:
				return 0
			}
		}
	default:
		return call("DefWindowProcW", h, m, w, l)
	}
	return 0
}

type wc struct {
	style                                  uint32
	proc                                   uintptr
	clsExtra, winExtra                     int32
	instance, icon, cursor, bg, menu, name uintptr
}

func main() {
	runtime.LockOSThread()
	// Use Windows DPI virtualization for this fixed-size review window.
	if r, _, _ := shell.NewProc("IsUserAnAdmin").Call(); r != 0 {
		call("MessageBoxW", 0, str("请用普通用户权限打开测试版，无需管理员权限。"), str("StillOn"), 48)
		return
	}
	if call("MessageBoxW", 0, str("安装到当前用户的 Programs\\StillOnReview 文件夹。\n不修改正式版，不注册后台任务。下次仍请双击此文件。"), str("StillOn · private review"), 0x41) != 1 {
		return
	}
	mod, _, _ := syscall.NewLazyDLL("kernel32.dll").NewProc("GetModuleHandleW").Call(0)
	name := syscall.StringToUTF16Ptr("StillOnReview")
	c := wc{proc: syscall.NewCallback(handler), instance: mod, cursor: call("LoadCursorW", 0, 32512), bg: 16, name: uintptr(unsafe.Pointer(name))}
	var pinned runtime.Pinner
	pinned.Pin(&c)
	pinned.Pin(name)
	defer pinned.Unpin()
	call("RegisterClassW", uintptr(unsafe.Pointer(&c)))
	window = call("CreateWindowExW", 0, c.name, str("StillOn · private review"), 0x10ca0000, 0x80000000, 0, 520, 290, 0, 0, mod, 0)
	if window == 0 {
		call("MessageBoxW", 0, str("无法创建安装窗口"), str("StillOn"), 16)
		return
	}
	control("STATIC", "本机安装检查    /    当前用户", 24, 20, 310, 28, 0)
	elapsed = control("STATIC", "", 360, 20, 116, 28, 0)
	status = control("STATIC", "", 24, 60, 450, 64, 0)
	edit := control("EDIT", address, 24, 132, 440, 26, 0)
	call("SendMessageW", edit, 0xcf, 1, 0)
	control("STATIC", "退出窗口会停止测试服务。", 24, 195, 217, 30, 0)
	retry = control("BUTTON", "重试", 246, 186, 80, 36, 2)
	openButton = control("BUTTON", "打开 StillOn", 338, 186, 138, 36, 1)
	call("SetTimer", window, 1, 100, 0)
	begin()
	var msg [8]uintptr
	pinned.Pin(&msg)
	ptr := uintptr(unsafe.Pointer(&msg))
	for int32(call("GetMessageW", ptr, 0, 0, 0)) > 0 {
		call("TranslateMessage", ptr)
		call("DispatchMessageW", ptr)
	}
	runtime.KeepAlive(name)
}
