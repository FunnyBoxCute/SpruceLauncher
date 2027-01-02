# 第三方许可与素材声明 · Third-Party Notices

适用版本：云杉启动器（Spruce Launcher）1.2.6.1

本启动器自身源代码以 **GNU GPL-3.0-only** 授权，完整许可证见仓库根目录 [LICENSE](LICENSE)。
以下列出随程序分发或由程序调用的第三方组件、工具与品牌素材及其许可归属。安装程序会在安装目录附带本声明的纯文本版 `THIRD-PARTY-NOTICES.txt`。

---

## 一、随程序分发的第三方组件

### 1. Electron 44.9.0
- 许可：MIT License
- 版权：Copyright (c) Electron contributors；Copyright (c) 2013-2020 GitHub Inc.
- 项目：https://www.electronjs.org/
- 分发形式：Electron 运行时随 `runtime\` 分发；其 MIT 许可证见 `runtime/LICENSE`，Chromium / V8 / FFmpeg / Skia 等下层组件的许可汇总见 `runtime/LICENSES.chromium.html`（随包附带）。

### 2. adm-zip 0.5.18
- 许可：MIT License
- 版权：Copyright (c) 2012 Another-D-Mention Software and other contributors
- 项目：https://github.com/adm-zip/adm-zip
- 分发形式：位于 `resources/app/node_modules/adm-zip/`，其许可证见同目录 `LICENSE`（随包附带）。

### 3. 7z-wasm 1.2.2（内嵌 7-Zip 24.09 的 WebAssembly 编译）
- 许可：**GNU LGPL-2.1-or-later + unRAR restriction**（`7zz.umd.js`、`7zz.wasm`）；其余文件为 GNU LGPL-2.1-or-later
- 版权：7-Zip Copyright (C) 1999-2015 Igor Pavlov；RAR 解压引擎（unRAR 源码）版权归 Alexander Roshal 所有；7z-wasm 封装 Copyright (c) Alexandru Ciuca
- 项目：https://github.com/use-strict/7z-wasm
- 分发形式：位于 `resources/app/node_modules/7z-wasm/`，仅随包复制运行所需的 `package.json`、`7zz.umd.js`、`7zz.wasm`、`License.txt`、`unRarLicense.txt`（许可原文随包附带）；用于解压用户拖入的 `.rar` / `.7z` 整合包。7-Zip / unRAR 对应源码可从官方项目获取（https://www.7-zip.org/ 、https://www.rarlab.com/ ）；本项目未修改 7z-wasm 与 7-Zip 代码。遵守 unRAR restriction：不将 unRAR 代码用于开发 RAR 压缩器。

### 4. Go 标准库
- 许可：BSD 3-Clause License
- 版权：Copyright (c) 2009 The Go Authors. All rights reserved.
- 项目：https://go.dev/LICENSE
- 分发形式：仅用于编译 `tools/launcher-sfx` 自解压启动壳（`Spruce Launcher 1.2.6.1.exe`），静态链接进二进制；不单独附带源文件。

---

## 二、安装程序与构建工具

### 5. Inno Setup 5.6.1 (Unicode)
- 许可：Inno Setup License（Jordan Russell，自定义免费许可，非 GPL / 非 OSI 认证开源协议；允许用于商业与再分发）
- 版权：Copyright (C) 1997-2018 Jordan Russell. All rights reserved. Portions Copyright (C) 2000-2018 Martijn Laan. All rights reserved.
- 项目：https://www.jrsoftware.org/isinfo.php
- 分发形式：安装程序由 Inno Setup Compiler 生成，setup 存根二进制内含其版权信息；完整许可文本附于本文件第五节。

### 6. rcedit（仅构建期使用）
- 许可：MIT License
- 用途：构建安装包时替换 `SpruceLauncher.exe` 的图标资源，不随成品分发。

---

## 三、运行时下载、不随安装包分发的组件

| 组件 | 许可 | 说明 |
|---|---|---|
| authlib-injector | AGPL-3.0 | 用户使用外置登录时由程序从官方渠道下载，不随安装包打包；https://authlib-injector.yushi.moe/ |
| Fabric / Quilt profile 与依赖 | 各自官方许可（Fabric 为 Apache-2.0，Quilt 以项目声明为准） | 从官方 meta 获取并下载，不随本程序打包 |
| Forge / NeoForge 官方安装器 | 各自官方许可（Forge 安装器含 LGPL-2.1 等组件，NeoForge 以项目声明为准） | 安装对应加载器时从官方服务器下载并执行，其随附组件的许可文件由安装器自身携带 |
| OptiFine 官方安装包 | 闭源免费软件（OptiFine 自有许可，不允许再分发） | 仅在用户选择安装 OptiFine 时由程序从 BMCLAPI 镜像下载到用户数据目录，并以本项目自研的无头入口（`tools/SpruceOptiFineInstaller.java` 编译为 `optifine-headless.jar`）调用其官方安装器为原版客户端打补丁；不随安装包分发 |
| LiteLoader 官方核心与依赖 | 闭源（未声明开源许可，版权归原作者 Mumfrey 所有） | 仅在用户选择安装 LiteLoader 时由程序从官方 / BMCLAPI 镜像下载官方核心 jar 与 Maven 依赖到用户游戏目录；不随本程序打包或再分发 |
| Horizon（Rust版MC）官方启动器与客户端 | LGPL-3.0（horizon-rust/horizon） | 仅在用户安装 Rust版MC 时由程序从官方 GitHub Releases 下载官方启动器运行时并原样调用其命令行（install / play / mods / packs / instance）下载并启动 Rust 客户端；模组 / 光影从 Horizon 官方模组目录索引（horizon-rust.github.io/horizon-mods）下载；均不随本程序打包，本项目未修改其代码 |
| LeviLauncher 引擎（LiteLDev/LeviLauncher） | GPL-3.0 | 仅在用户开启「基岩版多版本与 LeviLamina」并首次使用时由程序从官方 GitHub Releases 下载官方 `LeviLauncher.exe`（固定版本并校验 SHA-256）到用户数据目录，以无窗口命令行（install / instance / launch / mod / import / loader / account 等）原样调用，用于下载安装基岩版多版本隔离实例、LeviLamina 加载器与模组、导入本地文件与启动实例；不随本程序打包，本项目未修改其代码，其源码可从官方仓库获取 |
| Cleanroom 官方安装器 | CleanroomMC License Version 1.0（visible-source / source-available；非 OSI 开源许可，禁止未经书面许可公开再分发） | 仅在用户选择安装 Cleanroom 时由程序从官方 GitHub Releases 下载官方安装器到用户数据目录，并以无头子命令（`client -d <游戏目录> --version <版本> --no-gui -y`）运行它完成安装；不随本程序打包或分发任何 Cleanroom 文件，不反编译、不修改其代码 |
| Java 运行时 | 各自官方许可 | 使用系统已安装 Java，或由程序从 Mojang / Adoptium 官方渠道下载对应 JRE |

---

## 四、商标与素材归属

以下名称与标志属于各自权利人，本项目仅用于标识兼容性与功能说明，不主张版权或商标权，且未对标志做修改：

- **Minecraft** 及 Mojang Studios / Microsoft 相关名称与素材，版权与商标归 Mojang Studios / Microsoft 所有。本项目为第三方启动器，与官方无隶属或合作关系。
- **Fabric / Forge / NeoForge / Quilt / OptiFine / LiteLoader / Cleanroom** 的名称与相关标识（`src/renderer/assets/loaders/` 中的加载器图标仅用于标识兼容性，其中 OptiFine / LiteLoader / Cleanroom 图标为本项目按统一风格自绘的占位标识，不代表官方标志），版权与商标归各自项目或作者所有；本项目不主张任何权利，亦未对官方标志作修改。
- **Horizon（Rust版MC）** 的名称与图标（`src/renderer/assets/loaders/horizon.svg`，取自 Horizon 官方仓库 `horizon-rust/horizon` 的 `docs/media/brand/icon.svg`，项目以 LGPL-3.0 授权）仅用于标识兼容的加载器与下载来源，未作修改，版权归 Horizon 项目作者所有。
- **LeviLauncher（叶子启动器）** 与 **LeviLamina** 的名称仅用于说明所调用的开源引擎与兼容的基岩版加载器 / 模组来源，本项目未打包、未使用其图标或标志，相关名称归 LiteLDev 及各自作者所有。

### 本项目原创素材（版权归作者 FunnyBoxCute）
- 安装向导右侧松树林与太阳大图（`tools/installer/wizard-right.bmp`，由作者使用 Python 按 Win2K 风格原创生成的 `Win2K-松树林与太阳.png` 裁切缩放而来）。
- 应用与安装程序图标（`src/renderer/assets/icon.png`、`build/icon.*`、`tools/installer/setup-icon.ico`），按设计稿同色系重绘。
- 界面视觉设计依据作者的设计稿 `启动器.pptx` 实现（对应关系见 `docs/PPT-MAPPING.md`）。

---

## 五、第三方许可证全文

### MIT License（适用于 Electron 与 adm-zip，各自版权行见第一节）

> Permission is hereby granted, free of charge, to any person obtaining
> a copy of this software and associated documentation files (the
> "Software"), to deal in the Software without restriction, including
> without limitation the rights to use, copy, modify, merge, publish,
> distribute, sublicense, and/or sell copies of the Software, and to
> permit persons to whom the Software is furnished to do so, subject to
> the following conditions:
>
> The above copyright notice and this permission notice shall be
> included in all copies or substantial portions of the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
> EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
> MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
> NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE
> LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION
> OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION
> WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

### BSD 3-Clause License（适用于 Go 标准库）

> Copyright (c) 2009 The Go Authors. All rights reserved.
>
> Redistribution and use in source and binary forms, with or without
> modification, are permitted provided that the following conditions are
> met:
>
>    * Redistributions of source code must retain the above copyright
> notice, this list of conditions and the following disclaimer.
>    * Redistributions in binary form must reproduce the above
> copyright notice, this list of conditions and the following disclaimer
> in the documentation and/or other materials provided with the
> distribution.
>    * Neither the name of Google Inc. nor the names of its
> contributors may be used to endorse or promote products derived from
> this software without specific prior written permission.
>
> THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
> "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
> LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR
> A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT
> OWNER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL,
> SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT
> LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE,
> DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY
> THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
> (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
> OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.

### 7-Zip License（GNU LGPL + unRAR restriction，适用于 7z-wasm）

>   7-Zip
>   ~~~~~
>   License for use and distribution
>   ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
>
>   7-Zip Copyright (C) 1999-2015 Igor Pavlov.
>
>   Licenses for files are:
>
>     1) 7zz.*.js, 7zz.wasm: GNU LGPL + unRAR restriction
>     2) All other files:  GNU LGPL
>
>   The GNU LGPL + unRAR restriction means that you must follow both
>   GNU LGPL rules and unRAR restriction rules.
>
>   Note:
>     You can use 7-Zip on any computer, including a computer in a commercial
>     organization. You don't need to register or pay for 7-Zip.
>
>   GNU LGPL information
>   --------------------
>
>     This library is free software; you can redistribute it and/or
>     modify it under the terms of the GNU Lesser General Public
>     License as published by the Free Software Foundation; either
>     version 2.1 of the License, or (at your option) any later version.
>
>     This library is distributed in the hope that it will be useful,
>     but WITHOUT ANY WARRANTY; without even the implied warranty of
>     MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the GNU
>     Lesser General Public License for more details.
>
>     You can receive a copy of the GNU Lesser General Public License from
>     http://www.gnu.org/
>
>   unRAR restriction
>   -----------------
>
>     The decompression engine for RAR archives was developed using source
>     code of unRAR program.
>     All copyrights to original unRAR code are owned by Alexander Roshal.
>
>     The license for original unRAR code has the following restriction:
>
>       The unRAR sources cannot be used to re-create the RAR compression algorithm,
>       which is proprietary. Distribution of modified unRAR sources in separate form
>       or as a part of other software is permitted, provided that it is clearly
>       stated in the documentation and source comments that the code may
>       not be used to develop a RAR (WinRAR) compatible archiver.
>
>   --
>   Igor Pavlov

（unRAR 许可证全文见随包附带的 `resources/app/node_modules/7z-wasm/unRarLicense.txt`；GNU LGPL-2.1 全文见 https://www.gnu.org/licenses/old-licenses/lgpl-2.1.html 。）

### Inno Setup License（原文）

> Inno Setup License
> ==================
>
> Except where otherwise noted, all of the documentation and software included
> in the Inno Setup package is copyrighted by Jordan Russell.
>
> Copyright (C) 1997-2018 Jordan Russell. All rights reserved.
> Portions Copyright (C) 2000-2018 Martijn Laan. All rights reserved.
>
> This software is provided "as-is," without any express or implied warranty.
> In no event shall the author be held liable for any damages arising from the
> use of this software.
>
> Permission is granted to anyone to use this software for any purpose,
> including commercial applications, and to alter and redistribute it,
> provided that the following conditions are met:
>
> 1. All redistributions of source code files must retain all copyright
>    notices that are currently in place, and this list of conditions without
>    modification.
>
> 2. All redistributions in binary form must retain all occurrences of the
>    above copyright notice and web site addresses that are currently in
>    place (for example, in the About boxes).
>
> 3. The origin of this software must not be misrepresented; you must not
>    claim that you wrote the original software. If you use this software to
>    distribute a product, an acknowledgment in the product documentation
>    would be appreciated but is not required.
>
> 4. Modified versions in source or binary form must be plainly marked as
>    such, and must not be misrepresented as being the original software.
>
>
> Jordan Russell
> jr-2010 AT jrsoftware.org
> http://www.jrsoftware.org/

---

## 六、许可合规自查结论（1.2.6.1）

| 检查项 | 结论 |
|---|---|
| 启动器自身源代码 | GNU GPL-3.0-only；每个发布包同时附带完整源码包（`spruce-launcher-1.2.6.1/`）与 `LICENSE`，符合 GPL 系列许可要求 |
| 随包分发的第三方二进制 / 代码 | Electron（MIT）、adm-zip（MIT）、7z-wasm（LGPL-2.1-or-later + unRAR restriction，许可原文随包附带，对应源码可从官方项目获取，未修改其代码）、Go 标准库构建的轻量启动入口（BSD-3-Clause）、Inno Setup 生成的安装程序存根（其许可允许再分发） |
| 构建工具 | Inno Setup 5.6.1（免费许可）、rcedit（MIT）等仅在构建期使用，不随成品分发 |
| 运行时下载的第三方组件 | authlib-injector（AGPL-3.0）、Fabric / Quilt / Forge / NeoForge / OptiFine / LiteLoader / Cleanroom 的安装器、核心文件与依赖，以及 Horizon（Rust版MC，LGPL-3.0）官方启动器、客户端构建与模组 / 光影文件，均仅在用户主动安装或使用时下载到本机，不随安装包分发 |
| 闭源 / 受限加载器处理 | OptiFine、LiteLoader 为闭源作品，Cleanroom 采用 CleanroomMC License Version 1.0（visible-source，非开源）；本项目仅下载并使用其官方或授权的镜像文件与官方安装器，不打包、不再分发其文件，不修改其代码；界面与声明中均已注明来源与归属 |
| Horizon（Rust版MC）接入方式 | 下载官方 GitHub Releases 中的官方启动器运行时（校验 SHA-256）到数据目录，仅通过其公开命令行子命令下载客户端构建、创建实例、启动游戏与安装模组 / 光影；不在本程序中内嵌、打包或分发其任何文件，不修改其代码。
| LeviLauncher 引擎接入方式 | 下载官方 GitHub Releases 中的官方 `LeviLauncher.exe`（固定版本，校验 SHA-256）到数据目录，以无窗口命令行调用其公开子命令（install / instance / launch / mod / import / loader / account 等）完成基岩版多版本隔离实例安装、LeviLamina 加载器与模组管理、导入与启动；不在本程序中内嵌、打包或分发其任何文件，不修改其代码（其源码以 GPL-3.0 公开发布） |
| 新增加载器（LiteLoader / Cleanroom）接入方式 | LiteLoader：版本列表取自 BMCLAPI 接口（回退官方 `versions.json`），核心与依赖从官方 / BMCLAPI 镜像下载，再由本程序按公开格式写入版本 JSON 与启动参数；Cleanroom：版本列表取自官方 GitHub Releases API（回退官方下载页），本项目仅下载官方安装器并以无头子命令（`client -d <游戏目录> --version <版本> --no-gui -y`）调用其完成安装，不在本程序中内嵌、打包或分发其任何文件，不反编译、不修改其代码 |
| 品牌与素材 | 界面视觉、应用图标与安装向导配图均为作者原创或按设计稿重绘；Minecraft 及各加载器名称仅用于兼容性说明，与官方无隶属或合作关系 |
| 结论 | 1.2.6.1 未发现违反开源许可证或版权许可的功能实现；若未来需要将闭源加载器文件（OptiFine / LiteLoader 等）直接打包进发布物，须另行取得权利人许可 |

如对以上声明或本程序使用的第三方组件有异议，请通过官网 https://fuhua0209.top 或原作者 GitHub 联系。
