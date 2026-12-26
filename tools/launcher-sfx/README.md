# 可选单 EXE 自解压壳（Go）

> 说明：当前发布的 `Spruce Launcher BETA1.7.exe` 为轻量启动入口，直接调用同目录 `runtime\SpruceLauncher.exe`（无需自解压）。本目录是另一种可选打包方式：把 `runtime\` 嵌入单个 Go exe，首次运行时释放。

工作方式：

1. 首次运行：在 EXE 同目录生成 `runtime\`，解压内嵌 `bundle.zip`，写入 `.ready`（内容与 `main.go` 中 `runtimeVersion` 一致）。
2. 后续运行：`.ready` 匹配时直接启动 `runtime\SpruceLauncher.exe`。
3. 传递环境变量 `SPRUCE_PORTABLE_DIR=<EXE 目录>`，主程序据此把便携数据写到 `<EXE 目录>\.spruce\`。

## 构建（Go 1.23+）

```bash
# 1. 在本目录生成 bundle.zip（把实际的 runtime 目录路径传给脚本；zip 内顶层目录名必须为 runtime）
# root 替换为本机已打包好的 runtime 目录路径（下例以第三个参数传入）
python -c "import os,zipfile,sys; root=sys.argv[1]; z=zipfile.ZipFile('bundle.zip','w',zipfile.ZIP_DEFLATED,allowZip64=True); [z.write(os.path.join(b,f), 'runtime/'+os.path.relpath(os.path.join(b,f),root).replace(os.sep,'/')) for b,_,fs in os.walk(root) for f in fs]; z.close()" "<runtime 目录>"

# 2. 编译 Windows GUI 程序（嵌入 bundle.zip 后体积约 150MB）
GOOS=windows GOARCH=amd64 CGO_ENABLED=0 go build -trimpath -ldflags="-s -w -H windowsgui" -o "SpruceLauncher-sfx.exe" .
```

`bundle.zip` 与 `*.syso` 已列入 `.gitignore`，请勿打进源码发布包；构建完成后可删除本地 `bundle.zip`。
