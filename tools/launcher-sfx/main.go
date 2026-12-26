package main

import (
	"archive/zip"
	"bytes"
	_ "embed"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	goruntime "runtime"
	"strings"
)

//go:embed bundle.zip
var bundle []byte

const runtimeDirName = "runtime"
const runtimeVersion = "1.1.2"

func main() {
	exe, err := os.Executable()
	if err != nil {
		messageBox("云杉启动器", "无法获取程序路径：\n"+err.Error(), true)
		return
	}
	if resolved, err := filepath.EvalSymlinks(exe); err == nil {
		exe = resolved
	}
	base := filepath.Dir(exe)
	runtimeDir := filepath.Join(base, runtimeDirName)

	targetName := "SpruceLauncher.exe"
	if goruntime.GOOS != "windows" {
		targetName = "SpruceLauncher"
	}
	target := filepath.Join(runtimeDir, targetName)
	marker := filepath.Join(runtimeDir, ".ready")

	needExtract := true
	if data, err := os.ReadFile(marker); err == nil && strings.TrimSpace(string(data)) == runtimeVersion {
		needExtract = false
	}
	if needExtract {
		messageBox("云杉启动器", "首次启动需要释放运行文件（约 300MB）。\n\n点击“确定”后请稍候（约 5–20 秒），完成后会自动打开启动器。", false)
		if err := os.RemoveAll(runtimeDir); err != nil {
			messageBox("云杉启动器", "无法清理旧运行文件：\n"+err.Error(), true)
			return
		}
		if err := unzipTo(bundle, base); err != nil {
			messageBox("云杉启动器", "释放运行文件失败：\n"+err.Error(), true)
			return
		}
		if err := os.WriteFile(marker, []byte(runtimeVersion), 0644); err != nil {
			messageBox("云杉启动器", "写入完成标记失败：\n"+err.Error(), true)
			return
		}
	}

	if _, err := os.Stat(target); err != nil {
		messageBox("云杉启动器", "运行文件不完整：\n"+target+"\n\n请删除 runtime 文件夹后重试。", true)
		return
	}

	cmd := exec.Command(target, os.Args[1:]...)
	cmd.Dir = runtimeDir
	cmd.Env = append(os.Environ(), "SPRUCE_PORTABLE_DIR="+base)
	if err := cmd.Start(); err != nil {
		messageBox("云杉启动器", "启动主程序失败：\n"+err.Error(), true)
		return
	}
	_ = cmd.Process.Release()
}

func unzipTo(data []byte, base string) error {
	zr, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		return err
	}
	cleanBase := filepath.Clean(base)
	sep := string(os.PathSeparator)
	for _, f := range zr.File {
		if f.Name == "" {
			continue
		}
		dest := filepath.Join(cleanBase, filepath.FromSlash(f.Name))
		if dest != cleanBase && !strings.HasPrefix(dest, cleanBase+sep) {
			return fmt.Errorf("压缩包包含非法路径: %s", f.Name)
		}
		if f.FileInfo().IsDir() {
			if err := os.MkdirAll(dest, 0755); err != nil {
				return err
			}
			continue
		}
		if err := os.MkdirAll(filepath.Dir(dest), 0755); err != nil {
			return err
		}
		rc, err := f.Open()
		if err != nil {
			return err
		}
		out, err := os.OpenFile(dest, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, f.Mode())
		if err != nil {
			rc.Close()
			return err
		}
		_, copyErr := io.Copy(out, rc)
		closeErr := out.Close()
		rc.Close()
		if copyErr != nil {
			return copyErr
		}
		if closeErr != nil {
			return closeErr
		}
	}
	return nil
}
