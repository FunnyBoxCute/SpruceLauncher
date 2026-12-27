#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
整理 GitHub Releases 自动更新所需的发布文件（适合在 GitHub 网页浏览器上传）。

用法示例：
  python tools/release-assets.py --version BETA1.8 ^
      --win "./dist/云杉启动器-1.0.3-安装程序.exe" ^
      --mac "./dist/spruce-launcher-1.0.3-macos-arm64.tar.gz"

可选：同时把 package.json 与 tools/installer/spruce-installer.iss 的版本号改为该版本（--set-version）
  python tools/release-assets.py --version BETA1.8 --set-version --win ... --mac ...

输出目录 release-<version>/ 内包含：
  - Windows 安装包 .exe（若有提供）
  - macOS 发布包 .tar.gz（若有提供）
  - SHA256SUMS.txt（自动更新下载后会按此文件校验 SHA-256）
然后在 GitHub 仓库网页 → Releases → Draft a new release：
  - Tag 填与版本一致的标签（例如 1.0.3 或 v1.0.3，带不带 v 都能识别）
  - 把 release-<version>/ 里的 3 个文件全部拖进上传区
  - 点 Publish release（勾选 Pre-release 也支持识别）
"""
import argparse
import hashlib
import json
import os
import shutil
import sys


def sha256_file(p):
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def set_version(root, version):
    pkg_p = os.path.join(root, "package.json")
    with open(pkg_p, "r", encoding="utf-8") as f:
        pkg = json.load(f)
    pkg["version"] = version
    with open(pkg_p, "w", encoding="utf-8") as f:
        json.dump(pkg, f, ensure_ascii=False, indent=2)
        f.write("\n")

    iss_p = os.path.join(root, "tools", "installer", "spruce-installer.iss")
    if os.path.isfile(iss_p):
        with open(iss_p, "r", encoding="utf-8-sig") as f:
            txt = f.read()
        import re
        txt = re.sub(r'#define MyAppVersion "[^"]*"', f'#define MyAppVersion "{version}"', txt)
        txt = re.sub(r'(?m)^AppVersion=.*$', f'AppVersion={version}', txt)
        with open(iss_p, "w", encoding="utf-8-sig", newline="\n") as f:
            f.write(txt)


def main():
    ap = argparse.ArgumentParser(description="整理 GitHub Releases 上传文件与 SHA256SUMS.txt")
    ap.add_argument("--version", required=True, help="版本号，例如 BETA1.8")
    ap.add_argument("--win", help="Windows 安装程序 .exe 路径")
    ap.add_argument("--mac", help="macOS 发布包 .tar.gz 路径")
    ap.add_argument("--set-version", action="store_true", help="同时更新 package.json 与 .iss 版本号")
    ap.add_argument("--out", help="输出目录（默认 release-<version>）")
    args = ap.parse_args()

    root = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
    if args.set_version:
        set_version(root, args.version)
        print(f"[set-version] package.json / .iss -> {args.version}")

    out_dir = os.path.abspath(args.out or os.path.join(os.getcwd(), f"release-{args.version}"))
    os.makedirs(out_dir, exist_ok=True)

    files = []
    for p, label in [(args.win, "Windows"), (args.mac, "macOS")]:
        if not p:
            continue
        src = os.path.abspath(p)
        if not os.path.isfile(src):
            print(f"[错误] 找不到 {label} 文件：{src}", file=sys.stderr)
            sys.exit(1)
        dst = os.path.join(out_dir, os.path.basename(src))
        shutil.copy2(src, dst)
        files.append(dst)
        print(f"[copy] {os.path.basename(src)}")

    if not files:
        print("[提示] 未指定 --win 或 --mac 文件，仅生成空清单；请把构建好的安装包放进输出目录后重跑。", file=sys.stderr)

    lines = []
    for p in sorted(files, key=lambda x: os.path.basename(x).lower()):
        lines.append(f"{sha256_file(p)}  {os.path.basename(p)}")
    sums = os.path.join(out_dir, "SHA256SUMS.txt")
    with open(sums, "w", encoding="utf-8", newline="\n") as f:
        f.write("\n".join(lines) + ("\n" if lines else ""))
    print(f"[ok] SHA256SUMS.txt 已生成，上传目录：{out_dir}")


if __name__ == "__main__":
    main()
