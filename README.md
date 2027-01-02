# 云杉启动器 · Spruce Launcher

Minecraft 启动器，支持 Java 原版与 **Fabric / Forge / NeoForge / Quilt / OptiFine / LiteLoader / Cleanroom** 加载器，**Horizon**，以及 **基岩版** 检测、启动、历史版本下载与内容导入（可在「设置 → 更多」开启实验性的基岩版多版本隔离实例与 LeviLamina 加载器 / 模组支持）。界面按 `启动器.pptx` 设计稿独立原创实现，未 fork 任何第三方启动器代码。当前版本 **1.2.6.1**（正式版）。

## 功能一览

| 模块 | 状态 | 说明 |
| --- | --- | --- |
| 游戏版本下载 | ✅ | 正式版 / 快照与预发布 / 远古版本均可筛选下载；无论是否已安装，点击「安装」都会先给版本命名再独立下载一套完整文件，同一游戏版本可同时安装多份实例；支持 Mojang 官方、BMCLAPI 与智能多源 |
| 模组加载器 | ✅ | Fabric / Quilt 官方 meta 合并；Forge / NeoForge / OptiFine / Cleanroom 调用官方安装器（无头）自动安装；LiteLoader 按官方核心与依赖合成版本，支持 1.5.2–1.12.2 的对应版本；所有加载器实例统一命名为「加载器-游戏版本号」（如 `Fabric-26.4.1`、`Forge-1.20.1`、`NeoForge-26.1.2`）；旧版本装好的加载器实例启动时自动连文件夹一起改名；Horizon 在「下载 → Horizon」标签里下载官方运行时与 Nightly 构建，不需要 Java，版本名为 `Horizon-游戏版本号`（如 `Horizon-26.4.1`） |
| 版本升级 / 重装 | ✅ | 已安装版本可升级到其他游戏版本、安装或更换加载器、移除加载器或重装当前版本；可选保留升级前的版本，并将模组自动升级到兼容版本；遇到无法兼容的模组或存档时先提示冲突，由你决定「不升级」或「删除并继续升级」。版本列表每行保持单行简洁显示（已安装版本不再堆叠加载器徽标），点击「安装」统一走命名后下载新实例 |
| 版本选择排序 | ✅ | 版本管理页支持按最近使用、修改日期、版本先后（按发布日期）、名称先后与占用大小排序 |
| 列表分页 | ✅ | Java 版本列表、模组搜索结果与基岩版版本列表改为页码分页（上一页 / 页码 / 下一页，超过 9 页折叠省略号）：Java 版本列表与基岩版版本列表每页 40 条，模组搜索每页 20 条，翻页后列表自动滚回顶部 |
| 版本组件管理 | ✅ | 每个版本可单独查看并管理 Minecraft 本体、Forge / NeoForge / Fabric / Quilt / OptiFine / LiteLoader / Cleanroom 与 Fabric API：安装、更换版本或移除 |
| 下载源与镜像 | ✅ | 官方 / BMCLAPI / 智能多源三档；版本清单、依赖库、资源文件、Java、模组接口均可自动回退到备用镜像；Modrinth / CurseForge 文件走 MCIM 镜像，Forge / NeoForge 安装器与依赖库走 BMCLAPI 镜像（官方源下也会在失败时自动回退） |
| 微软正版登录 | ✅ | 默认**内嵌登录窗口**（授权码流程），支持**邮箱验证码 / 免密码**与账号密码；设备码登录作备用 |
| Authlib 外置登录 | ✅ | Yggdrasil 账号密码登录，自动下载并注入 authlib-injector |
| 离线账号 | ✅ | 标准 OfflinePlayer UUID，可用于单机与离线服务器 |
| 皮肤 / 披风 | ✅ | 微软正版账号右键头像更换皮肤与披风 |
| Modrinth 资源下载 | ✅ | 五个分类菜单：**模组、整合包、资源包 / 材质包、光影、数据包**（见下文规则） |
| 多模组下载队列 | ✅ | 连续点击多个「安装」会按队列依次下载，安装界面显示「下载队列：第 x/y 个」与等待中的模组名；下载中随时可继续加入队列（自动跳过重复项），取消时清空整条队列；点「后台运行」后，整条队列全部下载完之前不再弹出下载界面，只在左下角进度胶囊显示进度，全部结束后统一提示成功 / 失败汇总 |
| Horizon | ✅ | 「下载 → Horizon」独立标签：下载/校验官方 Horizon 启动器运行时，列出官方 Nightly 构建并一键安装，自动创建 Horizon 实例并在「版本选择」里以 `Horizon-游戏版本号`（如 `Horizon-26.4.1`）与 Java 版本一起显示、选中启动，换任何版本文件夹都能看到；模组 / 光影在「模组 → Horizon」里下载与自动启用 |
| Horizon 模组安装 | ✅ | 在「模组 → Horizon」安装原生模组（native 模组）前会先弹出红字警告，说明非沙箱代码与风险，确认后才下载、安装并在本机编译；启动 Horizon 实例前自动检查实例模组文件夹里已有但还没安装（未启用）的模组，弹窗列出清单并询问是否安装，确认后直接安装并启用（原生模组同时编译） |
| 基岩版并入版本列表（实验性） | ✅ | 实验性开关默认开启：本机已安装的基岩版以 `Bedrock`（正式版）与 `BedrockPre`（预览版）出现在版本列表（切换任何版本文件夹都会显示），可与 Java 版本一样选中后点「启动游戏」启动对应版本；不适用导出 / 开服 / 删除等按钮会自动隐藏；世界管理的版本栏同样会列出基岩版与 Horizon 版本 |
| 基岩版多版本与 LeviLamina（实验性） | ✅ | 在「设置 → 更多」开启后，「下载 → 基岩版」页新增多版本实例区：首次使用下载开源叶子启动器命令行引擎 `LeviLauncher.exe`（约 39 MB，GitHub Release 走镜像加速并校验 SHA-256），可把多个基岩版版本（GDK / UWP，正式 / Beta / 预览）下载为独立隔离实例（版本隔离，互不影响，同一版本可多份、多个版本共存）、安装 / 更新 LeviLamina 加载器、搜索并安装 / 导入 / 启用 / 禁用 / 删除模组、启动与删除实例；未登录微软账号时也可直接点击安装（不再前端拦截，GDK 版本由引擎提示需登录正版账号，UWP 版本无需登录），版本列表标注「需登录正版 / 无需登录」；关闭时基岩版页与之前完全一致 |
| CurseForge | ✅ | 配置 API Key 或兼容镜像地址后可搜索与安装模组（当前仅模组分类） |
| 基岩版（仅 Windows） | ✅ | 商店版检测与启动、官方安装程序下载、历史版本任意版本下载（MCAPPX 版本库 + Xbox CDN 镜像节点）、`.mcpack` / `.mcaddon` / `.mcworld` 内容导入；非 Windows 平台自动隐藏入口 |
| 世界管理 | ✅ | 按版本浏览存档、打开 / 删除目录；点击版本标签即启用该版本并切换到它的存档，多行弹幕式版本标签（行数可在设置中调整） |
| 种子地图 | ✅ | 2D 区块地图与 3D 地形预览：鼠标左右拖动平移、滚轮缩放视野，可拖到未加载区域并按需加载当前视野内的区块与结构标记；区块范围最小 5×5、缩小与拖动无上限，出生点在视野外时钉在画面边缘并提示 |
| 多人联机 | ✅ | 服务器列表管理与一键加入、陶瓦联机（Terracotta）内置下载与一键启动；实时显示房间人数/人数上限，玩家列表中房主始终置顶 |
| 拖入自动安装 | ✅ | 把整合包（.zip / .mrpack / .rar / .7z）或模组（.jar）拖到左侧侧边栏即可自动下载安装；兼容 PCL 整合包（详见下文），模组自动匹配并安装到兼容的游戏版本 |
| 导出整合包 | ✅ | 把任意已安装版本一键导出为 Modrinth 标准 `.mrpack` 或云杉通用 `.zip`（含 mods / config / 可选资源包光影与存档），可分享给朋友或在本启动器 / PCL2 / HMCL / Prism / Modrinth App 中导入 |
| 一键开服（服务端） | ✅ | 原版 / Fabric / Quilt / Forge / NeoForge 版本可在版本设置里直接开服：自动下载服务端并安装加载器、同意 EULA、写入端口 / 正版验证 / MOTD 等配置，内置控制台查看日志、发送指令与安全停服 |
| 下载报错分析 | ✅ | 下载或安装失败时，自动把超时、域名解析失败、连接被重置、404 / 429 / 503、安装器堆栈等原始错误翻译成「原因 + 建议」（例如 NeoForge 镜像连不上会直接说明网络问题），不再只甩一串错误码；安装器完整日志另存到 `logs/` 目录 |
| Beta模式（实验性） | ✅ | 「设置 → 更多」开启：仅允许启动正式版 1.8 以下的版本、仅允许使用 Java 8 及以下（更高的 Java 在 Java 列表中隐藏，选中高版本 Java 启动时会被拒绝并提示关闭 Beta模式）；1.8 以下版本启动时自动补齐旧版资源，并把账号的 64×64 皮肤转换成旧版 64×32 写入默认皮肤（关闭 Beta模式后再次启动该版本会自动还原原始皮肤）；尝试启动 1.8 及以上版本、Horizon 或基岩版时拒绝并提示关闭 Beta模式 |
| 新式菜单（实验性） | ✅ | 「设置 → 更多」开启「新式菜单」：主菜单改为可旋转的 3D 玩家模型（拖动旋转，显示玩家名字与当前皮肤），左侧为日历（标出每天游玩时长，可切换月份）与「更换皮肤」「打开衣柜」入口；衣柜收藏多件皮肤（3D 缩略图，导入 64×64 / 64×32 与高清 PNG 皮肤，自动识别纤细皮肤与旧版皮肤，可切换 / 删除）；当前实例装有 YesSteveModel（检测模组 jar 与 `config/yes_steve_model` 模型文件夹）时，主页玩家与衣柜自动变成 YSM 模型，可把 `.ysm` / `.zip` / 模型文件夹导入实例的 YSM 目录，加密 `.ysm` 会读取开头元数据展示名称与作者并标记锁图标；切换到没有 YSM 的实例自动恢复皮肤模型；主页右下角可切换「自动旋转」，设置 → 实验性新增「3D皮肤层样式」与独立的「YSM样式」开关（无需实例内有 YesSteveModel）；正版 / 皮肤站账号皮肤自动加入衣柜并显示在主页，衣柜皮肤改为双击替换，离线账号双击提示不可使用 |
| 主题系统 | ✅ | `.lanchtheme` 主题包导入与切换，规范见 [docs/主题制作说明.md](docs/主题制作说明.md) |

### 拖入整合包 / 模组与 PCL 兼容

- **怎么用**：把文件直接拖到左侧侧边栏（侧边栏会出现「松开即可安装」提示），松手后自动完成解析、下载与安装，完成后自动启用对应实例。支持一次拖入多个文件。
- **整合包（.zip / .mrpack / .rar / .7z）**：自动安装所需 Minecraft 原版与加载器（Fabric / Forge / NeoForge / Quilt 等），下载清单中的模组并写入覆盖配置（mods / config / options.txt 等），创建独立命名的实例目录。支持 CurseForge `manifest.json`、Modrinth `modrinth.index.json`、MultiMC `mmc-pack.json`、HMCL `modpack.json`、MCBBS `mcbbs.packmeta` / `addons`，外层多套一层同名文件夹也能识别；普通包含 `.minecraft` 或 `mods/` 的压缩包同样支持。
- **`.rar` / `.7z` 压缩包**：内置 7-Zip 解压内核（7z-wasm，Wasm 运行，**无需**系统安装 WinRAR / 7-Zip），支持 RAR4 / RAR5 与 7z；解压到临时目录后走与 `.zip` 完全相同的识别与安装流程，结束后自动清理临时文件。带密码 / 加密的压缩包暂不支持，会提示先解压去掉密码后再导入；损坏或不支持的压缩算法也会给出明确原因。
- **PCL 整合包兼容**：
  - PCL 原版「导出整合包」的 `.minecraft` 目录压缩包、按版本文件夹（`versions/<版本>/…`）打包的压缩包，以及仅含 `mods/`、`config/` 等目录的打包；
  - PCL 带启动器的压缩包（外层含 `modpack.zip` / `modpack.mrpack` 与 PCL 程序文件）会自动解开内层整合包继续安装，不使用外层自带启动器；
  - PCL CE 默认导出的 Modrinth 格式（含打包资源模式）与 CurseForge 格式直接支持。
  - PCL 导出的 `.rar` / `.7z` 压缩包可直接拖入，无需手动解压；也可以继续直接拖入解压后的整合包文件夹。
- **模组（.jar）**：读取模组内置元数据（`fabric.mod.json` / `quilt.mod.json` / `META-INF/mods.toml` / `META-INF/neoforge.mods.toml` / `mcmod.info`）识别加载器与兼容 MC 版本区间。本地已有兼容版本时优先安装到该版本（优先当前启用版本）；本地没有兼容版本时自动下载兼容的 Minecraft 与对应加载器后安装；Fabric 模组缺少 Fabric API 时按设置自动补装。非 `.zip` / `.mrpack` / `.rar` / `.7z` / `.jar` 文件或未识别的压缩结构会给出明确错误提示，不会写入游戏根目录。
- 菜单导入（版本列表「导入整合包」）与侧边栏拖入共用同一套解析与安装逻辑。

### 导出整合包

- **入口**：版本列表每行的「导出整合包」图标、版本设置里的「导出整合包」，或版本组件页底部。
- **格式**：
  - **Modrinth 整合包（.mrpack，推荐）**：标准 `modrinth.index.json` + `overrides/`，写入 Minecraft 版本与 Fabric / Quilt / Forge / NeoForge 加载器版本；本启动器导入时会自动安装对应版本与加载器，PCL2 / HMCL / Prism / Modrinth App 等也都能识别。
  - **通用压缩包（.zip）**：根目录带 `spruce-pack.json` 与 `mods/ config/ ...`，本启动器导入时可自动还原加载器与游戏版本；其他启动器至少可当普通 mods 压缩包导入。
- **打包内容**：始终包含 `mods`、`config`、`defaultconfigs`、`scripts`、`kubejs` 与 `options.txt` 等配置；资源包与光影包默认勾选，存档默认不勾选（可按需勾选）。`logs`、`crash-reports`、`natives`、`libraries` 等运行时文件不会打进包里。
- **保存位置**：点击导出后弹出保存对话框，默认文件名为 `<整合包名>-<版本号>.mrpack`（可改成 `.zip` 或任意位置）。

### 一键开服（服务端）

- **入口**：版本列表每行的「一键开服」图标、版本设置里的「一键开服」，或版本组件页底部。
- **支持的服务端**：原版、Fabric、Quilt、Forge、NeoForge（OptiFine / LiteLoader / Cleanroom 为客户端专用加载器，可在弹窗里改选「原版」开服）。
- **一键流程**：选择服务端目录（默认 `<游戏目录>/servers/<版本名>`）、端口、内存、MOTD 与是否开启正版验证 → 勾选同意 Minecraft EULA → 点击「一键开服」。启动器会自动检查 / 按需下载 Java、下载官方服务端或运行对应加载器安装器、写入 `eula.txt` 与 `server.properties`，并在目录里生成可独立运行的 `start-server.bat` / `start-server.sh`。
- **内置控制台**：实时显示服务端日志，加载完成后状态变为「运行中」，可输入 `list`、`op 玩家名`、`stop` 等指令；点击「停止服务端」会先发送 `stop` 等待存档保存退出，超过约 12 秒未退出才强制结束进程树。关闭弹窗不会停止服务端，可从版本列表再次打开查看状态与最近日志；退出启动器时会自动结束由启动器托管的服务端，避免留下后台 Java 进程。
- **目录与配置**：服务端配置保存在目录里的 `spruce-server.json`，世界、模组与配置升级 / 重装时保留；更换服务端类型或勾选「重新安装服务端文件」只会重装服务端本体与依赖库。局域网或公网联机需自行完成端口转发 / 内网穿透。

### 启动器自动更新（GitHub Releases）

- 默认更新源：`FunnyBoxCute/SpruceLauncher` 的 GitHub Releases（无需任何第三方依赖或服务器）。
- **发版流程（浏览器即可）**：
  1. 用 `tools/release-assets.py`（或打包产物）准备 3 个文件：Windows `云杉启动器-<版本>-安装程序.exe`、macOS `spruce-launcher-<版本>-macos-<arch>.tar.gz`、`SHA256SUMS.txt`。
  2. 在 GitHub 仓库网页进入 **Releases → Draft a new release**：Tag 填与 `package.json` `version` 一致的标签（如 `1.2.6.1` 或 `v1.2.6.1`），上传上述文件后 **Publish release**（勾选 Pre-release 也能识别）。
- **客户端行为**：启动后约 9 秒自动检查一次（可在「设置 → 关于」关闭「自动检查更新」），拉取 `releases?per_page=10` 跳过草稿取最新一条，与当前版本比较（支持 `1.2.6.1` / `v1.2.6.1` / 旧 BETA 标签）。发现新版本弹出更新窗口，可查看更新说明并「下载并安装」。
- **检查更新网络层**：优先使用 Electron 的 Chromium 网络栈（`net.fetch`，跟随系统代理并自动处理 IPv4/IPv6 回退），失败自动重试并退回 Node fetch；静默检查因网络失败时 30 秒后自动再试一次，网络错误会翻译成中文提示。
  - 下载支持断点文件缓存复用（同大小与 SHA-256 匹配则跳过重下），若 Release 带 `SHA256SUMS.txt` 或 `.sha256` 会自动校验 SHA-256。
  - Windows 安装版（含 `installed.flag`）：由独立的更新助手（纯 cmd 批处理，不依赖 PowerShell / VBScript，也不使用 `tasklist` / 命令管道）完成：启动器以隐藏、独立进程方式（`detached`，无控制台窗口）拉起助手后退出，助手稍等后静默运行安装包（UAC 由安装包自身弹出，残余旧进程由 `/FORCECLOSEAPPLICATIONS` 关闭），安装完成会校验安装目录里的 `package.json` 中 `"version"` 字段是否精确等于目标版本（不会把依赖项 `"7z-wasm": "^1.2.0"` 误当成版本号；失败重试一次）再通过 `explorer` 重新打开启动器，游戏与配置数据（`%APPDATA%\.spruce`）不受影响；若更新助手没能启动，界面会直接说明原因而不是悄悄退出，上次更新未完成时下次启动也会提示。Windows 便携版打开安装界面由用户确认目录。
  - macOS：自动解压 `.tar.gz` 并在后台脚本等待进程退出后替换 `.app`、去除隔离属性并重新打开；GitHub API 限流或网络不佳时可在 `config.json` 的 `updateProxy` 配置加速前缀。

### Modrinth 下载规则

- **默认目标版本**：游戏版本筛选默认跟随启动器当前选中的版本，文件默认装进该选中版本的隔离实例目录（关闭版本隔离则为游戏根目录）；手动改过筛选后不再自动覆盖。
- **默认排序**：默认排序选项为「默认排序」，没有关键词时请求不携带 `index` 参数，完全以 Modrinth 服务端默认排序返回；手动选「相关度 / 下载量 / 关注数 / 最新」后按所选排序，切换下拉框立即刷新。
- **加载器筛选**：模组与整合包按所选加载器过滤；资源包、光影、数据包不使用 Fabric/Forge 加载器过滤。
- **安装位置与方式**：

| 分类 | Modrinth 类型 | 安装位置 / 方式 |
| --- | --- | --- |
| 模组 | `mod` | `<实例>/mods/`，自动下载必选依赖（可在详情弹窗关闭） |
| 整合包 | `modpack` | 下载 `.mrpack` 后自动导入：创建独立版本实例、安装对应加载器、下载模组并解压覆盖文件，完成后自动选中该实例 |
| 资源包 / 材质包 | `resourcepack` | `<实例>/resourcepacks/` |
| 光影 | `shader` | `<实例>/shaderpacks/`（游戏内启用需已安装 Iris 或 OptiFine） |
| 数据包 | `datapack` | 安装前弹窗选择目标存档，装入 `<存档>/datapacks/`（进世界执行 `/reload` 生效）；优先选择 `.zip` 文件；无本地存档时可保存到实例 `datapacks/` 目录 |

### 下载报错分析

- 下载版本、加载器或整合包失败时，会把底层错误翻译成看得懂的中文说明：首行是结论（如「NeoForge 下载安装器失败：文件不存在（HTTP 404）」「NeoForge 安装器运行失败：下载依赖时域名解析失败」），随后是可能的原因与最多 3 条建议。
- 可识别的网络类问题：域名解析失败、连接超时、连接被拒绝、连接被中断、网络不可达、HTTPS 证书校验失败、代理连接失败；HTTP 状态类：404 / 403 / 429 / 5xx；文件类：校验失败、磁盘写入失败；安装器日志类：NeoForge / Forge / OptiFine / Cleanroom 安装器里的下载异常、Java 版本过低、安装器内存不足、安装器文件损坏、文件被占用等。
- 分析规则全部在本地离线执行（`src/main/lib/erroranalyze.js`），不会上传任何日志；安装器的原始日志仍完整保存到数据目录的 `logs/install-<加载器>-<时间>.log`，方便进一步排查。

### 下载源与镜像回退

- **三档下载源**（设置 → 下载）：`官方源` 以 Mojang / 官方地址为主，Forge / NeoForge Maven 与 Modrinth / CurseForge 文件在失败时仍自动回退镜像；`BMCLAPI 镜像` 优先走 BMCLAPI / MCIM 并回退官方；`智能多源` 官方优先，失败自动切换 BMCLAPI / MCIM。
- **依赖库与资源**：`libraries.minecraft.net` 的公共构件在官方失败时回退阿里云 / 腾讯云 Maven 镜像；版本清单、资源索引、客户端 jar 等按 BMCLAPI 规则映射。
- **加载器与 OptiFine**：Fabric / Quilt meta 支持 BMCLAPI 回退；Forge / NeoForge 安装器与依赖库支持 BMCLAPI 镜像（安装器本体在官方 Maven 与 BMCLAPI 间按下载源回退，运行前先从安装器 jar 读取依赖库清单并用当前下载源预下载到 libraries，NeoForge 在非官方源下额外传 `--mirror` 让安装器自身也走镜像）；OptiFine 列表与安装包来自 BMCLAPI，安装时下载官方安装器并以无头方式调用 `optifine.Installer.doInstall` 为原版客户端打补丁。
- **LiteLoader / Cleanroom**：LiteLoader 版本列表来自 BMCLAPI 接口（失败时回退官方 `versions.json`），核心 jar 与 Maven 依赖按 BMCLAPI → 官方 `dl.liteloader.com` / `repo.mumfrey.com` 顺序回退下载；Cleanroom 版本列表来自官方 GitHub Releases（失败时回退官方下载页），仅支持 Minecraft 1.12.2，需要 Java 25（本机没有时会自动下载 Temurin 25，也可在设置中手动指定）。
- **大文件下载超时**：安装器与客户端等大文件采用「无数据流动才超时」的宽松判定，慢速网络下只要持续有数据就会继续下载，不会因总时长被中断。
- **Java 运行时**：BMCLAPI / 智能多源优先使用清华 TUNA Adoptium 镜像，失败回退 Adoptium 官方，再回退另一侧。
- **模组接口与文件**：Modrinth（接口与 `cdn.modrinth.com` 文件）、CurseForge（无需 API Key 时的接口与 `edge.forgecdn.net` / `mediafilez.forgecdn.net` 文件）官方失败会自动回退 MCIM 镜像，BMCLAPI 下载源下 Modrinth 接口优先走 MCIM；自填的 CurseForge API Key 只发送给原本配置的地址。
- **基岩版历史版本**：版本数据来自 `mcappx.com`，安装包从 Xbox CDN 节点下载，可选三个中国大陆节点或全球节点，文件带 MD5 校验并保存到 `downloads/bedrock/`。
- **Horizon**：官方启动器运行时（`horizon-launcher` zip，约 30MB）与 `SHA256SUMS`、以及光影 / 资源包（GitHub Releases 资源）支持 GitHub 加速镜像：默认依次尝试内置镜像前缀（hk.gh-proxy.com / cdn.gh-proxy.com / edgeone.gh-proxy.com / gh-proxy.com / ghfast.top），设置项 `updateProxy` 非空时优先自定义前缀，全部失败再回退 GitHub 直连；每个候选都会校验 SHA-256，不匹配自动换下一个。光影 / 资源包下载后通过官方 CLI 的 `packs add` 本地安装并启用。Rust 构建本体与小体积模组（`.hmod`）由官方 CLI 从其官方 CDN `dl.playhorizon.dev` 下载。
- **基岩版多版本引擎**：`LeviLauncher.exe` 来自官方 GitHub Releases（固定版本并校验 SHA-256），下载复用 Horizon 同一套 GitHub 加速镜像（内置镜像前缀，设置项 `updateProxy` 非空时优先自定义前缀），全部失败再回退 GitHub 直连；基岩版安装包与模组由引擎下载，遵循引擎自身的镜像设置。

### Java 运行时（按需下载）

- 首次进入启动器**不会下载 Java**。
- 启动游戏时若本机没有符合该游戏版本要求的 Java 环境，启动器会自动从 Adoptium 下载对应版本的 Temurin JRE，下载完成后自动继续启动；已装 Java 会优先复用。
- 也可在「设置 → Java 运行时」提前下载其他版本或手动指定 `java.exe`。
- 检测本机 Java 时使用最小堆内存（`-Xms16m -Xmx64m`）低并发探测，并补测漏掉的路径、在探测失败时沿用上次结果，内存紧张或正开着游戏时也不会漏检、不会从列表里消失。

### 版本升级、重装与组件管理

- **入口**：版本管理页每行的升级按钮、版本设置里的「升级」「重装」，或组件页底部的操作。弹窗提供「安装或更换加载器」「重装当前版本」两个选项。
- **同版本多实例**：在下载页对任意版本（已安装或未安装）点击「安装」，先输入版本名称（默认自动避开已有名称），确认后把客户端与依赖直接下载到该名称的独立版本目录；同一游戏版本可同时存在多份互不影响的实例，各自的存档 / 模组 / 配置按版本隔离存放；删除或升级其中一个不会影响其他实例，显示别名可在版本设置中修改。
- **升级游戏版本**：在「版本设置 → 组件与升级 → Minecraft → 更改版本」中选择目标版本（正式版 / 快照均可）→ 选择是否「保留升级前的版本」、是否「同时升级模组到兼容版本」→ 开始。原版的配置、资源包、光影、选项与可兼容存档会迁移到新版本；模组通过 Modrinth 文件哈希识别，当前已兼容的直接保留，不兼容的自动升级到支持目标版本的最新版本。
- **安装或更换加载器**：为当前版本装上或更换 Forge / NeoForge / Fabric / Quilt / OptiFine / LiteLoader / Cleanroom，同样可保留旧版本与升级模组；「移除加载器」会回到对应的原版版本。
- **冲突提示**：如果存档来自比目标更新的游戏版本，或模组无法识别、没有兼容目标版本的版本，会列出冲突清单并只提供「不升级」与「删除并继续升级」两种选择；删除只会作用于迁移后的新版本，保留旧版本时原文件不受影响（共享目录模式除外，会按提示直接删除冲突项）。
- **重装当前版本**：重新校验并补全当前版本的游戏本体、依赖库与原生库，不会覆盖存档、配置和模组。
- **版本组件管理**：`版本设置 → 组件管理` 中可以看到 Minecraft 本体与各加载器的安装状态，逐项安装、更换版本或移除；Fabric / Quilt 版本还可在此一键安装或移除 Fabric API。Cleanroom 仅对 1.12.2 可用，LiteLoader 仅对 1.5.2–1.12.2 的已支持版本显示可安装。

## 安装与便携使用

> 当前版本 `1.2.6.1` 为正式版，提供安装程序、便携包与源码包，并内置基于 GitHub Releases 的自动更新。

### 安装程序（推荐分享给别人）

文件：`云杉启动器-1.2.6.1-安装程序.exe`

- 默认强制以管理员身份运行（`requireAdministrator` 清单 + `PrivilegesRequired=admin`），弹出 UAC 提权。
- 默认安装到 `C:\Program Files\Spruce Launcher`，可在向导中自定义目录；安装向导右侧显示松树林与太阳图，内置自动卸载。
- 安装目录含 `installed.flag`，用户数据（配置、账号、存档、资源包等）写入 `%APPDATA%\.spruce`，卸载不会误删个人游戏数据。
- 桌面与开始菜单快捷方式使用松树与太阳图标（非 Electron 默认图标）。

### 便携包（干净版 zip）

解压 `云杉启动器-1.2.6.1-干净版.zip` 后得到文件夹 `Spruce Launcher 1.2.6.1\`：

- `Spruce Launcher 1.2.6.1.exe`：轻量启动入口，直接调用同目录 `runtime\SpruceLauncher.exe`，**不做首次自解压**（移动整个文件夹即可带走）。
- `runtime\`：Electron 运行库与应用代码，其中 `SpruceLauncher.exe` 已替换为松树与太阳图标。
- 便携模式下数据默认存放在程序目录旁的 `.spruce\`（配置、账号等），不会污染 `%APPDATA%`。
- 未签名程序首次运行可能触发 Windows SmartScreen，选择「更多信息 → 仍要运行」。
- 源码包：`云杉启动器-1.2.6.1-干净源码.zip`，解压后为 `spruce-launcher-1.2.6.1\`。

## 平台支持

| 平台 | 状态 | 说明 |
| --- | --- | --- |
| Windows | 正式支持 | 安装程序 / 便携包 / 源码运行；全部功能可用（含基岩版、陶瓦联机） |
| macOS | 已适配（Beta） | 原生红黄绿窗口按钮与隐藏式标题栏、Dock 图标随深浅色切换、⌘C / ⌘V / ⌘Q 等系统菜单快捷键、Java 自动检测（系统 JDK / Homebrew / SDKMAN）与 tar.gz 运行时下载、陶瓦联机使用官方 macOS 资产；基岩版相关入口自动隐藏。可源码运行或用 `npm run package:mac` 打包 `.app` |
| Linux | 基础兼容（未充分测试） | 路径与进程管理已做跨平台处理，打包脚本可产出目录与 tar.gz；尚未完整实测，暂不作为正式支持平台 |

数据目录：Windows 为 `%APPDATA%\.spruce`，macOS 为 `~/Library/Application Support/.spruce`，Linux 为 `~/.config/.spruce`。

### macOS 打包与签名

```bash
npm install                  # 安装依赖（含 adm-zip、7z-wasm 与 Electron 版本信息）
npm run package:mac          # 默认当前架构（Apple Silicon 为 arm64），可加 -- --arch x64 生成 Intel 版
```

- 输出：`dist/macos-<arch>/云杉启动器.app` 与 `dist/spruce-launcher-1.2.6.1-macos-<arch>.tar.gz`（归档保留可执行权限，解压后可直接运行）。
- 首次打包会从 npmmirror 镜像下载官方 Electron macOS 发行包（约 100 MB，缓存在 `tools/build/.cache/`），也可用 `-- --electron-zip <本地 zip>` 指定离线包。
- 脚本会自动重命名主程序与 `SpruceLauncher Helper*.app`、生成 `Info.plist` 与 `icon.icns`、写入 Bundle ID `top.fuhua0209.spruce-launcher`；在 macOS 主机上还会自动做 ad-hoc 签名。
- 分发给其他 Mac 用户前需要 Apple Developer ID 签名与公证（否则 Gatekeeper 会拦截）；临时本机运行可执行 `xattr -dr com.apple.quarantine "云杉启动器.app"`。完整命令见 `tools/README.md`。

> Linux 分支：`npm run package:linux` 会生成 `dist/spruce-launcher-<版本>-linux-<arch>/` 与 tar.gz（实验性，未完整实测）；Windows 仍沿用 `tools/installer/spruce-installer.iss` 的 Inno Setup 安装包流程，`npm run package:win` 可重新生成便携运行时目录。

## 从源码运行

需要 Node.js 20+（开发使用 Node 22）。npm 运行依赖为 `adm-zip` 与 `7z-wasm`（整合包 `.rar` / `.7z` 解压）。Windows、macOS 与 Linux 均可直接 `npm start` 源码运行（macOS 上 `npm install` 会自动获取 macOS 版 Electron 内核）。

若 Electron 二进制下载缓慢，可设置镜像后安装：

```bash
# Windows PowerShell
$env:ELECTRON_MIRROR="https://npmmirror.com/mirrors/electron/"
npm install
```

测试脚本说明见 [tools/README.md](tools/README.md)。

## 账号登录说明

### 微软内嵌窗口登录（默认）

1. 在账号页点「使用微软账号登录」，启动器内弹出独立会话的微软官方登录页（`login.live.com/oauth20_authorize.srf`），密码与验证码均在微软页面输入，启动器看不到也不保存。
2. 支持邮箱验证码（免密码）、账号密码、两步验证等微软页面原生方式；登录后跳转到 `login.live.com/oauth20_desktop.srf?code=…`，主进程拦截授权码。
3. 用授权码换取 MSA token → Xbox Live → XSTS → Minecraft Services → 玩家档案；令牌用 Windows DPAPI（Electron `safeStorage`）加密保存并自动刷新。

公共客户端 ID 为 `00000000402b5328`（Minecraft 官方启动器长期使用的公共 ID）。如被微软调整，可在 `src/main/lib/msauth.js`（授权码流）与 `src/main/lib/auth.js`（设备码流）顶部替换为自己的应用 ID。

### 设备码登录（备用）

账号页「改用设备码登录」会在启动器生成 8 位代码并打开 `https://www.microsoft.com/link`。注意：微软的 `oauth20_connect.srf` 设备码流程**不支持**邮箱验证码 / 免密码登录，会返回 `invalid_grant`（`interaction_required`）；遇到该错误启动器会弹出指引，可一键改用内嵌登录窗口。

### Authlib 外置登录

服务器填 Yggdrasil 根地址（如 `https://littleskin.cn/api/yggdrasil`）。登录成功后在数据目录缓存 [authlib-injector](https://authlib-injector.yushi.moe/)（AGPL-3.0，运行时下载、不随安装包分发），启动参数加入 `-javaagent` 与预取 metadata；密码只用于当次登录请求，不写入磁盘。

## 项目结构

```
src/
├─ main/
│  ├─ main.js              # Electron 主进程与 IPC（含 macOS 窗口 / 菜单 / Dock 适配）
│  ├─ preload.js           # contextBridge 接口
│  └─ lib/
│     ├─ paths.js          # 数据目录 / 安装版与便携版路径判断
│     ├─ store.js          # 设置、账号（DPAPI 加密）与默认配置
│     ├─ http.js           # 下载、校验、重试、镜像与并发控制
│     ├─ java.js           # Java 检测、缓存与 Adoptium / TUNA JRE 下载
│     ├─ mojang.js         # 版本清单与 inheritsFrom / rules 合并
│     ├─ install.js        # 原版与 Forge / NeoForge / Fabric / Quilt / OptiFine / LiteLoader / Cleanroom 安装
│     ├─ upgrade.js        # 版本升级 / 重装计划、冲突检测、数据迁移、组件信息与 Fabric API 管理
│     ├─ launch.js         # 启动参数拼装、按需 Java 触发与进程管理（含 Horizon 的官方 horizon-launcher 启动）
│     ├─ auth.js           # 微软设备码登录、令牌链路、Authlib、离线
│     ├─ msauth.js         # 内嵌微软授权码登录窗口（支持免密码）
│     ├─ modrinth.js       # Modrinth 五类项目搜索与安装
│     ├─ curseforge.js     # CurseForge v1 模组搜索与安装
│     ├─ versionhub.js     # 版本文件夹管理与 .mrpack / .zip 整合包导入
│     ├─ bedrock.js        # 基岩版检测、启动、官方安装包、历史版本下载与内容导入
│     ├─ bedrocklevi.js    # 实验性基岩版多版本引擎（下载并调用 LeviLauncher CLI：多版本隔离实例 / LeviLamina / 模组）
│     ├─ horizon.js        # Horizon 运行时下载校验、版本安装、启动参数、模组目录与安装
│     ├─ terracotta.js     # 陶瓦联机下载、一键启动与房间控制
│     ├─ gameprefs.js      # 首次启动默认游戏选项
│     ├─ theme.js          # .lanchtheme 主题导入与应用
│     ├─ news.js           # Mojang 新闻源
│     └─ cancel.js         # 可取消任务上下文
│     ├─ platform.js      # 平台差异（系统名 / Java 路径 / JRE 归档 / 陶瓦资产）
│     ├─ archive.js       # 纯 JS tar.gz 解压与 Java 可执行文件定位
│     ├─ archive7z.js     # .rar / .7z 整合包解压入口（临时目录、进度、取消与错误文案）
│     ├─ archive7z-worker.js # 7z-wasm 解压工作线程（不阻塞主进程）
│     ├─ erroranalyze.js  # 下载 / 安装失败报错日志分析（网络错误、HTTP 状态与安装器堆栈翻译）
│     └─ dropimport.js    # 拖入 / 导入整合包与模组（.zip / .mrpack / .rar / .7z / .jar）解析
└─ renderer/
   ├─ index.html
   ├─ css/app.css          # 设计令牌、组件样式与多行滚动动画
   └─ js/                  # app.js（路由/状态/升级流程）、pages.js（模板）、components.js、icons.js、util.js

tools/
├─ installer/              # Inno Setup 5.6.1 安装脚本、中文 .islu、管理员清单补丁脚本
├─ launcher-sfx/           # 轻量启动入口（调用同目录 runtime）的 Go 源码
├─ build/package.js        # 三平台打包脚本（macOS .app / Linux tar.gz / Windows 便携目录）
├─ test-offline.js         # 离线纯逻辑单元测试（无需 Electron / 网络）
├─ test-*.js               # 核心下载 / 安装 / 启动链路测试脚本
└─ ui-contrast-scan.mjs    # 界面对比度自动扫描
```

## 界面设计

- 主色 `#729E77`、侧栏 `#B2CAB5`、背景 `#CED0B8`、卡片 `#E5E6DA`、强调 `#959A66`，字体使用 Windows 自带微软雅黑（不内置大字体文件）。
- 窗口自适应屏幕工作区（默认最大 `1120×720`），无外框白边；Windows / Linux 标题栏右侧为自绘最小化与关闭按钮，macOS 使用系统原生红黄绿按钮。
- 界面遵循简洁文案风格：只保留标题与必要控件，不堆砌小字说明段落；提示统一走右下角 Toast 与安装进度面板。
- 完整设计稿对照见 [docs/PPT-MAPPING.md](docs/PPT-MAPPING.md)。

## 已知限制

1. **CurseForge**：官方 API 不允许客户端硬编码 Key，需在界面填写自己的 Key 或可用的兼容镜像；扩展分类暂未开放。
2. **Forge / NeoForge / Cleanroom 与整合包**：首次安装依赖官方安装器或整合包内文件下载，需要可用的 Java 与稳定网络；Cleanroom 安装器托管在 GitHub Releases，下载速度取决于网络环境，安装时需要 Java 25。
3. **远古版本**：极早期版本部分原生库在 Mojang 仓库已失效（404），建议使用 1.12.2 及以上版本。
4. **微软公共客户端 ID**：为社区共用公共 ID，若被微软回收需自行替换。
5. **LiteLoader**：官方核心自 2017 年后未再更新，仅覆盖其已发布的 Minecraft 版本（部分版本只有 SNAPSHOT 快照构建）；现代版本（1.13+）请使用 Fabric / NeoForge。
6. **模组升级识别**：升级模组依赖 Modrinth 文件哈希识别；无法识别（非 Modrinth 来源）或没有兼容目标版本的模组会作为冲突处理，由你决定是否删除或放弃升级。
7. **macOS**：当前打包产物未做 Developer ID 签名与公证，首次打开需右键「打开」或执行 `xattr -dr com.apple.quarantine`（否则会被 Gatekeeper 拦截）；基岩版相关功能仅 Windows 可用，其他平台已隐藏入口。
8. **Linux**：仅完成基础跨平台适配与打包脚本支持，尚未完整实测。
9. **导出整合包**：导出的是当前已下载 / 已放入的本地文件（全部写进 overrides / 压缩包内），不会自动识别 Modrinth 项目并改写为在线下载清单；因此整合包体积等于实际内容大小，存档较大时请耐心等待。
10. **一键开服**：Forge / NeoForge 安装器运行时会从其官方 Maven 下载依赖库，网络不稳定时可能较慢或超时；OptiFine / LiteLoader / Cleanroom 版本需要先在弹窗中改为原版服务端。NeoForge 安装器在这台测试机上因网络访问超时而未跑通完整启动，但启动文件识别逻辑已做单元测试覆盖。

## 技术栈

| 部分 | 语言 / 技术 | 位置 |
| --- | --- | --- |
| 启动器主程序 | JavaScript（Electron 44.9.0 / Node.js，依赖 `adm-zip`、`7z-wasm`） | `src/main/`、`src/renderer/` |
| 界面结构与样式 | HTML + CSS + SVG | `src/renderer/index.html`、`src/renderer/css/app.css` |
| 可选单文件自解压壳 | Go 1.23+（标准库 `archive/zip`、`embed`） | `tools/launcher-sfx/` |
| 安装向导与打包辅助 | Inno Setup 5.6.1 Unicode（Pascal Script）+ Python | `tools/installer/` |
| 三平台打包 | Node.js（`tools/build/package.js`，macOS `.app` / Linux tar.gz / Windows 便携目录） | `tools/build/` |

## 作者与官方渠道

- 原作者 GitHub：[FunnyBoxCute](https://github.com/FunnyBoxCute)
- 唯一官网：https://fuhua0209.top

## 免责声明

本项目为第三方 Minecraft 启动器，与 Mojang Studios / Microsoft 无隶属关系。请购买并使用正版 Minecraft。启动器不绕过正版验证；离线账号仅用于单机或允许离线登录的服务器。

## 许可

- 本项目代码：**GNU GPL-3.0-only**（强著佐权 / copyleft：分发修改版必须同样以 GPL-3.0 开源并提供对应源码，全文见 [LICENSE](LICENSE)）。
- 第三方组件、构建工具、品牌素材归属及各自许可证全文：见 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)（安装目录同时附带 `THIRD-PARTY-NOTICES.txt`）。
- 安装向导右侧松树林与太阳图、应用图标与界面视觉均为作者原创 / 按设计稿重绘，版权归 FunnyBoxCute 所有。
- Minecraft 及 Mojang Studios / Microsoft 相关名称与素材版权归其权利人；Fabric / Forge / NeoForge / Quilt / OptiFine / LiteLoader / Cleanroom 的名称与标识归各自项目或作者所有，仅用于标识兼容支持（OptiFine / LiteLoader / Cleanroom 图标为统一风格自绘标识）。
- 第三方许可合规自查与运行时下载组件清单见 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) 第六节。


## 默认背景

- 默认背景：纯色（云杉 `#ced0b8`）；可在「设置 → 外观」更换纯色、静态图片、GIF/WebP 等动图或 MP4/WebM 视频作为背景（视频自动循环静音播放，最小化或切到后台时暂停）。内置动态壁纸「极光流体」在登录微软正版账号后解锁并出现在「内置背景」中；「深浅色模式」分段控件（带滑动胶囊动画）提供 浅色 / 深色 / 跟随系统 / 自由 四档，其中「自由」按背景明暗自动切换黑/白字，默认「浅色」。世界管理版本栏默认使用「经典」静态标签样式（可切换为多行弹幕滚动，两种模式均支持 1–10 行数选择）；「设置 → 标题栏」支持自定义左上角图标和名称（同步窗口/任务栏图标，可一键恢复默认）。

