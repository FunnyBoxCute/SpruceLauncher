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
| `test-offline.js` | **离线纯逻辑单元测试**（只需 Node，无需 Electron / 联网 / 显示器）：加载器识别、版本号解析与比较、Maven 坐标、LiteLoader 列表映射、NBT 存档读取、降级不兼容判断、规则匹配、Modrinth 映射、主题清洗、配置默认值，共 76 项，全部读写都在临时目录内完成；`node tools/test-offline.js` 或 `npm run test:offline` |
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

## 界面对比度扫描

```bash
node tools/ui-contrast-scan.mjs --exe "<启动器路径>/SpruceLauncher.exe" --out report.json
```

- 以独立临时便携配置启动启动器，并按「主题 × 深浅色 × 背景 × 页面」逐组截图、计算每个可见文本 / 图标的 WCAG 对比度（正文 ≥ 4.5、大字与图标 ≥ 3.0）。
- 常用参数：`--pages home,settings,more,downloads`、`--themes ",twilight-demo,scan-light"`（空串代表默认主题）、`--tones light,dark`、`--bgs ",builtin:geometry"`、`--lite`（以低配模式启动）、`--shots`（保存截图到报告同级的 `contrast-shots/`）、`--keep`（保留临时实例目录）、`--port 9337`。
- 不达标项会列出元素、文本、实测对比度与前景 / 背景色，并作为退出码 1 返回，可直接接入发布前检查。
- 测试实例窗口会移到屏幕外，通常数十秒到一分半钟；扫描期间请勿手动操作弹出窗口。

## OptiFine 无头安装入口（`src/main/lib/optifine-headless.jar`）

该 jar 由 `tools/SpruceOptiFineInstaller.java` 编译而来（仅含一个调用 `optifine.Installer.doInstall` 的入口类，不含 OptiFine 任何代码），属于本地构建产物，未随源码提交；不安装 OptiFine 时缺少它不影响其他功能。从源码运行且需要安装 OptiFine 时，用任意一份 OptiFine 官方安装器 jar 作为编译期 classpath 自行生成：

```bash
mkdir -p tools/build-headless
javac -encoding UTF-8 -cp "OptiFine_<版本>_Installer.jar" -d tools/build-headless tools/SpruceOptiFineInstaller.java
jar cfe src/main/lib/optifine-headless.jar SpruceOptiFineInstaller -C tools/build-headless .
```

`tools/build-headless/` 与生成的 jar 均已列入 `.gitignore`。
