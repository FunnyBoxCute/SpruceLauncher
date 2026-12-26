# macOS 版源码构建说明（macos 分支）

本分支为云杉启动器 macOS 版发布分支，与 `main` 共享同一套跨平台源码（主进程自动识别 `process.platform === 'darwin'`），并跟踪 macOS 打包与发布相关调整。

## 环境要求
- macOS 10.15 或更高版本（支持 Intel `x64` 与 Apple Silicon `arm64`）
- Node.js >= 20
- `npm install` 安装依赖（Electron 44）

## 本地运行
```bash
npm start
```

## 打包 macOS 应用包（.app + .tar.gz）
```bash
# Apple Silicon (M 系列芯片，默认产物：spruce-launcher-<版本>-macos-arm64.tar.gz)
npm run package:mac -- --arch arm64

# Intel 芯片（产物：spruce-launcher-<版本>-macos-x64.tar.gz）
npm run package:mac -- --arch x64
```
产物输出在 `dist/` 目录下：
- `云杉启动器.app`：已重命名主程序与 Helper、写入 `Info.plist`（含 `CFBundleShortVersionString` 三段版本号）、生成 `icon.icns` 并放入应用资源。
- `spruce-launcher-<版本>-macos-<架构>.tar.gz`：保留符号链接（Framework 结构）与可执行权限，供分发与自动更新使用。

在 macOS 本机执行打包脚本时会自动进行 ad-hoc 签名；如需对外正式分发，可在 macOS 上用开发者证书正式签名并公证。

## 安装与首次打开
用户解压 `tar.gz` 后将 `云杉启动器.app` 拖入 `/Applications`。首次打开如遇「无法验证开发者」，可执行：
```bash
xattr -cr "/Applications/云杉启动器.app"
```

## 自动更新（GitHub Releases）
- 默认仓库：`FunnyBoxCute/SpruceLauncher`（可在设置中通过 `updateRepo` / 加速前缀 `updateProxy` 调整）。
- macOS 客户端自动选择带 `arm64` / `x64` 标识的 `macos-*.tar.gz` 资产，并使用 `SHA256SUMS.txt`（或同名 `.sha256`）校验 SHA-256。
- 下载完成后在后台等待当前进程退出，自动替换 `.app`、执行 `xattr -dr com.apple.quarantine` 去除隔离属性并重新打开。
- 发布 Release 时请同时上传 Windows 安装程序与两个架构的 macOS `tar.gz`，再附上 `SHA256SUMS.txt`（可用 `python tools/release-assets.py` 生成）。
