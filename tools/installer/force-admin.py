#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把 Inno Setup 生成的安装程序清单从 asInvoker 强制改为 requireAdministrator。

Inno Setup 5.6.1 的外层存根固定写入 level="asInvoker"（随后由 SetupLdr 自行
以 runas 提权）。为了让 Windows 在双击 exe 的瞬间就强制弹出 UAC 提权，
在等长字节内替换该属性值，不改变 PE 任何节偏移或长度。

用法：python force-admin.py "<Inno Setup 生成的安装程序.exe 路径>"
"""
import sys

OLD = b'level="asInvoker"            uiAccess="false"'
NEW = b'level="requireAdministrator" uiAccess="false"'
assert len(OLD) == len(NEW), 'replacement must keep exact byte length'

if len(sys.argv) < 2:
    raise SystemExit('用法：python force-admin.py "<安装程序.exe 路径>"')
path = sys.argv[1]
data = open(path, 'rb').read()
if OLD in data:
    assert data.count(OLD) == 1
    data = data.replace(OLD, NEW, 1)
    open(path, 'wb').write(data)
    print('patched -> requireAdministrator:', path)
elif NEW in data:
    print('already requireAdministrator:', path)
else:
    raise SystemExit('manifest pattern not found; refusing to modify')
