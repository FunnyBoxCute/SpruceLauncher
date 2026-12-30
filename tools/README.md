# 开发测试脚本

本目录脚本在 Electron 主进程中直接调用 `src/main/lib`，用于验证版本清单、加载器安装、Modrinth 接口与启动参数。请使用独立的配置目录运行，避免污染日常 `.spruce` 数据：

```bash
# Linux / macOS
XDG_CONFIG_HOME="$PWD/.test-config" npx electron tools/test-core.js

# Windows PowerShell
$env:APPDATA="$PWD\.test-appdata"; npx electron tools/test-core.js
```

| 脚本 | 作用 |
| --- | --- |
| `test-offline.js` | **离线纯逻辑单元测试**（只需 Node，无需 Electron / 联网 / 显示器）：加载器识别、版本号解析与比较、Maven 坐标、LiteLoader 列表映射、NBT 存档读取、降级不兼容判断、规则匹配、Modrinth 映射、主题清洗、配置默认值、跨平台辅助与 tar.gz 解压、多实例命名与基础版本识别、拖入整合包与模组解析（PCL/CurseForge/Modrinth/HMCL/MultiMC/MCBBS 格式与加载器/版本区间兼容匹配）、.rar / .7z 整合包解压（7z-wasm 真实解压与端到端导入）、下载报错日志分析（网络错误码、HTTP 状态、安装器日志翻译与 http.js 集成）、启动器自动更新（GitHub Releases 版本比较与安装包/SHA256 选择），共 152 项，全部读写都在临时目录内完成；`node tools/test-offline.js` 或 `npm run test:offline` |
| `build/package.js` | **三平台打包脚本**：`--platform darwin\|linux\|win32`、`--arch arm64\|x64`、`--out <目录>`、`--electron-zip <本地Electron包>`（详见下文「三平台打包」） |
| `ui-contrast-scan.mjs` | **界面对比度自动扫描**（只需 Node，零依赖）：以临时便携配置离屏启动启动器，遍历「主题 × 深浅色 × 背景 × 页面」组合，截图并逐元素计算 WCAG 对比度（正文 4.5 / 大字与图标 3.0），输出 JSON 报告；存在不达标项时退出码为 1。用法见下方 |
| `test-core.js` | 版本清单、四类加载器版本列表、Modrinth 接口、新闻、设备码接口、早期版本安装 |
| `test-launch.js` | 对已安装版本执行 `dryRun`，校验 JVM / 游戏参数与占位符替换 |
| `test-install263.js` | 完整安装 26.3（约 640MB） |
| `test-run263.js` | 真实启动 26.3，运行约 22 秒后结束；需 Java 25，脚本内默认 Java 路径需按本机情况修改 |
| `test-forge.js` | 调用 Forge 安装器安装并做 dry-run 参数检查 |
| `test-fabric.js` | 安装 Fabric 并做 dry-run 参数检查 |
| `smoke.js` | 渲染层冒烟测试并输出 `smoke.png` |

构建安装向导见 `tools/installer/spruce-installer.iss`（Inno Setup 5.6.1 Unicode），编译后用 `python tools/installer/force-admin.py <安装包路径>` 写入 `requireAdministrator` 清单。

## 离线单元测试

```bash
node tools/test-offline.js      # 或 npm run test:offline
```

只依赖 Node（建议 20+），不需要 Electron、网络或图形界面。测试会用桩模块替换 `electron` 与 `adm-zip`，并把全部读写限制在系统临时目录下的独立文件夹（`SPRUCE_PORTABLE_DIR`），结束自动清理，不会影响 `%APPDATA%\.spruce` 里的日常配置。存在失败项时退出码为 1。

## 三平台打包

```bash
npm run package:mac                      # macOS（默认当前架构，可追加 -- --arch x64 / arm64）
npm run package:mac -- --arch arm64 --out dist
npm run package:win                      # Windows 便携运行时目录
npm run package:linux                    # Linux 目录 + tar.gz（实验性，未充分测试）
```

- 脚本使用 `adm-zip`（需先 `npm install`）解开官方 Electron 发行包；默认从 `https://npmmirror.com/mirrors/electron` 下载，缓存于 `tools/build/.cache/`，也可用 `--electron-zip` 指定本地包跳过下载（校验和取自同目录 `SHASUMS256.txt`）。
- **macOS 输出**：`dist/macos-<arch>/云杉启动器.app` 与 `dist/spruce-launcher-<版本>-macos-<arch>.tar.gz`。脚本会把主程序改名为 `SpruceLauncher`、同步重命名 `Contents/Frameworks/SpruceLauncher Helper*.app`、更新主程序与 Helper 的 `Info.plist`（名称、版本、Bundle ID、图标），生成 `icon.icns`（来自 `tools/installer/setup-icon.ico` 的各尺寸 PNG），并将精简后的应用代码放入 `Contents/Resources/app`。
- **macOS 签名 / 公证**（需在 macOS 上执行）：
  ```bash
  # 本机临时使用（ad-hoc）
  codesign --force --deep --sign - "dist/macos-arm64/云杉启动器.app"
  xattr -dr com.apple.quarantine "dist/macos-arm64/云杉启动器.app"

  # 正式分发：Developer ID 签名 + 公证 + 装订
  codesign --force --deep --options runtime --sign "Developer ID Application: <名字> (TEAMID)" "dist/macos-arm64/云杉启动器.app"
  ditto -c -k --keepParent "dist/macos-arm64/云杉启动器.app" dist/SpruceLauncher.zip
  xcrun notarytool submit dist/SpruceLauncher.zip --apple-id <AppleID> --team-id <TEAMID> --password <App专用密码> --wait
  xcrun stapler staple "dist/macos-arm64/云杉启动器.app"
  ```
- **Windows**：`npm run package:win` 产出 `dist/spruce-launcher-<版本>-windows-<arch>/`（`SpruceLauncher.exe` + `resources/app`），再配合 `tools/installer/spruce-installer.iss` 打包安装程序。
- **Linux**：产出目录与对应 tar.gz（保留可执行位；`chrome-sandbox` 需 root 所有并带 setuid 位，打包脚本写入 4755，具体以发行版策略为准）。

## 界面对比度扫描

```bash
node tools/ui-contrast-scan.mjs --exe "D:/云杉启动器/发布/BETA1.7/Spruce Launcher BETA1.7/Spruce Launcher BETA1.7.exe" --out report.json
```

- 以独立临时便携配置启动启动器，并按「主题 × 深浅色 × 背景 × 页面」逐组截图、计算每个可见文本 / 图标的 WCAG 对比度（正文 ≥ 4.5、大字与图标 ≥ 3.0）。
- 常用参数：`--pages home,settings,more,downloads`、`--themes ",twilight-demo,scan-light"`（空串代表默认主题）、`--tones light,dark`、`--bgs ",builtin:geometry"`、`--lite`（以低配模式启动）、`--shots`（保存截图到报告同级的 `contrast-shots/`）、`--keep`（保留临时实例目录）、`--port 9337`。
- 不达标项会列出元素、文本、实测对比度与前景 / 背景色，并作为退出码 1 返回，可直接接入发布前检查。
- 测试实例窗口会移到屏幕外，通常数十秒到一分半钟；扫描期间请勿手动操作弹出窗口。

## 自动更新发布文件整理

`python tools/release-assets.py --version 1.0.3 --win <安装程序.exe> --mac <macos-arm64.tar.gz>`：把发布文件整理到 `release-1.0.3/` 并生成 `SHA256SUMS.txt`，直接拖进 GitHub Releases 网页即可支持客户端自动更新。加 `--set-version` 可同时修改 `package.json` 与 `.iss` 的版本号。
