package main

import (
	"archive/zip"
	"bytes"
	"os"
	"path/filepath"
	"testing"
)

func TestUnzipTo(t *testing.T) {
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	f, err := zw.Create("runtime/SpruceLauncher.exe")
	if err != nil { t.Fatal(err) }
	f.Write([]byte("test-payload"))
	zw.Close()
	dir := t.TempDir()
	if err := unzipTo(buf.Bytes(), dir); err != nil { t.Fatal(err) }
	data, err := os.ReadFile(filepath.Join(dir, "runtime", "SpruceLauncher.exe"))
	if err != nil { t.Fatal(err) }
	if string(data) != "test-payload" { t.Fatalf("payload mismatch: %q", data) }
}

func TestUnzipTraversal(t *testing.T) {
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	f, _ := zw.Create("../evil.txt")
	f.Write([]byte("bad"))
	zw.Close()
	if err := unzipTo(buf.Bytes(), t.TempDir()); err == nil {
		t.Fatal("expected traversal error")
	}
}
