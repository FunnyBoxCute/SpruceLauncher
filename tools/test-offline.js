#!/usr/bin/env node
'use strict';

/**
 * 离线纯逻辑单元测试 —— 不需要 Electron、不需要显示器、不需要联网。
 *
 * 运行方式：
 *   node tools/test-offline.js
 *   npm run test:offline
 *
 * 覆盖范围（均为 src/main/lib 下的纯函数 / 文件逻辑）：
 *   - 加载器识别与版本号解析、预测（mojang.detectLoader / parseLoaderVersion、upgrade.predictTargetId）
 *   - 版本号比较（install.cmpVersion）、Maven 坐标与库文件解析
 *   - LiteLoader 版本列表映射与去重（install.mapLiteLoaderEntries）
 *   - 存档 NBT 解析与 level.dat 读取（upgrade.parseNbt / readWorldInfo）
 *   - 存档降级不兼容提示（upgrade.saveIncompatible）
 *   - 游戏规则匹配（mojang.allowed / ruleMatches）
 *   - Modrinth 版本对象映射（modrinth.mapVersion）
 *   - 主题配置清洗与校验（theme.normalizeTheme）
 *   - 配置存储默认值与旧背景迁移（store.getConfig / setConfig）
 *   - 新式菜单：衣柜皮肤与 YesSteveModel 模型识别/导入、游玩记录、3D 玩家模型网格（wardrobe / playlog / model3d）
 *
 * 所有读写都发生在系统临时目录下的独立文件夹中，结束后自动删除，不会触碰日常 `.spruce` 数据。
 */

const assert = require('assert/strict');
const fs = require('fs');
const Module = require('module');
const os = require('os');
const path = require('path');
const zlib = require('zlib');

const ROOT = path.join(__dirname, '..');
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'spruce-offline-'));
process.env.SPRUCE_PORTABLE_DIR = tmpRoot;

// ---------------- 伪造 electron 模块（只覆盖加载期与纯函数用到的接口） ----------------
const fakeElectron = {
  app: {
    getPath: (name) => {
      if (name === 'exe') return path.join(tmpRoot, 'electron.exe');
      if (name === 'temp') return os.tmpdir();
      return path.join(tmpRoot, String(name || 'unknown'));
    },
    getVersion: () => '0.0.0-offline',
    getAppPath: () => ROOT,
    isPackaged: false,
    on() {},
    once() {},
    whenReady: () => Promise.resolve(),
  },
  safeStorage: {
    isEncryptionAvailable: () => false,
    encryptString: (s) => Buffer.from(String(s)),
    decryptString: (b) => Buffer.from(b).toString(),
  },
  dialog: {},
  shell: {},
  ipcMain: { handle() {}, on() {} },
  BrowserWindow: class {},
  protocol: { registerSchemesAsPrivileged() {}, handle() {} },
  net: {},
};

const originalLoad = Module._load;
const RealAdmZip = originalLoad.call(Module, 'adm-zip', module, false);
let allowAdmZip = false;
Module._load = function patchedLoad(request, parent, isMain) {
  if (request === 'electron') return fakeElectron;
  if (request === 'adm-zip') {
    if (allowAdmZip) return RealAdmZip;
    return class NoZipInOfflineTest {
      constructor() {
        throw new Error('离线测试不涉及 ZIP 读写');
      }
    };
  }
  return originalLoad.call(this, request, parent, isMain);
};

const M = require(path.join(ROOT, 'src/main/lib/mojang'));
const I = require(path.join(ROOT, 'src/main/lib/install'));
const U = require(path.join(ROOT, 'src/main/lib/upgrade'));
const Modrinth = require(path.join(ROOT, 'src/main/lib/modrinth'));
const Theme = require(path.join(ROOT, 'src/main/lib/theme'));
const Store = require(path.join(ROOT, 'src/main/lib/store'));
const P = require(path.join(ROOT, 'src/main/lib/paths'));
const upgradeInternal = U._internal;
const Platform = require(path.join(ROOT, 'src/main/lib/platform'));
const Archive = require(path.join(ROOT, 'src/main/lib/archive'));
const EA = require(path.join(ROOT, 'src/main/lib/erroranalyze'));
const PackExport = require(path.join(ROOT, 'src/main/lib/packexport'));
const Srv = require(path.join(ROOT, 'src/main/lib/server'));
const HZ = require(path.join(ROOT, 'src/main/lib/horizon'));

// ---------------- 迷你测试框架 ----------------
const results = [];
// 支持同步与异步（返回 Promise）测试：异步用例按登记顺序串行执行，全部结束后再汇总
let pendingChain = Promise.resolve();
function test(name, fn) {
  try {
    const ret = fn();
    if (ret && typeof ret.then === 'function') {
      const idx = results.length;
      results.push({ name, ok: true });
      pendingChain = pendingChain.then(() => ret).then(() => {
        console.log(`  \u2713 ${name}`);
      }, (err) => {
        results[idx].ok = false;
        results[idx].err = err;
        console.log(`  \u2717 ${name}`);
        console.log(`      ${String((err && err.message) || err).split('\n').join('\n      ')}`);
      });
      return;
    }
    results.push({ name, ok: true });
    console.log(`  \u2713 ${name}`);
  } catch (err) {
    results.push({ name, ok: false, err });
    console.log(`  \u2717 ${name}`);
    console.log(`      ${String((err && err.message) || err).split('\n').join('\n      ')}`);
  }
}
function group(title, fn) {
  console.log(`\n[${title}]`);
  fn();
}

// ---------------- NBT 夹具（构造最小 level.dat） ----------------
function nbtTag(type, name, payload) {
  const n = Buffer.from(name, 'utf8');
  const head = Buffer.alloc(3);
  head.writeUInt8(type, 0);
  head.writeUInt16BE(n.length, 1);
  return Buffer.concat([head, n, payload]);
}
function nbtString(s) {
  const b = Buffer.from(s, 'utf8');
  const l = Buffer.alloc(2);
  l.writeUInt16BE(b.length, 0);
  return Buffer.concat([l, b]);
}
function nbtInt(v) {
  const b = Buffer.alloc(4);
  b.writeInt32BE(v, 0);
  return b;
}
function buildLevelDat(versionName, versionId) {
  const version = Buffer.concat([
    nbtTag(8, 'Name', nbtString(versionName)),
    nbtTag(3, 'Id', nbtInt(versionId)),
    Buffer.from([0]),
  ]);
  const data = Buffer.concat([nbtTag(10, 'Version', version), Buffer.from([0])]);
  return Buffer.concat([Buffer.from([10, 0, 0]), nbtTag(10, 'Data', data), Buffer.from([0])]);
}

// =====================================================================
group('加载器识别 M.detectLoader', () => {
  test('原版 JSON → vanilla', () => {
    assert.equal(M.detectLoader({ mainClass: 'net.minecraft.client.main.Main' }, '1.21.4'), 'vanilla');
  });
  test('按 id 识别 Fabric', () => {
    assert.equal(M.detectLoader({}, 'fabric-loader-0.16.9-1.21.4'), 'fabric');
  });
  test('按主类识别 Quilt', () => {
    assert.equal(M.detectLoader({ mainClass: 'org.quiltmc.loader.impl.launch.knot.KnotClient' }, '1.21.1'), 'quilt');
  });
  test('NeoForge 优先于 Forge', () => {
    assert.equal(M.detectLoader({ mainClass: 'cpw.mods.bootstraplauncher.BootstrapLauncher' }, '1.21.1-neoforge-21.1.72'), 'neoforge');
  });
  test('按库坐标识别 Forge', () => {
    const json = {
      mainClass: 'cpw.mods.bootstraplauncher.BootstrapLauncher',
      libraries: [{ name: 'net.minecraftforge:forge:1.20.1-47.3.0:universal' }],
    };
    assert.equal(M.detectLoader(json, '1.20.1'), 'forge');
  });
  test('按库坐标识别 NeoForge', () => {
    const json = { libraries: [{ name: 'net.neoforged:neoforge:21.1.72:universal' }] };
    assert.equal(M.detectLoader(json, '1.21.1'), 'neoforge');
  });
  test('按库坐标识别 Cleanroom', () => {
    const json = { libraries: [{ name: 'com.cleanroommc:cleanroom:0.4.0' }] };
    assert.equal(M.detectLoader(json, '1.12.2'), 'cleanroom');
  });
  test('按 id 识别 Cleanroom', () => {
    assert.equal(M.detectLoader({}, '1.12.2-cleanroom-0.4.0-alpha'), 'cleanroom');
  });
  test('按库坐标识别 LiteLoader', () => {
    const json = { libraries: [{ name: 'com.mumfrey:liteloader:1.12.2-SNAPSHOT' }] };
    assert.equal(M.detectLoader(json, '1.12.2'), 'liteloader');
  });
  test('按 id 识别 LiteLoader', () => {
    assert.equal(M.detectLoader({}, '1.12.2-LiteLoader-1.12.2-SNAPSHOT'), 'liteloader');
  });
  test('按 id 识别 OptiFine', () => {
    assert.equal(M.detectLoader({}, '1.20.1-OptiFine_HD_U_I6'), 'optifine');
  });
  test('Fabric / Quilt 库坐标', () => {
    assert.equal(M.detectLoader({ libraries: [{ name: 'net.fabricmc:fabric-loader:0.16.9' }] }, '1.21.4'), 'fabric');
    assert.equal(M.detectLoader({ libraries: [{ name: 'org.quiltmc:quilt-loader:0.27.1' }] }, '1.21.1'), 'quilt');
  });
});

group('版本号解析 M.parseLoaderVersion', () => {
  const cases = [
    ['fabric-loader-0.16.9-1.21.4', 'fabric', '0.16.9'],
    ['fabric-loader-0.16.0-beta.1-1.21.4', 'fabric', '0.16.0-beta.1'],
    ['quilt-loader-0.27.1-1.21.1', 'quilt', '0.27.1'],
    ['1.20.1-forge-47.3.0', 'forge', '47.3.0'],
    ['neoforge-21.1.72', 'neoforge', '21.1.72'],
    ['1.21.1-neoforge-21.1.72', 'neoforge', '21.1.72'],
    ['1.12.2-cleanroom-0.4.0-alpha', 'cleanroom', '0.4.0-alpha'],
    ['1.12.2-LiteLoader-1.12.2-SNAPSHOT', 'liteloader', '1.12.2-SNAPSHOT'],
    ['1.20.1-OptiFine_HD_U_I6', 'optifine', 'HD U I6'],
    ['1.21.4', 'vanilla', ''],
    // 启动器安装加载器后使用的整齐命名
    ['1.21.4-Fabric 0.16.9', 'fabric', '0.16.9'],
    ['1.21.11-Fabric 0.20.1', 'fabric', '0.20.1'],
    ['1.21.1-Quilt 0.27.1', 'quilt', '0.27.1'],
    ['1.20.1-Forge_47.3.0', 'forge', '47.3.0'],
    ['26.1.2-NeoForge_26.1.2.130', 'neoforge', '26.1.2.130'],
    ['1.12.2-LiteLoader_1.12.2-SNAPSHOT', 'liteloader', '1.12.2-SNAPSHOT'],
    ['1.12.2-Cleanroom_0.4.0-alpha', 'cleanroom', '0.4.0-alpha'],
  ];
  for (const [id, loader, expected] of cases) {
    test(`${id}（${loader}）→ "${expected}"`, () => {
      assert.equal(M.parseLoaderVersion(id, loader), expected);
    });
  }
});

group('版本号比较 I.cmpVersion（新版本排前）', () => {
  test('1.21.4 比 1.21.3 新', () => {
    assert.ok(I.cmpVersion('1.21.4', '1.21.3') < 0);
    assert.ok(I.cmpVersion('1.21.3', '1.21.4') > 0);
  });
  test('按数值而非字符串比较（1.21.10 > 1.21.9）', () => {
    assert.ok(I.cmpVersion('1.21.10', '1.21.9') < 0);
  });
  test('相同版本返回 0', () => {
    assert.equal(I.cmpVersion('1.21.4', '1.21.4'), 0);
  });
  test('加载器版本比较（0.16.10 排在 0.16.9 前）', () => {
    assert.ok(I.cmpVersion('0.16.10', '0.16.9') < 0);
  });
});

group('Maven 坐标与库文件解析', () => {
  test('mavenPath 基础坐标', () => {
    assert.deepEqual(I.mavenPath('net.fabricmc:fabric-loader:0.16.9'), {
      path: 'net/fabricmc/fabric-loader/0.16.9/fabric-loader-0.16.9.jar',
      file: 'fabric-loader-0.16.9.jar',
      group: 'net.fabricmc',
      artifact: 'fabric-loader',
      version: '0.16.9',
    });
  });
  test('mavenPath 带 classifier', () => {
    const mp = I.mavenPath('org.lwjgl:lwjgl:3.3.3:natives-windows');
    assert.equal(mp.path, 'org/lwjgl/lwjgl/3.3.3/lwjgl-3.3.3-natives-windows.jar');
  });
  test('mavenPath 带扩展名 @zip', () => {
    const mp = I.mavenPath('net.minecraft:client:1.21.4@zip');
    assert.equal(mp.file, 'client-1.21.4.zip');
  });
  test('mavenPath 非法输入返回 null', () => {
    assert.equal(I.mavenPath(''), null);
    assert.equal(I.mavenPath('a:b'), null);
  });
  test('libraryArtifact 优先使用 downloads.artifact', () => {
    const lib = {
      name: 'g:a:1',
      downloads: { artifact: { path: 'g/a/1/a-1.jar', url: 'https://example.invalid/a-1.jar', sha1: 'abc', size: 10 } },
    };
    assert.deepEqual(I.libraryArtifact(lib), { path: 'g/a/1/a-1.jar', url: 'https://example.invalid/a-1.jar', sha1: 'abc', size: 10 });
    assert.equal(I.libraryPathForClasspath(lib), 'g/a/1/a-1.jar');
  });
  test('libraryArtifact 无 downloads 时按坐标推导 + 默认库源', () => {
    const art = I.libraryArtifact({ name: 'net.fabricmc:fabric-loader:0.16.9' });
    assert.equal(art.path, 'net/fabricmc/fabric-loader/0.16.9/fabric-loader-0.16.9.jar');
    assert.equal(art.url, 'https://libraries.minecraft.net/net/fabricmc/fabric-loader/0.16.9/fabric-loader-0.16.9.jar');
    assert.equal(art.sha1, undefined);
  });
  test('libraryArtifact 只有 classifiers 时返回 null', () => {
    const lib = { name: 'g:a:1', downloads: { classifiers: { 'natives-windows': { path: 'x.jar', url: 'https://example.invalid/x.jar' } } } };
    assert.equal(I.libraryArtifact(lib), null);
    assert.equal(I.libraryPathForClasspath(lib), null);
  });
  test('nativeArtifact 按当前系统与架构选择 classifier', () => {
    const osKey = M.osName();
    const arch = process.arch === 'ia32' ? '32' : '64';
    const cls = `natives-test-${arch}`;
    const lib = {
      name: 'g:a:1',
      natives: { [osKey]: 'natives-test-${arch}' },
      downloads: { classifiers: { [cls]: { path: `g/a/1/a-1-${cls}.jar`, url: 'https://example.invalid/n.jar', sha1: 's', size: 3 } } },
    };
    const nat = I.nativeArtifact(lib);
    assert.equal(nat.path, `g/a/1/a-1-${cls}.jar`);
    assert.equal(nat.classifier, cls);
  });
  test('nativeArtifact 无 natives 或缺少对应系统分类时返回 null', () => {
    assert.equal(I.nativeArtifact({ name: 'g:a:1' }), null);
    assert.equal(I.nativeArtifact({ name: 'g:a:1', natives: { 'not-an-os': 'natives-x-${arch}' } }), null);
  });
});

group('LiteLoader 版本列表映射 I.mapLiteLoaderEntries', () => {
  test('同一版本快照与正式并存时保留正式版并去重', () => {
    const list = I.mapLiteLoaderEntries([
      { build: { version: '1.12.2', stream: 'SNAPSHOT', md5: 'old' } },
      { build: { version: '1.12.2', stream: 'RELEASE', file: 'liteloader-1.12.2.jar', md5: 'abc', libraries: [{ name: 'x' }] } },
    ]);
    assert.equal(list.length, 1);
    assert.equal(list[0].version, '1.12.2');
    assert.equal(list[0].stable, true);
    assert.equal(list[0].md5, 'abc');
    assert.equal(list[0].file, 'liteloader-1.12.2.jar');
    assert.equal(list[0].installer, false);
    assert.equal(list[0].liteloader, true);
    assert.equal(list[0].tweakClass, 'com.mumfrey.liteloader.launch.LiteLoaderTweaker');
    assert.deepEqual(list[0].libs, [{ name: 'x' }]);
  });
  test('缺失字段时补齐默认文件名与空库列表', () => {
    const list = I.mapLiteLoaderEntries([{ version: '1.12.2-SNAPSHOT' }]);
    assert.equal(list.length, 1);
    assert.equal(list[0].full, 'liteloader-1.12.2-SNAPSHOT.jar');
    assert.deepEqual(list[0].libs, []);
  });
  test('正式版排在 Beta 前，版本号由新到旧', () => {
    const list = I.mapLiteLoaderEntries([
      { build: { version: '1.12.2-SNAPSHOT', stream: 'SNAPSHOT' } },
      { build: { version: '1.12.2', stream: 'RELEASE' } },
      { build: { version: '1.11.2', stream: 'RELEASE' } },
    ]);
    assert.deepEqual(list.map((x) => x.version), ['1.12.2', '1.11.2', '1.12.2-SNAPSHOT']);
    assert.equal(list[0].stable, true);
    assert.equal(list[2].stable, false);
  });
  test('跳过缺少版本号的条目', () => {
    const list = I.mapLiteLoaderEntries([null, undefined, {}, { build: {} }, { build: { version: '1.12.2' } }]);
    assert.equal(list.length, 1);
    assert.equal(list[0].version, '1.12.2');
  });
});

group('存档 NBT 解析与读取', () => {
  test('parseNbt 解析复合标签', () => {
    const root = upgradeInternal.parseNbt(buildLevelDat('1.21.4', 3955));
    assert.deepEqual(root.Data.Version, { Name: '1.21.4', Id: 3955 });
  });
  test('parseNbt 非复合根标签返回 null', () => {
    assert.equal(upgradeInternal.parseNbt(Buffer.from([8, 0, 0])), null);
  });
  test('parseNbt 数据不完整时抛出错误', () => {
    assert.throws(() => upgradeInternal.parseNbt(Buffer.from([10, 0, 0, 8, 0, 1, 65])), /NBT 数据不完整/);
  });
  test('readWorldInfo 读取未压缩 level.dat', () => {
    const dir = path.join(tmpRoot, 'worlds', 'plain');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'level.dat'), buildLevelDat('1.21.4', 3955));
    assert.deepEqual(upgradeInternal.readWorldInfo(dir), { name: '1.21.4', id: 3955 });
  });
  test('readWorldInfo 读取 gzip 压缩 level.dat', () => {
    const dir = path.join(tmpRoot, 'worlds', 'gzip');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'level.dat'), zlib.gzipSync(buildLevelDat('1.20.1', 3465)));
    assert.deepEqual(upgradeInternal.readWorldInfo(dir), { name: '1.20.1', id: 3465 });
  });
  test('readWorldInfo 在 level.dat 缺失时回退 level.dat_old', () => {
    const dir = path.join(tmpRoot, 'worlds', 'old-only');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'level.dat_old'), buildLevelDat('1.19.4', 3337));
    assert.deepEqual(upgradeInternal.readWorldInfo(dir), { name: '1.19.4', id: 3337 });
  });
  test('readWorldInfo 无存档数据或缺少 Version 时返回 null', () => {
    const empty = path.join(tmpRoot, 'worlds', 'empty');
    fs.mkdirSync(empty, { recursive: true });
    assert.equal(upgradeInternal.readWorldInfo(empty), null);
    assert.equal(upgradeInternal.readWorldInfo(path.join(tmpRoot, 'worlds', 'not-exist')), null);
    const dir = path.join(tmpRoot, 'worlds', 'no-version');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'level.dat'), Buffer.from([10, 0, 0, 0]));
    assert.equal(upgradeInternal.readWorldInfo(dir), null);
  });
});

group('存档降级不兼容提示 saveIncompatible', () => {
  const empty = new Map();
  test('非法输入或同名版本返回 null', () => {
    assert.equal(upgradeInternal.saveIncompatible(null, '1.21.4', empty), null);
    assert.equal(upgradeInternal.saveIncompatible({ name: '' }, '1.21.4', empty), null);
    assert.equal(upgradeInternal.saveIncompatible({ name: '1.21.4' }, '1.21.4', empty), null);
  });
  test('较新存档降到较旧目标版本时提示', () => {
    const msg = upgradeInternal.saveIncompatible({ name: '1.21.4' }, '1.21.1', empty);
    assert.match(String(msg), /存档来自较新的版本 1\.21\.4/);
  });
  test('较旧存档升级到较新目标版本时放行', () => {
    assert.equal(upgradeInternal.saveIncompatible({ name: '1.20.1' }, '1.21.1', empty), null);
    assert.equal(upgradeInternal.saveIncompatible({ name: '1.21' }, '1.21.1', empty), null);
  });
  test('优先按发布日期判断：跨版本降级但存档更旧时放行', () => {
    const times = new Map([
      ['1.21.4', { releaseTime: '2025-06-17T00:00:00+00:00' }],
      ['1.21.1', { releaseTime: '2024-08-08T00:00:00+00:00' }],
    ]);
    assert.match(String(upgradeInternal.saveIncompatible({ name: '1.21.4' }, '1.21.1', times)), /较新/);
    assert.equal(upgradeInternal.saveIncompatible({ name: '1.21.1' }, '1.21.4', times), null);
  });
  test('发布日期相差不足一天视为同期版本，不误报', () => {
    const times = new Map([
      ['1.21.4', { releaseTime: '2025-06-17T00:00:00+00:00' }],
      ['1.21.1', { releaseTime: '2025-06-16T12:00:00+00:00' }],
    ]);
    assert.equal(upgradeInternal.saveIncompatible({ name: '1.21.4' }, '1.21.1', times), null);
  });
  test('无法解析的版本名不误报', () => {
    assert.equal(upgradeInternal.saveIncompatible({ name: 'snapshot-a' }, '1.21', empty), null);
  });
});

group('预测目标版本 ID 并回解析（predictTargetId ↔ parseLoaderVersion）', () => {
  const cases = [
    ['vanilla', '1.21.4', '', '1.21.4'],
    ['fabric', '1.21.4', '0.16.9', 'Fabric-1.21.4'],
    ['quilt', '1.21.1', '0.27.1', 'Quilt-1.21.1'],
    ['forge', '1.20.1', '47.3.0', 'Forge-1.20.1'],
    ['neoforge', '1.21.1', '21.1.72', 'NeoForge-1.21.1'],
    ['optifine', '1.20.1', 'HD U I6', 'OptiFine-1.20.1'],
    ['liteloader', '1.12.2', '1.12.2-SNAPSHOT', 'LiteLoader-1.12.2'],
    ['cleanroom', '1.12.2', '0.4.0-alpha', 'Cleanroom-1.12.2'],
    ['xyz', '1.21.4', '1.0', '1.21.4-xyz-1.0'],
  ];
  for (const [loader, gv, lv, expectedId] of cases) {
    test(`${loader} → ${expectedId}`, () => {
      const id = upgradeInternal.predictTargetId(gv, loader, lv);
      assert.equal(id, expectedId);
    });
  }
  test('新命名「加载器-游戏版本号」不带加载器版本号：parseLoaderVersion 返回空串，loaderVersionFromJson 从依赖还原', () => {
    for (const [loader, gv, lv] of cases) {
      if (loader === 'vanilla' || loader === 'xyz') continue;
      const id = upgradeInternal.predictTargetId(gv, loader, lv);
      assert.equal(M.parseLoaderVersion(id, loader), '', `${loader}: ${id}`);
    }
    assert.equal(M.loaderVersionFromJson({ libraries: [{ name: 'net.fabricmc:fabric-loader:0.16.9' }] }, 'fabric', '1.21.4'), '0.16.9');
    assert.equal(M.loaderVersionFromJson({ libraries: [{ name: 'org.quiltmc:quilt-loader:0.27.1' }] }, 'quilt', '1.21.1'), '0.27.1');
    assert.equal(M.loaderVersionFromJson({ libraries: [{ name: 'net.minecraftforge:fmlloader:1.20.1-47.3.0' }] }, 'forge', '1.20.1'), '47.3.0');
    assert.equal(M.loaderVersionFromJson({ libraries: [{ name: 'net.neoforged:neoforge:21.1.72' }] }, 'neoforge', '1.21.1'), '21.1.72');
  });
});

group('安装加载器后的整齐命名（prettyLoaderVersionId / renameVersion）', () => {
  test('各加载器的整齐命名格式', () => {
    assert.equal(M.prettyLoaderVersionId('fabric', '1.21.11', '0.20.1'), 'Fabric-1.21.11');
    assert.equal(M.prettyLoaderVersionId('quilt', '1.21.11', '0.27.1'), 'Quilt-1.21.11');
    assert.equal(M.prettyLoaderVersionId('forge', '1.20.1', '47.4.22'), 'Forge-1.20.1');
    assert.equal(M.prettyLoaderVersionId('neoforge', '26.1.2', '26.1.2.130'), 'NeoForge-26.1.2');
    assert.equal(M.prettyLoaderVersionId('optifine', '1.20.1', 'HD U I7'), 'OptiFine-1.20.1');
    assert.equal(M.prettyLoaderVersionId('liteloader', '1.12.2', '1.12.2-SNAPSHOT'), 'LiteLoader-1.12.2');
    assert.equal(M.prettyLoaderVersionId('cleanroom', '1.12.2', '0.4.0-alpha'), 'Cleanroom-1.12.2');
    assert.equal(M.prettyLoaderVersionId('horizon', '26.4.1', '2026-12-31'), 'Horizon-26.4.1');
    assert.equal(M.prettyLoaderVersionId('fabric', '', '0.20.1'), '');
    assert.equal(M.prettyLoaderVersionId('fabric', '1.21.11', '0.20/1'), 'Fabric-1.21.11');
  });
  test('renameVersion 同步改目录 / JSON / jar，并保留加载器识别', () => {
    const root = path.join(tmpRoot, 'rename-version');
    const cfgRef = Store.getConfig();
    const prevGameDir = cfgRef.gameDir;
    const prevIso = cfgRef.versionIsolation;
    try {
      cfgRef.gameDir = root;
      cfgRef.versionIsolation = true;
      const oldId = 'fabric-loader-0.20.1-1.21.11';
      const oldDir = path.join(root, 'versions', oldId);
      fs.mkdirSync(oldDir, { recursive: true });
      const json = { id: oldId, inheritsFrom: '1.21.11', mainClass: 'net.fabricmc.loader.impl.launch.knot.KnotClient', libraries: [{ name: 'net.fabricmc:fabric-loader:0.20.1' }] };
      fs.writeFileSync(path.join(oldDir, `${oldId}.json`), JSON.stringify(json));
      fs.writeFileSync(path.join(oldDir, `${oldId}.jar`), 'jar');
      const newId = M.renameVersion(oldId, M.prettyLoaderVersionId('fabric', '1.21.11', '0.20.1'));
      assert.equal(newId, 'Fabric-1.21.11');
      assert.equal(fs.existsSync(oldDir), false);
      const newDir = path.join(root, 'versions', newId);
      assert.equal(fs.existsSync(path.join(newDir, `${newId}.json`)), true);
      assert.equal(fs.existsSync(path.join(newDir, `${newId}.jar`)), true);
      const saved = JSON.parse(fs.readFileSync(path.join(newDir, `${newId}.json`), 'utf8'));
      assert.equal(saved.id, newId);
      assert.equal(saved.inheritsFrom, '1.21.11');
      const inst = M.listInstalled().find((v) => v.id === newId);
      assert.ok(inst, '改名后应被 listInstalled 识别');
      assert.equal(inst.loader, 'fabric');
      assert.equal(inst.loaderVersion, '0.20.1');
      assert.equal(inst.gameVersion, '1.21.11');

      // 同名同加载器版本已存在：复用已有目录，丢弃新装的重复目录
      const dupOldId = 'fabric-loader-0.20.1-1.21.11';
      const dupDir = path.join(root, 'versions', dupOldId);
      fs.mkdirSync(dupDir, { recursive: true });
      fs.writeFileSync(path.join(dupDir, `${dupOldId}.json`), JSON.stringify({ ...json }));
      const again = M.renameVersion(dupOldId, 'Fabric-1.21.11');
      assert.equal(again, 'Fabric-1.21.11');
      assert.equal(fs.existsSync(dupDir), false, '重复目录应被清掉');
      assert.equal(fs.existsSync(newDir), true);

      // 目标名被别的版本占用：自动追加序号，不覆盖
      const otherOld = 'neoforge-26.1.2.130';
      const otherDir = path.join(root, 'versions', otherOld);
      fs.mkdirSync(otherDir, { recursive: true });
      fs.writeFileSync(path.join(otherDir, `${otherOld}.json`), JSON.stringify({ id: otherOld, mainClass: 'x.NeoForgeMain' }));
      fs.mkdirSync(path.join(root, 'versions', 'NeoForge-26.1.2'), { recursive: true });
      fs.writeFileSync(path.join(root, 'versions', 'NeoForge-26.1.2', 'NeoForge-26.1.2.json'), JSON.stringify({ id: 'NeoForge-26.1.2', mainClass: 'net.minecraft.client.main.Main' }));
      const moved = M.renameVersion(otherOld, 'NeoForge-26.1.2');
      assert.equal(moved, 'NeoForge-26.1.2 (2)');
      assert.equal(fs.existsSync(path.join(root, 'versions', moved, `${moved}.json`)), true);
    } finally {
      cfgRef.gameDir = prevGameDir;
      cfgRef.versionIsolation = prevIso;
    }
  });
});

group('游戏规则匹配 M.allowed / ruleMatches', () => {
  test('无规则默认允许', () => {
    assert.equal(M.allowed(undefined), true);
    assert.equal(M.allowed([]), true);
  });
  test('功能规则 allow / disallow 覆盖', () => {
    const rules = [{ action: 'allow' }, { action: 'disallow', features: { has_custom_resolution: true } }];
    assert.equal(M.allowed(rules, {}), true);
    assert.equal(M.allowed(rules, { has_custom_resolution: true }), false);
  });
  test('系统规则按当前平台匹配', () => {
    const cur = M.osName();
    const other = cur === 'windows' ? 'osx' : 'windows';
    assert.equal(M.allowed([{ action: 'allow', os: { name: cur } }]), true);
    assert.equal(M.allowed([{ action: 'allow', os: { name: other } }]), false);
  });
  test('osName 只会是 windows / osx / linux', () => {
    assert.ok(['windows', 'osx', 'linux'].includes(M.osName()));
  });
});

group('Modrinth 版本映射 Modrinth.mapVersion', () => {
  test('snake_case 转 camelCase 并保留文件信息', () => {
    const v = {
      id: 'abc123',
      project_id: 'AANobbMI',
      name: 'Sodium 0.6.0',
      version_number: 'mc1.21.4-0.6.0',
      version_type: 'release',
      game_versions: ['1.21.4'],
      loaders: ['fabric'],
      date_published: '2024-12-01T10:00:00Z',
      downloads: 12345,
      files: [
        { url: 'https://cdn.modrinth.com/a.jar', filename: 'sodium.jar', primary: true, size: 100, hashes: { sha1: 'x', sha512: 'y' } },
        { url: 'https://cdn.modrinth.com/b.jar', filename: 'extra.jar', size: 5 },
      ],
    };
    const mapped = Modrinth.mapVersion(v);
    assert.deepEqual(mapped, {
      id: 'abc123',
      projectId: 'AANobbMI',
      name: 'Sodium 0.6.0',
      versionNumber: 'mc1.21.4-0.6.0',
      versionType: 'release',
      gameVersions: ['1.21.4'],
      loaders: ['fabric'],
      datePublished: '2024-12-01T10:00:00Z',
      downloads: 12345,
      changelog: '',
      dependencies: [],
      files: [
        { url: 'https://cdn.modrinth.com/a.jar', filename: 'sodium.jar', primary: true, size: 100, hashes: { sha1: 'x', sha512: 'y' } },
        { url: 'https://cdn.modrinth.com/b.jar', filename: 'extra.jar', primary: false, size: 5, hashes: {} },
      ],
    });
  });
  test('缺省字段补齐为空数组/空字符串', () => {
    const mapped = Modrinth.mapVersion({ id: 'p1', project_id: 'P', name: 'N', version_number: '1' });
    assert.equal(mapped.changelog, '');
    assert.deepEqual(mapped.dependencies, []);
    assert.deepEqual(mapped.files, []);
  });
});

group('主题配置清洗 Theme.normalizeTheme', () => {
  test('安全主题：保留新实心色与玻璃层级变量，剔除未知/危险变量', () => {
    const th = Theme.normalizeTheme({
      id: 'My Theme!!',
      name: '暮色<测试>',
      colors: {
        '--green': '#6a5ae6',
        '--green-solid': '#5747d6',
        '--glass-blur-2': 'blur(18px) saturate(160%)',
        '--evil': '#000000',
        '--ink': 'red; background: url(http://example.invalid/x)',
      },
      background: { image: '../secret.png' },
      appearance: { hide: ['bgImage', 'not-a-real-item', 'bgImage'], labels: { bgImage: '  快讯  ' } },
      window: { corners: 'rounded', radius: 99 },
      keepUserBackground: true,
      css: '@import url(http://example.invalid/x.css); .titlebar { color: red; }',
    }, 'folder-a');
    assert.equal(th.id, 'my-theme');
    assert.equal(th.folder, 'folder-a');
    assert.equal(th.name, '暮色测试');
    assert.deepEqual(th.colors, {
      '--green': '#6a5ae6',
      '--green-solid': '#5747d6',
      '--glass-blur-2': 'blur(18px) saturate(160%)',
    });
    assert.equal(th.background, null);
    assert.deepEqual(th.appearance.hide, ['bgImage']);
    assert.equal(th.appearance.labels.bgImage, '快讯');
    assert.equal(th.appearance.labels.not_a_real_item, undefined);
    assert.deepEqual(th.window, { corners: 'rounded', radius: 28 });
    assert.equal(th.keepUserBackground, true);
    assert.ok(!th.css.includes('@import'));
    assert.ok(th.css.includes('.titlebar'));
  });
  test('背景图归一化：数值夹紧 + 非法取值回退默认', () => {
    const th = Theme.normalizeTheme({
      background: { image: 'bg.png', opacity: 0.8, blur: 12.7, dim: 9, size: 'contain', repeat: 'repeat-x', position: 'top left' },
    });
    assert.deepEqual(th.background, {
      image: 'bg.png', opacity: 0.8, blur: 13, dim: 1, dimColor: '#000000', size: 'contain', repeat: 'repeat-x', position: 'top left',
    });
    const fallback = Theme.normalizeTheme({ background: { image: 'sub/bg.jpg', opacity: 'bad', blur: -5, dim: -1, size: 'stretch', repeat: 'weird', position: 'x;y' } });
    assert.deepEqual(fallback.background, {
      image: 'sub/bg.jpg', opacity: 0.9, blur: 0, dim: 0, dimColor: '#000000', size: 'cover', repeat: 'no-repeat', position: 'center',
    });
  });
  test('拒绝路径穿越与非图片背景', () => {
    assert.equal(Theme.normalizeTheme({ background: { image: '../x.png' } }).background, null);
    assert.equal(Theme.normalizeTheme({ background: { image: '/abs/x.png' } }).background, null);
    assert.equal(Theme.normalizeTheme({ background: { image: 'C:/x.png' } }).background, null);
    assert.equal(Theme.normalizeTheme({ background: { image: 'evil.jar' } }).background, null);
    assert.equal(Theme.normalizeTheme({ background: { image: 'javascript:alert(1).png' } }).background, null);
  });
  test('未知 id 与默认窗口配置', () => {
    const th = Theme.normalizeTheme({}, 'folder-b');
    assert.equal(th.id, 'folder-b');
    assert.equal(th.name, 'folder-b');
    assert.deepEqual(th.window, { corners: 'square', radius: 12 });
    assert.equal(th.keepUserBackground, false);
  });
  test('主题音效 sounds 归一化：槽位白名单、路径安全、曲目与音量夹紧', () => {
    const th = Theme.normalizeTheme({
      sounds: {
        click: 'sounds/click.mp3',
        hover: '../escape.wav',
        toggle: 'sounds/toggle.ogg',
        navigate: 'sounds/tab.txt',
        notify: '/abs/notify.mp3',
        success: 'sounds/success.m4a',
        error: 'c:/x/error.mp3',
        launch: 'sounds/launch.flac',
        launched: 'sounds/launched.wav',
        welcome: 'sounds/welcome.aac',
        hacked: 'sounds/hack.mp3',
        volume: 9,
        musicVolume: -3,
        music: [
          { title: ' 开场 <主题> ', src: 'music/one.mp3' },
          'music/two.ogg',
          { title: '坏路径', src: '../up.mp3' },
          { title: '不存在扩展名', src: 'music/no.txt' },
        ],
      },
    });
    assert.equal(th.sounds.click, 'sounds/click.mp3');
    assert.equal(th.sounds.toggle, 'sounds/toggle.ogg');
    assert.equal(th.sounds.success, 'sounds/success.m4a');
    assert.equal(th.sounds.launch, 'sounds/launch.flac');
    assert.equal(th.sounds.launched, 'sounds/launched.wav');
    assert.equal(th.sounds.welcome, 'sounds/welcome.aac');
    assert.equal(th.sounds.hover, undefined);
    assert.equal(th.sounds.navigate, undefined);
    assert.equal(th.sounds.notify, undefined);
    assert.equal(th.sounds.error, undefined);
    assert.equal(th.sounds.hacked, undefined);
    assert.equal(th.sounds.volume, 1);
    assert.equal(th.sounds.musicVolume, 0);
    assert.deepEqual(th.sounds.music, [
      { title: '开场 主题', src: 'music/one.mp3' },
      { title: 'two', src: 'music/two.ogg' },
    ]);
    // 未声明 sounds 时默认空曲目列表
    assert.deepEqual(Theme.normalizeTheme({}).sounds, { music: [] });
    assert.deepEqual(Theme.SOUND_SLOTS, ['click', 'hover', 'toggle', 'navigate', 'notify', 'success', 'error', 'launch', 'launched', 'welcome']);
    assert.deepEqual(Theme.AUDIO_EXT, ['.mp3', '.ogg', '.wav', '.m4a', '.flac', '.aac']);
  });
  test('欢迎语清除标签并限制默认文本', () => {
    const th = Theme.normalizeTheme({ welcome: { title: ' 你好<> ', text: ' 欢迎使用 ' } });
    assert.deepEqual(th.welcome, { title: '你好', text: '欢迎使用' });
    assert.equal(Theme.normalizeTheme({}).welcome, null);
  });
});

group('配置存储 Store.DEFAULT_CONFIG / getConfig / setConfig', () => {
  P.ensureBaseDirs();
  fs.writeFileSync(P.configFile(), JSON.stringify({
    bgImage: 'builtin:win2k',
    bgImageName: 'Win2K-松树林与湖',
    liteMode: true,
  }));
  Store.resetCache();

  test('DEFAULT_CONFIG 关键默认值', () => {
    assert.equal(Store.DEFAULT_CONFIG.liteMode, false);
    assert.equal(Store.DEFAULT_CONFIG.transparencyMode, 'default');
    assert.equal(Store.DEFAULT_CONFIG.memoryAuto, true);
    assert.equal(Store.DEFAULT_CONFIG.bgImage, '');
    assert.equal(Store.DEFAULT_CONFIG.textColorMode, 'light');
  });
  test('已移除的内置背景 builtin:win2k 自动回退为纯色', () => {
    const cfg = Store.getConfig();
    assert.equal(cfg.bgImage, '');
    assert.equal(cfg.bgImageName, '');
    assert.equal(cfg.liteMode, true);
    assert.equal(cfg.transparencyMode, 'default');
    assert.equal(cfg.memoryAuto, true);
    assert.ok(cfg.memoryMb > 0);
    assert.ok(cfg.gameDir);
  });
  test('setConfig 合并写入并持久化到临时配置目录', () => {
    const saved = Store.setConfig({ liteMode: false, selectedVersion: '1.21.4' });
    assert.equal(saved.liteMode, false);
    assert.equal(Store.getConfig().selectedVersion, '1.21.4');
    const onDisk = JSON.parse(fs.readFileSync(P.configFile(), 'utf8'));
    assert.equal(onDisk.selectedVersion, '1.21.4');
    assert.equal(onDisk.liteMode, false);
    assert.ok(P.configFile().startsWith(tmpRoot));
  });
});

// =====================================================================
// macOS / 跨平台辅助与 tar.gz 解压
function makeTarHeader(name, size, mode, type) {
  const hdr = Buffer.alloc(512, 0);
  hdr.write(name, 0, 100, 'utf8');
  hdr.write(`${mode.toString(8).padStart(7, '0')}\0`, 100, 8, 'ascii');
  hdr.write('0000000\0', 108, 8, 'ascii');
  hdr.write('0000000\0', 116, 8, 'ascii');
  hdr.write(`${size.toString(8).padStart(11, '0')}\0`, 124, 12, 'ascii');
  hdr.write('00000000000\0', 136, 12, 'ascii');
  hdr.fill(0x20, 148, 156);
  hdr.write(type, 156, 1, 'ascii');
  hdr.write('ustar\0', 257, 6, 'ascii');
  hdr.write('00', 263, 2, 'ascii');
  let sum = 0;
  for (const b of hdr) sum += b;
  hdr.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii');
  return hdr;
}
function makeTarGz(entries) {
  const chunks = [];
  for (const e of entries) {
    if (e.type === '5') {
      chunks.push(makeTarHeader(e.name, 0, 0o755, '5'));
    } else if (e.type === 'L') {
      chunks.push(makeTarHeader('././@LongLink', e.data.length, 0o644, 'L'));
      chunks.push(e.data);
      const pad = (512 - (e.data.length % 512)) % 512;
      if (pad) chunks.push(Buffer.alloc(pad, 0));
    } else {
      const data = Buffer.from(e.data || '');
      chunks.push(makeTarHeader(e.name, data.length, e.mode || 0o644, e.type || '0'));
      chunks.push(data);
      const pad = (512 - (data.length % 512)) % 512;
      if (pad) chunks.push(Buffer.alloc(pad, 0));
    }
  }
  chunks.push(Buffer.alloc(1024, 0));
  return zlib.gzipSync(Buffer.concat(chunks));
}

group('平台辅助 Platform（Windows / macOS / Linux 分支）', () => {
  test('系统名与 Java 可执行文件命名', () => {
    assert.equal(Platform.osName('win32'), 'windows');
    assert.equal(Platform.osName('darwin'), 'osx');
    assert.equal(Platform.osName('linux'), 'linux');
    assert.equal(Platform.javaBinName('win32'), 'java.exe');
    assert.equal(Platform.javaBinName('darwin'), 'java');
    assert.equal(Platform.javaBinName('linux'), 'java');
  });
  test('JRE 下载归档格式：Windows 为 zip，macOS / Linux 为 tar.gz', () => {
    assert.equal(Platform.jreArchiveExt('win32'), '.zip');
    assert.equal(Platform.jreArchiveExt('darwin'), '.tar.gz');
    assert.equal(Platform.jreArchiveExt('linux'), '.tar.gz');
  });
  test('Adoptium 平台与架构参数', () => {
    assert.equal(Platform.adoptiumOs('win32'), 'windows');
    assert.equal(Platform.adoptiumOs('darwin'), 'mac');
    assert.equal(Platform.adoptiumOs('linux'), 'linux');
    assert.equal(Platform.adoptiumArch('x64'), 'x64');
    assert.equal(Platform.adoptiumArch('arm64'), 'aarch64');
  });
  test('macOS Java 搜索目录包含系统 JDK、Homebrew、SDKMAN', () => {
    const roots = Platform.unixJavaRoots({ platform: 'darwin', home: '/Users/alice' });
    assert.ok(roots.includes('/Library/Java/JavaVirtualMachines'));
    assert.ok(roots.includes('/opt/homebrew/opt'));
    assert.ok(roots.includes(path.join('/Users/alice', '.sdkman', 'candidates', 'java')));
    assert.ok(Platform.unixJavaBinaries({ platform: 'darwin' }).includes('/opt/homebrew/bin/java'));
    assert.ok(!Platform.unixJavaRoots({ platform: 'darwin', home: '/Users/alice' }).includes('/usr/lib/jvm'));
  });
  test('陶瓦联机按平台与架构选择官方资产名', () => {
    assert.equal(Platform.terracottaAssetName('v0.4.2', 'win32', 'x64'), 'terracotta-0.4.2-windows-x86_64-pkg.tar.gz');
    assert.equal(Platform.terracottaAssetName('0.4.2', 'darwin', 'arm64'), 'terracotta-0.4.2-macos-arm64-pkg.tar.gz');
    assert.equal(Platform.terracottaAssetName('0.4.2', 'darwin', 'x64'), 'terracotta-0.4.2-macos-x86_64-pkg.tar.gz');
    assert.equal(Platform.terracottaAssetName('0.4.2', 'linux', 'x64'), 'terracotta-0.4.2-linux-x86_64-pkg.tar.gz');
    const pat = new RegExp(Platform.terracottaAssetPattern('darwin', 'arm64'), 'i');
    assert.equal(pat.test('terracotta-0.4.2-macos-arm64-pkg.tar.gz'), true);
    assert.equal(pat.test('terracotta-0.4.2-windows-x86_64-pkg.tar.gz'), false);
  });
});

group('tar.gz 解压与 Java 定位 Archive', () => {
  const dest = path.join(tmpRoot, 'tar-extract');
  const gz = makeTarGz([
    { name: 'jdk-21-jre/', type: '5' },
    { name: 'jdk-21-jre/Contents/', type: '5' },
    { name: 'jdk-21-jre/Contents/Home/', type: '5' },
    { name: 'jdk-21-jre/Contents/Home/bin/java', data: '#!/bin/sh\n', mode: 0o755 },
    { name: 'jdk-21-jre/Contents/Home/lib/server/libjvm.dylib', data: 'dylib', mode: 0o755 },
    { name: 'jdk-21-jre/Contents/Home/release', data: 'JAVA_VERSION="21.0.5"\n', mode: 0o644 },
    { name: '../evil.txt', data: 'escape', mode: 0o644 },
  ]);
  const written = Archive.extractTarGz(gz, dest, { platform: process.platform });

  test('解压出 JRE 文件且拒绝路径穿越', () => {
    assert.ok(written.length >= 3);
    assert.equal(fs.existsSync(path.join(dest, 'jdk-21-jre', 'Contents', 'Home', 'bin', 'java')), true);
    assert.equal(fs.existsSync(path.join(dest, 'jdk-21-jre', 'Contents', 'Home', 'release')), true);
    assert.equal(fs.existsSync(path.join(tmpRoot, 'evil.txt')), false);
  });
  test('可执行文件保留执行权限（非 Windows）', () => {
    if (process.platform === 'win32') return;
    const mode = fs.statSync(path.join(dest, 'jdk-21-jre', 'Contents', 'Home', 'bin', 'java')).mode & 0o111;
    assert.ok(mode !== 0, 'java 应带可执行位');
  });
  test('在 macOS JRE 嵌套目录中定位 java（Contents/Home/bin/java）', () => {
    const jarRoot = path.join(tmpRoot, 'fake-jre');
    const binDir = path.join(jarRoot, 'temurin-21.jdk', 'Contents', 'Home', 'bin');
    fs.mkdirSync(binDir, { recursive: true });
    fs.writeFileSync(path.join(binDir, 'java'), 'x');
    const found = Archive.findJavaBinary(jarRoot, 'darwin');
    assert.equal(found, path.join(binDir, 'java'));
    assert.equal(Archive.findJavaBinary(path.join(tmpRoot, 'not-exist-jre'), 'darwin'), '');
  });
  test('Windows 目录结构定位 java.exe', () => {
    const jarRoot = path.join(tmpRoot, 'fake-jre-win');
    const binDir = path.join(jarRoot, 'jdk-21-jre', 'bin');
    fs.mkdirSync(binDir, { recursive: true });
    fs.writeFileSync(path.join(binDir, 'java.exe'), 'x');
    assert.equal(Archive.findJavaBinary(jarRoot, 'win32'), path.join(binDir, 'java.exe'));
  });
  test('GNU 长文件名（L 头）解析', () => {
    const longName = path.join('deep', 'a'.repeat(60), 'b'.repeat(60), 'release');
    const gz2 = makeTarGz([
      { type: 'L', data: Buffer.from(`${longName}\0`, 'utf8') },
      { name: 'truncated', data: 'ok', mode: 0o644 },
    ]);
    const d2 = path.join(tmpRoot, 'tar-long');
    Archive.extractTarGz(gz2, d2, { platform: process.platform });
    assert.equal(fs.readFileSync(path.join(d2, longName), 'utf8'), 'ok');
  });
});

group('多实例安装（版本命名与基础版本识别）', () => {
  test('合法名称：中文、空格、连字符与数字均可', () => {
    for (const n of ['26.4-生存', '生存服', 'My Instance 2', '1.21.1 Fabric']) {
      const r = I.validateInstanceName(n);
      assert.equal(r.ok, true, n);
      assert.equal(r.name, n);
    }
    assert.equal(I.validateInstanceName('  生存服  ').name, '生存服');
  });
  test('拒绝空名称、路径分隔符、非法字符与系统保留名', () => {
    for (const n of ['', '   ', 'a/b', 'a\\b', '..', '.', 'a:b', 'a*b', 'a?b', 'a"b', 'a<b', 'a>b', 'a|b', '结尾. ', 'CON', 'nul.txt', 'com1', 'LPT9']) {
      assert.equal(I.validateInstanceName(n).ok, false, JSON.stringify(n));
    }
    assert.equal(I.validateInstanceName('a'.repeat(65)).ok, false);
    assert.equal(I.validateInstanceName('a'.repeat(64)).ok, true);
  });
  test('自定义实例从 _spruceBaseVersion 还原真实游戏版本', () => {
    const json = { id: '26.4', type: 'release', _spruceBaseVersion: '26.4', downloads: { client: { sha1: 'x' } } };
    assert.equal(M.inferGameVersionFast('生存服', json), '26.4');
    assert.equal(M.inferGameVersionFast('26.4-生存', json), '26.4');
  });
  test('自定义实例的目录名与 jar 名一致，且能按继承解析启动（与主进程一致）', () => {
    const json = { id: '26.4', type: 'release', mainClass: 'net.minecraft.client.main.Main', _spruceBaseVersion: '26.4', arguments: { game: [] }, libraries: [] };
    const root = path.join(tmpRoot, 'multi-instance');
    const dir = path.join(root, 'versions', '生存服');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, '生存服.json'), JSON.stringify(json));
    fs.writeFileSync(path.join(dir, '生存服.jar'), 'jar');
    const prevCfg = Store.getConfig();
    try {
      Store.setConfig({ gameDir: root, versionIsolation: true });
      const list = M.listInstalled();
      const inst = list.find((v) => v.id === '生存服');
      assert.ok(inst, '应识别自定义命名的实例');
      assert.equal(inst.gameVersion, '26.4');
      assert.equal(inst.loader, 'vanilla');
      assert.equal(inst.installed, true);
      const merged = M.resolveMerged('生存服');
      assert.equal(merged.id, '生存服');
      assert.equal(merged.mainClass, 'net.minecraft.client.main.Main');
    } finally {
      Store.setConfig({ gameDir: prevCfg.gameDir, versionIsolation: prevCfg.versionIsolation });
    }
  });
});

group('拖入整合包与模组解析（含 PCL / CurseForge / HMCL / MMC / MCBBS 兼容）', () => {
  const Drop = require(path.join(ROOT, 'src/main/lib/dropimport'));

  test('MC 版本区间匹配：精确、比较符、Maven 区间、~ / 通配符与 OR', () => {
    assert.equal(Drop.mcVersionSatisfies('1.20.1', '1.20.1'), true);
    assert.equal(Drop.mcVersionSatisfies('1.20.4', '1.20.1'), false);
    assert.equal(Drop.mcVersionSatisfies('1.20.1', '>=1.20'), true);
    assert.equal(Drop.mcVersionSatisfies('1.19.4', '>=1.20'), false);
    assert.equal(Drop.mcVersionSatisfies('1.20.4', '>=1.20 <1.21'), true);
    assert.equal(Drop.mcVersionSatisfies('1.21', '>=1.20 <1.21'), false);
    assert.equal(Drop.mcVersionSatisfies('1.20.1', '[1.20,1.21)'), true);
    assert.equal(Drop.mcVersionSatisfies('1.21', '[1.20,1.21)'), false);
    assert.equal(Drop.mcVersionSatisfies('1.20.1', '[1.20.1]'), true);
    assert.equal(Drop.mcVersionSatisfies('1.20.2', '[1.20.1]'), false);
    assert.equal(Drop.mcVersionSatisfies('1.20.4', '~1.20'), true);
    assert.equal(Drop.mcVersionSatisfies('1.21', '~1.20'), false);
    assert.equal(Drop.mcVersionSatisfies('1.20.2', '1.20.x'), true);
    assert.equal(Drop.mcVersionSatisfies('1.21', '1.20.x'), false);
    assert.equal(Drop.mcVersionSatisfies('1.19.2', '1.19.2 || >=1.20 <1.21'), true);
    assert.equal(Drop.mcVersionSatisfies('1.20.1', '1.19.2 || >=1.20 <1.21'), true);
    assert.equal(Drop.mcVersionSatisfies('1.18.2', '1.19.2 || >=1.20 <1.21'), false);
    assert.equal(Drop.mcVersionSatisfies('1.16.5', '(,1.16.5],[1.18,1.19)'), true);
    assert.equal(Drop.mcVersionSatisfies('1.18.2', '(,1.16.5],[1.18,1.19)'), true);
    assert.equal(Drop.mcVersionSatisfies('1.17.1', '(,1.16.5],[1.18,1.19)'), false);
    assert.equal(Drop.mcVersionSatisfies('26.4', ''), true);
  });

  test('识别 Fabric 模组元数据（依赖范围与 Fabric API）', () => {
    const m = Drop.parseModMetadata({
      'fabric.mod.json': JSON.stringify({ id: 'sodium', name: 'Sodium', depends: { minecraft: '>=1.20 <1.21', 'fabric-api': '*' } }),
    });
    assert.equal(m.isMod, true);
    assert.equal(m.loader, 'fabric');
    assert.equal(m.mcRange, '>=1.20 <1.21');
    assert.equal(m.needsFabricApi, true);
    const api = Drop.parseModMetadata({ 'fabric.mod.json': JSON.stringify({ id: 'fabric-api', depends: { minecraft: '*' } }) });
    assert.equal(api.needsFabricApi, false);
    assert.equal(api.mcRange, '*');
  });

  test('识别 Quilt 与 NeoForge 模组元数据', () => {
    const q = Drop.parseModMetadata({ 'quilt.mod.json': JSON.stringify({ quilt_loader: { id: 'qmod', depends: [{ id: 'minecraft', versions: '>=1.20' }] } }) });
    assert.equal(q.loader, 'quilt');
    assert.equal(q.mcRange, '>=1.20');
    const nf = Drop.parseModMetadata({ 'META-INF/neoforge.mods.toml': 'modId="mymod"\n[[dependencies.mymod]]\nmodId="minecraft"\nversionRange="[1.20.2,)"' });
    assert.equal(nf.loader, 'neoforge');
    assert.equal(nf.mcRange, '[1.20.2,)');
    assert.equal(Drop.mcVersionSatisfies('1.20.4', nf.mcRange), true);
    assert.equal(Drop.mcVersionSatisfies('1.20.1', nf.mcRange), false);
  });

  test('识别 Forge mods.toml 与 mcmod.info 元数据', () => {
    const f = Drop.parseModMetadata({ 'META-INF/mods.toml': '[[dependencies.foo]]\nmodId="minecraft"\nversionRange="[1.20,1.21)"' });
    assert.equal(f.loader, 'forge');
    assert.equal(f.mcRange, '[1.20,1.21)');
    const legacy = Drop.parseModMetadata({ 'mcmod.info': JSON.stringify([{ modid: 'ic2', name: 'IC2', mcversion: '1.12.2' }]) });
    assert.equal(legacy.loader, 'forge');
    assert.equal(legacy.mcRange, '1.12.2');
    assert.equal(legacy.name, 'IC2');
  });

  test('模组优先复用本地兼容实例（当前选中优先，加载器与区间须匹配）', () => {
    const installed = [
      { id: 'f1', gameVersion: '1.20.1', loader: 'fabric', installed: true },
      { id: 'f2', gameVersion: '1.20.4', loader: 'fabric', installed: true },
      { id: 'forgex', gameVersion: '1.20.1', loader: 'forge', installed: true },
    ];
    const mod = { loader: 'fabric', mcRange: '>=1.20 <1.21' };
    const c1 = Drop.chooseCompatibleVersion({ mod, installed, preferredId: 'f2' });
    assert.equal(c1.mode, 'installed');
    assert.equal(c1.versionId, 'f2');
    const c2 = Drop.chooseCompatibleVersion({ mod: { loader: 'forge', mcRange: '[1.20,1.21)' }, installed, preferredId: 'f1' });
    assert.equal(c2.versionId, 'forgex');
  });

  test('本地无兼容版本时自动选兼容版本下载（文件名提示优先，其次区间下界）', () => {
    const manifest = [
      { id: '1.21.4', type: 'release' }, { id: '1.21', type: 'release' },
      { id: '1.20.4', type: 'release' }, { id: '1.20.1', type: 'release' },
      { id: '1.20', type: 'release' }, { id: '24w01a', type: 'snapshot' },
    ];
    const c1 = Drop.chooseCompatibleVersion({
      mod: { loader: 'fabric', mcRange: '>=1.20 <1.21' }, installed: [], manifestVersions: manifest, fileName: 'sodium-fabric-mc1.20.1-0.5.8.jar',
    });
    assert.equal(c1.mode, 'download');
    assert.equal(c1.gameVersion, '1.20.1');
    const c2 = Drop.chooseCompatibleVersion({ mod: { loader: 'fabric', mcRange: '>=1.20' }, installed: [], manifestVersions: manifest });
    assert.equal(c2.gameVersion, '1.20');
    const c3 = Drop.chooseCompatibleVersion({ mod: { loader: 'forge', mcRange: '1.12.2' }, installed: [], manifestVersions: manifest });
    assert.equal(c3.gameVersion, '');
  });

  test('PCL 风格格式识别优先级与套一层文件夹', () => {
    const f1 = Drop.findPackFormat(['整合包A/mmc-pack.json', '整合包A/manifest.json', '整合包A/instance.cfg'], () => '{}');
    assert.equal(f1.format, 'mmc');
    assert.equal(f1.base, '整合包A/');
    const f2 = Drop.findPackFormat(['mcbbs.packmeta', 'manifest.json'], () => '{}');
    assert.equal(f2.format, 'mcbbs');
    const f3 = Drop.findPackFormat(['manifest.json'], () => '{"addons":[{"id":"game","version":"1.20.1"}]}');
    assert.equal(f3.format, 'mcbbs');
    const f4 = Drop.findPackFormat(['p/manifest.json'], () => '{"minecraft":{"version":"1.20.1"}}');
    assert.equal(f4.format, 'curseforge');
    assert.equal(f4.base, 'p/');
    assert.equal(Drop.findPackFormat(['modpack.json'], () => '{}').format, 'hmcl');
    assert.equal(Drop.findPackFormat(['modrinth.index.json'], () => '{}').format, 'modrinth');
  });

  test('识别 PCL 带启动器压缩包与普通 .minecraft / mods 压缩包', () => {
    const emb = Drop.findPackFormat(['PCL.exe', '外层/modpack.mrpack'], () => '');
    assert.equal(emb.format, 'embedded');
    assert.equal(emb.innerPath, '外层/modpack.mrpack');
    const mcz = Drop.findPackFormat(['外层/.minecraft/versions/1.20.1/1.20.1.json', '外层/.minecraft/mods/a.jar'], () => '{}');
    assert.equal(mcz.format, 'minecraft-zip');
    assert.equal(mcz.base, '外层/.minecraft/');
    assert.equal(mcz.innerVersion, '1.20.1');
    const mz = Drop.findPackFormat(['外层/mods/a.jar', '外层/config/x.toml'], () => '');
    assert.equal(mz.format, 'mods-zip');
    assert.equal(mz.base, '外层/');
  });

  test('CurseForge manifest 解析：primary 加载器、版本号与自定义 overrides', () => {
    const m = Drop.parseCurseForgeMeta({
      name: '我的世界整合包',
      minecraft: { version: '1.20.1', modLoaders: [{ id: 'fabric-0.15.7' }, { id: 'neoforge-47.1.105', primary: true }] },
      files: [{ projectID: 238222, fileID: 4701234, required: true }],
      overrides: 'override-dir',
    });
    assert.equal(m.gameVersion, '1.20.1');
    assert.equal(m.loader, 'neoforge');
    assert.equal(m.loaderVersion, '47.1.105');
    assert.equal(m.overridesDir, 'override-dir');
    assert.equal(m.files.length, 1);
    const forge = Drop.parseCurseForgeMeta({ minecraft: { version: '1.20.1', modLoaders: [{ id: 'forge-47.2.0' }] } });
    assert.equal(forge.loader, 'forge');
    assert.equal(forge.loaderVersion, '47.2.0');
    assert.equal(forge.overridesDir, 'overrides');
  });

  test('MCBBS（addons 数组/对象）、MMC（含 instance.cfg 名称）与 HMCL 解析', () => {
    const mcbbsArr = Drop.parseMcbbsMeta({ name: '包A', addons: [{ id: 'game', version: '1.18.2' }, { id: 'forge', version: '40.2.0' }] });
    assert.equal(mcbbsArr.gameVersion, '1.18.2');
    assert.equal(mcbbsArr.loader, 'forge');
    assert.equal(mcbbsArr.loaderVersion, '40.2.0');
    const mcbbsObj = Drop.parseMcbbsMeta({ name: '包B', addons: { game: '1.20.1', fabric: '0.15.7' } });
    assert.equal(mcbbsObj.gameVersion, '1.20.1');
    assert.equal(mcbbsObj.loader, 'fabric');
    assert.equal(mcbbsObj.loaderVersion, '0.15.7');
    const mmc = Drop.parseMmcMeta({ components: [
      { uid: 'net.minecraft', version: '1.20.1' },
      { uid: 'org.lwjgl3', version: '3.3.1' },
      { uid: 'net.fabricmc.fabric-loader', version: '0.15.11' },
    ] }, '[General]\nname=我的 MMC 实例\n');
    assert.equal(mmc.gameVersion, '1.20.1');
    assert.equal(mmc.loader, 'fabric');
    assert.equal(mmc.loaderVersion, '0.15.11');
    assert.equal(mmc.name, '我的 MMC 实例');
    const hmcl = Drop.parseHmclMeta({ name: 'H包', gameVersion: '1.19.2', modLoader: { type: 'forge', version: '43.2.0' } });
    assert.equal(hmcl.gameVersion, '1.19.2');
    assert.equal(hmcl.loader, 'forge');
    assert.equal(hmcl.loaderVersion, '43.2.0');
    const mr = Drop.parseMrpackMeta({ name: 'M包', dependencies: { minecraft: '1.20.1', 'quilt-loader': '0.23.0' } });
    assert.equal(mr.loader, 'quilt');
    assert.equal(mr.loaderVersion, '0.23.0');
  });
});

// ---------------- 整合包 .rar / .7z 解压（7z-wasm） ----------------
group('整合包 .rar / .7z 解压（7z-wasm）', () => {
  const A7 = require(path.join(ROOT, 'src/main/lib/archive7z'));
  const Drop = require(path.join(ROOT, 'src/main/lib/dropimport'));
  let SevenZip = null;
  try { SevenZip = require('7z-wasm'); } catch { SevenZip = null; }

  // RAR4（store 不压缩）最小夹具生成器：RAR 为专有格式、没有自由压缩器，测试里按 RAR 4.x 格式手写合法归档
  function makeRar4(files) {
    const table = (() => {
      const t = new Uint32Array(256);
      for (let n = 0; n < 256; n += 1) {
        let c = n;
        for (let k = 0; k < 8; k += 1) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
        t[n] = c >>> 0;
      }
      return t;
    })();
    const crc32 = (buf) => {
      let c = 0xFFFFFFFF;
      for (let i = 0; i < buf.length; i += 1) c = table[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
      return (c ^ 0xFFFFFFFF) >>> 0;
    };
    const block = (type, flags, body) => {
      const h = Buffer.alloc(7 + body.length);
      h.writeUInt8(type, 2);
      h.writeUInt16LE(flags, 3);
      h.writeUInt16LE(7 + body.length, 5);
      body.copy(h, 7);
      h.writeUInt16LE(crc32(h.subarray(2)) & 0xffff, 0);
      return h;
    };
    const parts = [Buffer.from([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x00])];
    parts.push(block(0x73, 0, Buffer.alloc(6))); // MAIN_HEAD
    const dosTime = (((2025 - 1980) << 25) | (1 << 21) | (2 << 16) | (3 << 11) | (4 << 5) | 3) >>> 0; // 2025-01-02 03:04:06
    for (const f of files) {
      const name = Buffer.from(f.name, 'utf8');
      const data = Buffer.isBuffer(f.data) ? f.data : Buffer.from(String(f.data), 'utf8');
      const body = Buffer.alloc(25 + name.length);
      body.writeUInt32LE(data.length, 0); // PACK_SIZE
      body.writeUInt32LE(data.length, 4); // UNP_SIZE
      body.writeUInt8(2, 8); // HOST_OS = Win32
      body.writeUInt32LE(crc32(data), 9); // FILE_CRC
      body.writeUInt32LE(dosTime, 13); // FTIME
      body.writeUInt8(20, 17); // UNP_VER 2.0
      body.writeUInt8(0x30, 18); // METHOD = store
      body.writeUInt16LE(name.length, 19);
      body.writeUInt32LE(0x20, 21); // ATTR
      name.copy(body, 25);
      parts.push(block(0x74, 0x8000, body), data);
    }
    parts.push(block(0x7b, 0x4000, Buffer.alloc(0))); // END_ARC
    return Buffer.concat(parts);
  }

  // 用 7z-wasm 把 workDir/stageDir 下的指定条目打成 workDir/<archiveName>（仅用于准备测试素材）
  async function build7z(workDir, stageDir, names, archiveArchive) {
    const sz = await SevenZip({ print: () => {}, printErr: () => {}, stdin: () => null });
    sz.FS.mkdir('/w');
    sz.FS.mount(sz.NODEFS, { root: workDir }, '/w');
    sz.FS.chdir(`/w/${stageDir}`);
    sz.callMain(['a', '-t7z', `../${archiveArchive}`, ...names]);
  }

  function writeFakeInstalled(gameDir, id) {
    const vd = path.join(gameDir, 'versions', id);
    fs.mkdirSync(vd, { recursive: true });
    fs.writeFileSync(path.join(vd, `${id}.json`), JSON.stringify({ id, type: 'release', mainClass: 'net.minecraft.client.main.Main', downloads: { client: { sha1: '0'.repeat(40) } }, libraries: [] }));
    fs.writeFileSync(path.join(vd, `${id}.jar`), Buffer.alloc(32));
  }

  function tempPackDirs() {
    try { return new Set(fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith('spruce-pack-'))); } catch { return new Set(); }
  }

  test('扩展名判定、7-Zip 参数与错误文案映射', () => {
    assert.equal(A7.isExtractArchive('a.RAR'), true);
    assert.equal(A7.isExtractArchive('x.y.7z'), true);
    assert.equal(A7.isExtractArchive('a.zip'), false);
    assert.equal(A7.isExtractArchive(''), false);
    const args = A7.buildExtractArgs('/in/包.7z');
    assert.deepEqual(args.slice(0, 5), ['x', '-y', '-p', '-sccUTF-8', '-bsp1']);
    assert.equal(args[args.length - 1], '/in/包.7z');
    assert.equal(args.some((a) => a.startsWith('-mcp=')), false);
    assert.ok(A7.buildExtractArgs('/in/a.rar', { rarCharset: '936' }).includes('-mcp=936'));
    assert.ok(/加密/.test(A7.describeExtractError('ERROR: Data Error in encrypted file. Wrong password?')));
    assert.ok(/损坏/.test(A7.describeExtractError('Can not open the file as archive')));
    assert.ok(/不支持的压缩算法/.test(A7.describeExtractError('ERROR: Unsupported Method')));
    assert.ok(/解压失败/.test(A7.describeExtractError('')));
    assert.equal(Drop.classifyDroppedPath('整合包.rar'), 'pack');
    assert.equal(Drop.classifyDroppedPath('整合包.7z'), 'pack');
  });

  test('entriesFromDir：默认跳过顶层 libraries/assets，keepTop 保留全部', () => {
    const dir = path.join(tmpRoot, 'dir-keep');
    fs.mkdirSync(path.join(dir, 'assets', 'minecraft'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'mods'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'assets', 'minecraft', 'x.txt'), 'x');
    fs.writeFileSync(path.join(dir, 'mods', 'a.jar'), 'j');
    const listDefault = Drop.entriesFromDir(dir);
    assert.equal(listDefault.some((e) => e.name.startsWith('assets/')), false);
    assert.equal(listDefault.some((e) => e.name === 'mods/a.jar'), true);
    const listKeep = Drop.entriesFromDir(dir, { keepTop: true });
    assert.equal(listKeep.some((e) => e.name === 'assets/minecraft/x.txt'), true);
  });

  test('不存在的压缩包 / 不支持的扩展名在启动解压线程前直接报错', async () => {
    await assert.rejects(() => A7.extractArchive(path.join(tmpRoot, 'nope.7z')), /找不到要解压的压缩包文件/);
    const fakeZip = path.join(tmpRoot, 'not-archive.zip');
    fs.writeFileSync(fakeZip, 'x');
    await assert.rejects(() => A7.extractArchive(fakeZip), /仅支持解压 \.rar \/ \.7z/);
  });

  // 真实解压用例全部放在同一个异步用例里顺序执行（多个异步用例会并发运行，会互相干扰临时目录快照）
  test('7z-wasm 真实解压 + importPack 端到端：.7z / RAR4 夹具 / 损坏与加密 / 临时目录清理', async () => {
    if (!SevenZip) {
      console.log('      （跳过真实解压：当前环境未安装 7z-wasm，如干净源码目录）');
      return;
    }
    const before = tempPackDirs();
    const work = path.join(tmpRoot, 'archives');
    const stage = path.join(work, 'stage');
    fs.mkdirSync(path.join(stage, 'overrides', '配置'), { recursive: true });
    fs.writeFileSync(path.join(stage, 'manifest.json'), JSON.stringify({ name: '七z整合包', minecraft: { version: '1.20.1', modLoaders: [] }, files: [], overrides: 'overrides' }));
    fs.writeFileSync(path.join(stage, 'overrides', '配置', '中文文件.txt'), '内容-7z');
    await build7z(work, 'stage', ['manifest.json', 'overrides'], 'pack.7z');

    // ① .7z 解压：中文文件名保留、内容一致、清理临时目录
    const progress = [];
    const dir7z = await A7.extractArchive(path.join(work, 'pack.7z'), { onProgress: (p) => progress.push(p.percent) });
    assert.equal(fs.readFileSync(path.join(dir7z, 'overrides', '配置', '中文文件.txt'), 'utf8'), '内容-7z');
    assert.equal(fs.readFileSync(path.join(dir7z, 'manifest.json'), 'utf8').includes('七z整合包'), true);
    assert.ok(progress.length >= 1 && progress.every((p) => p >= 0 && p <= 100));
    A7.cleanupExtractDir(dir7z);
    assert.equal(fs.existsSync(dir7z), false, '7z 临时目录应被清理');

    // ② RAR4 夹具解压：文件内容 + 识别为 CurseForge 整合包规格
    const rarLib = path.join(work, 'rar');
    fs.mkdirSync(rarLib, { recursive: true });
    const rarPath = path.join(rarLib, '整合包.rar');
    fs.writeFileSync(rarPath, makeRar4([
      { name: 'manifest.json', data: JSON.stringify({ name: '镜像包', minecraft: { version: '1.20.1', modLoaders: [{ id: 'fabric-0.15.7' }] }, files: [], overrides: 'overrides' }) },
      { name: 'overrides/config/rar-ok.txt', data: 'ok-from-rar' },
    ]));
    const dirRar = await A7.extractArchive(rarPath);
    assert.equal(fs.readFileSync(path.join(dirRar, 'overrides', 'config', 'rar-ok.txt'), 'utf8'), 'ok-from-rar');
    const found = Drop.findPackFormat(['manifest.json', 'overrides/config/rar-ok.txt'], (rel) => (rel === 'manifest.json' ? fs.readFileSync(path.join(dirRar, rel), 'utf8') : ''));
    assert.equal(found.format, 'curseforge');
    A7.cleanupExtractDir(dirRar);
    assert.equal(fs.existsSync(dirRar), false, 'rar 临时目录应被清理');

    // ③ 损坏的 .7z / .rar 给出友好中文错误
    const bad7z = path.join(work, 'bad.7z');
    fs.writeFileSync(bad7z, '7z\u00bc\u00af\u0027\u001c this is not really an archive');
    await assert.rejects(() => A7.extractArchive(bad7z), /压缩包无法解压/);
    const badRar = path.join(work, 'bad.rar');
    fs.writeFileSync(badRar, 'Rar!\u001a\u0007\u0000broken');
    await assert.rejects(() => A7.extractArchive(badRar), /压缩包无法解压/);

    // ④ 加密 7z（带内容密码）：7z-wasm 创建夹具，用空密码解压应提示已加密而不是卡住等待输入
    fs.writeFileSync(path.join(work, 'secret.txt'), 'top secret');
    const sz = await SevenZip({ print: () => {}, printErr: () => {}, stdin: () => null });
    sz.FS.mkdir('/w2');
    sz.FS.mount(sz.NODEFS, { root: work }, '/w2');
    sz.FS.chdir('/w2');
    sz.callMain(['a', '-t7z', '-psecret', 'enc.7z', 'secret.txt']);
    await assert.rejects(() => A7.extractArchive(path.join(work, 'enc.7z')), /已加密/);

    // ⑤ importPack 端到端：准备假已安装版本与版本清单缓存（离线不访问网络）
    const gameDir = path.join(tmpRoot, 'pack-e2e-game');
    writeFakeInstalled(gameDir, '1.20.1');
    const cacheDir = path.join(tmpRoot, '.spruce', 'cache');
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(path.join(cacheDir, 'version_manifest_v2.json'), JSON.stringify({ latest: { release: '1.20.1' }, versions: [{ id: '1.20.1', type: 'release' }] }));
    const prevCfg = Store.getConfig();
    Store.setConfig({ gameDir, versionIsolation: true });
    try {
      const packStage = path.join(work, 'pack7z');
      fs.mkdirSync(path.join(packStage, 'overrides', 'config'), { recursive: true });
      fs.writeFileSync(path.join(packStage, 'manifest.json'), JSON.stringify({ name: '压缩包整合包7z', minecraft: { version: '1.20.1', modLoaders: [] }, files: [], overrides: 'overrides' }));
      fs.writeFileSync(path.join(packStage, 'overrides', 'config', '七z配置.txt'), 'from-7z');
      await build7z(work, 'pack7z', ['manifest.json', 'overrides'], '测试包.7z');
      const packProgress = [];
      const res7z = await Drop.importPack(path.join(work, '测试包.7z'), { onProgress: (p) => packProgress.push({ percent: p.percent, message: p.message }) });
      assert.equal(res7z.kind, 'pack');
      assert.equal(res7z.format, 'curseforge');
      assert.equal(res7z.name, '压缩包整合包7z');
      assert.equal(res7z.gameVersion, '1.20.1');
      assert.equal(res7z.overrides, 1);
      assert.ok(res7z.versionId, '应创建独立实例');
      const inst7z = P.versionGameDir(Store.getConfig(), res7z.versionId);
      assert.equal(fs.readFileSync(path.join(inst7z, 'config', '七z配置.txt'), 'utf8'), 'from-7z');
      assert.ok(packProgress.length >= 2, '应上报解压/导入进度');
      assert.equal(packProgress[packProgress.length - 1].percent, 100);
      for (let i = 1; i < packProgress.length; i += 1) assert.ok(packProgress[i].percent >= packProgress[i - 1].percent, `进度不应回退：${JSON.stringify(packProgress)}`);
      assert.ok(packProgress.some((p) => /正在解压 测试包\.7z/.test(String(p.message || ''))), '解压阶段消息应包含文件名');

      // ⑥ importPack .rar（手写 RAR4 夹具）
      const rarPack = path.join(work, '整合包二.rar');
      fs.writeFileSync(rarPack, makeRar4([
        { name: 'manifest.json', data: JSON.stringify({ name: '压缩包整合包rar', minecraft: { version: '1.20.1', modLoaders: [] }, files: [], overrides: 'overrides' }) },
        { name: 'overrides/config/rar-config.txt', data: 'from-rar' },
      ]));
      const resRar = await Drop.importPack(rarPack);
      assert.equal(resRar.format, 'curseforge');
      assert.equal(resRar.name, '压缩包整合包rar');
      assert.equal(resRar.overrides, 1);
      assert.notEqual(resRar.versionId, res7z.versionId);
      const instRar = P.versionGameDir(Store.getConfig(), resRar.versionId);
      assert.equal(fs.readFileSync(path.join(instRar, 'config', 'rar-config.txt'), 'utf8'), 'from-rar');

      // ⑦ 不是整合包的 .rar：解压成功但识别失败，给出明确错误
      const notPack = path.join(work, '随便什么.rar');
      fs.writeFileSync(notPack, makeRar4([{ name: 'readme.txt', data: 'hello' }]));
      await assert.rejects(() => Drop.importPack(notPack), /无法识别的整合包结构/);
    } finally {
      Store.setConfig({ gameDir: prevCfg.gameDir, versionIsolation: prevCfg.versionIsolation });
    }

    // ⑧ 所有成功/失败的解压都不应在系统临时目录留下 spruce-pack-* 残留
    for (const n of tempPackDirs()) assert.equal(before.has(n), true, `临时目录未清理：${n}`);
  });
});

// ---------------- 启动器自动更新（GitHub Releases） ----------------
group('导出整合包（PackExport）', () => {
  test('mrpack / zip 元数据字段与加载器依赖正确', () => {
    const idx = PackExport.buildMrpackIndex({ name: '测试包', versionId: '1.2.0', gameVersion: '1.21.11', loader: 'fabric', loaderVersion: '0.20.1' });
    assert.equal(idx.formatVersion, 1);
    assert.equal(idx.game, 'minecraft');
    assert.equal(idx.versionId, '1.2.0');
    assert.equal(idx.name, '测试包');
    assert.deepEqual(idx.files, []);
    assert.deepEqual(idx.dependencies, { minecraft: '1.21.11', 'fabric-loader': '0.20.1' });
    assert.deepEqual(PackExport.loaderDependencies('forge', '1.20.1', '1.20.1-47.4.22'), { minecraft: '1.20.1', forge: '47.4.22' });
    assert.deepEqual(PackExport.loaderDependencies('neoforge', '1.21.1', '21.1.72'), { minecraft: '1.21.1', neoforge: '21.1.72' });
    assert.deepEqual(PackExport.loaderDependencies('quilt', '1.21.1', '0.27.1'), { minecraft: '1.21.1', 'quilt-loader': '0.27.1' });
    assert.deepEqual(PackExport.loaderDependencies('vanilla', '1.21.11', ''), { minecraft: '1.21.11' });
    const meta = PackExport.buildSprucePackMeta({ name: '通用包', versionId: '1.0.0', gameVersion: '1.20.1', loader: 'forge', loaderVersion: '1.20.1-47.4.22' });
    assert.equal(meta.format, 'spruce-pack');
    assert.equal(meta.loader, 'forge');
    assert.equal(meta.loaderVersion, '47.4.22');
    assert.equal(meta.gameVersion, '1.20.1');
  });

  test('文件名清洗与版本号兜底', () => {
    assert.equal(PackExport.sanitizeFileName('  a<b>c:d/e\\f?  '), 'a-b-c-d-e-f-');
    assert.equal(PackExport.sanitizeFileName('...'), '整合包');
    assert.equal(PackExport.sanitizeFileName('   '), '整合包');
    assert.equal(PackExport.normalizePackVersion(''), '1.0.0');
    assert.equal(PackExport.normalizePackVersion(' 2.0.1 '), '2.0.1');
  });

  test('导出 .mrpack / .zip 的文件内容、体积与格式识别', async () => {
    const root = fs.mkdtempSync(path.join(tmpRoot, 'packexp-'));
    const cfgRef = Store.getConfig();
    const prevGameDir = cfgRef.gameDir;
    const prevIso = cfgRef.versionIsolation;
    allowAdmZip = true;
    try {
      cfgRef.gameDir = root;
      cfgRef.versionIsolation = true;
      const id = 'Fabric-1.20.1';
      const vdir = path.join(root, 'versions', id);
      fs.mkdirSync(path.join(vdir, 'mods'), { recursive: true });
      fs.mkdirSync(path.join(vdir, 'config'), { recursive: true });
      fs.mkdirSync(path.join(vdir, 'defaultconfigs'), { recursive: true });
      fs.mkdirSync(path.join(vdir, 'scripts'), { recursive: true });
      fs.mkdirSync(path.join(vdir, 'kubejs'), { recursive: true });
      fs.mkdirSync(path.join(vdir, 'resourcepacks'), { recursive: true });
      fs.mkdirSync(path.join(vdir, 'shaderpacks'), { recursive: true });
      fs.mkdirSync(path.join(vdir, 'saves', 'world1'), { recursive: true });
      fs.mkdirSync(path.join(vdir, 'logs'), { recursive: true });
      fs.mkdirSync(path.join(vdir, 'crash-reports'), { recursive: true });
      fs.writeFileSync(path.join(vdir, id + '.json'), JSON.stringify({ id, inheritsFrom: '1.20.1', mainClass: 'net.fabricmc.loader.impl.launch.knot.KnotClient', libraries: [{ name: 'net.fabricmc:fabric-loader:0.15.11' }] }));
      fs.writeFileSync(path.join(vdir, id + '.jar'), 'fake-jar');
      fs.writeFileSync(path.join(vdir, 'mods', 'a.jar'), 'mod-a');
      fs.writeFileSync(path.join(vdir, 'mods', 'b.jar'), 'mod-b');
      fs.writeFileSync(path.join(vdir, 'config', 'app.toml'), 'k=v');
      fs.writeFileSync(path.join(vdir, 'defaultconfigs', 'd.toml'), 'd=1');
      fs.writeFileSync(path.join(vdir, 'scripts', 's.zs'), 'print(1)');
      fs.writeFileSync(path.join(vdir, 'kubejs', 'x.js'), '//k');
      fs.writeFileSync(path.join(vdir, 'options.txt'), 'lang:zh_cn');
      fs.writeFileSync(path.join(vdir, 'resourcepacks', 'pack.zip'), 'rp');
      fs.writeFileSync(path.join(vdir, 'shaderpacks', 's.zip'), 'sp');
      fs.writeFileSync(path.join(vdir, 'saves', 'world1', 'level.dat'), 'nbt');
      fs.writeFileSync(path.join(vdir, 'logs', 'latest.log'), 'secret-log');
      fs.writeFileSync(path.join(vdir, 'crash-reports', 'crash.txt'), 'crash');
      const info = PackExport.info(id);
      assert.equal(info.gameVersion, '1.20.1');
      assert.equal(info.loader, 'fabric');
      assert.equal(info.loaderVersion, '0.15.11');
      assert.equal(info.modsCount, 2);
      assert.equal(info.savesCount, 1);
      assert.equal(info.resourcePacksCount, 1);

      const out1 = path.join(root, 'out', 'my-pack-1.0.0.mrpack');
      const r1 = await PackExport.exportPack(id, { name: '我的整合包', version: '1.0.0', outputPath: out1, includeSaves: true, includeResourcepacks: true }, {});
      assert.ok(fs.existsSync(r1.path));
      assert.equal(r1.format, 'mrpack');
      assert.equal(r1.files, 10);
      assert.ok(r1.bytes > 0);
      const zip1 = new RealAdmZip(r1.path);
      const names1 = zip1.getEntries().map((e) => e.entryName);
      assert.ok(names1.includes('modrinth.index.json'));
      assert.ok(names1.includes('overrides/mods/a.jar'));
      assert.ok(names1.includes('overrides/config/app.toml'));
      assert.ok(names1.includes('overrides/defaultconfigs/d.toml'));
      assert.ok(names1.includes('overrides/scripts/s.zs'));
      assert.ok(names1.includes('overrides/kubejs/x.js'));
      assert.ok(names1.includes('overrides/options.txt'));
      assert.ok(names1.includes('overrides/resourcepacks/pack.zip'));
      assert.ok(names1.includes('overrides/shaderpacks/s.zip'));
      assert.ok(names1.includes('overrides/saves/world1/level.dat'));
      assert.ok(!names1.some((n) => n.includes('logs/') || n.includes('crash-reports/')));
      const idx = JSON.parse(zip1.readAsText('modrinth.index.json'));
      assert.equal(idx.name, '我的整合包');
      assert.equal(idx.versionId, '1.0.0');
      assert.deepEqual(idx.dependencies, { minecraft: '1.20.1', 'fabric-loader': '0.15.11' });

      const out2 = path.join(root, 'out', 'no-saves.mrpack');
      const r2 = await PackExport.exportPack(id, { outputPath: out2, includeResourcepacks: false }, {});
      const names2 = new RealAdmZip(r2.path).getEntries().map((e) => e.entryName);
      assert.ok(!names2.some((n) => n.startsWith('overrides/saves/') || n.startsWith('overrides/resourcepacks/') || n.startsWith('overrides/shaderpacks/')));
      assert.ok(names2.includes('overrides/mods/a.jar'));
      assert.equal(r2.name, id);

      const out3 = path.join(root, 'out', 'spruce.zip');
      const r3 = await PackExport.exportPack(id, { name: '通用包', version: '2.0.0', format: 'zip', outputPath: out3 }, {});
      assert.equal(r3.format, 'zip');
      const zip3 = new RealAdmZip(r3.path);
      const names3 = zip3.getEntries().map((e) => e.entryName);
      assert.ok(names3.includes('spruce-pack.json'));
      assert.ok(names3.includes('mods/a.jar'));
      assert.ok(!names3.some((n) => n.startsWith('overrides/')));
      const pm = JSON.parse(zip3.readAsText('spruce-pack.json'));
      assert.equal(pm.gameVersion, '1.20.1');
      assert.equal(pm.loader, 'fabric');
      assert.equal(pm.loaderVersion, '0.15.11');
      const Drop = require(path.join(ROOT, 'src/main/lib/dropimport'));
      const found = Drop.findPackFormat(names3, (rel) => (rel === 'spruce-pack.json' ? zip3.readAsText(rel) : ''));
      assert.equal(found.format, 'spruce-pack');
    } finally {
      cfgRef.gameDir = prevGameDir;
      cfgRef.versionIsolation = prevIso;
      allowAdmZip = false;
    }
  });
});

group('一键开服（server 纯函数与启动文件识别）', () => {
  test('支持的加载器与配置校验', () => {
    assert.equal(Srv.isSupportedLoader('vanilla'), true);
    assert.equal(Srv.isSupportedLoader('fabric'), true);
    assert.equal(Srv.isSupportedLoader('quilt'), true);
    assert.equal(Srv.isSupportedLoader('forge'), true);
    assert.equal(Srv.isSupportedLoader('neoforge'), true);
    assert.equal(Srv.isSupportedLoader('optifine'), false);
    assert.equal(Srv.isSupportedLoader('liteloader'), false);
    assert.equal(Srv.isSupportedLoader('cleanroom'), false);
    const conf = Srv.validateConfig({ port: '25565', memoryMb: 2048, onlineMode: false, motd: ' 我的服务器 ', acceptEula: true });
    assert.deepEqual(conf, { port: 25565, memoryMb: 2048, onlineMode: false, motd: '我的服务器' });
    assert.throws(() => Srv.validateConfig({ port: 0, memoryMb: 2048, acceptEula: true }), /端口/);
    assert.throws(() => Srv.validateConfig({ port: 25565, memoryMb: 128, acceptEula: true }), /内存/);
    assert.throws(() => Srv.validateConfig({ port: 25565, memoryMb: 2048 }), /EULA/);
    assert.equal(Srv.validateConfig({ port: 25565, memoryMb: 1024, acceptEula: true }).onlineMode, true);
  });

  test('server.properties 合并：更新指定键且保留其他配置', () => {
    const base = '#Minecraft server properties\nlevel-name=myworld\nserver-port=25565\nmotd=old\nonline-mode=true\nview-distance=10\n';
    const out = Srv.buildServerProperties(base, { port: 25566, onlineMode: false, motd: '新名字' });
    assert.match(out, /level-name=myworld/);
    assert.match(out, /view-distance=10/);
    assert.match(out, /server-port=25566/);
    assert.match(out, /motd=新名字/);
    assert.match(out, /online-mode=false/);
    assert.equal((out.match(/server-port=/g) || []).length, 1);
    assert.equal((out.match(/motd=/g) || []).length, 1);
    const fresh = Srv.buildServerProperties('', { port: 25570, onlineMode: true, motd: 'A\nB' });
    assert.match(fresh, /server-port=25570/);
    assert.match(fresh, /online-mode=true/);
    assert.match(fresh, /motd=A B/);
    assert.equal(Srv.safeDirName('1.20.1-Fabric 0.15.11'), '1.20.1-Fabric 0.15.11');
    assert.equal(Srv.safeDirName('a/b:c'), 'a-b-c');
  });

  test('resolveLaunchSpec：原版 / Fabric / Quilt / Forge / NeoForge 启动文件识别', () => {
    const root = fs.mkdtempSync(path.join(tmpRoot, 'srv-'));
    const mk = (rel, content = 'x') => { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, content); };
    assert.equal(Srv.resolveLaunchSpec(path.join(root, 'empty'), 'vanilla'), null);
    mk('v/server.jar');
    assert.deepEqual(Srv.resolveLaunchSpec(path.join(root, 'v'), 'vanilla'), { type: 'jar', jar: 'server.jar' });
    mk('f/fabric-server-launch.jar');
    assert.deepEqual(Srv.resolveLaunchSpec(path.join(root, 'f'), 'fabric'), { type: 'jar', jar: 'fabric-server-launch.jar' });
    mk('q/quilt-server-launch.jar');
    assert.deepEqual(Srv.resolveLaunchSpec(path.join(root, 'q'), 'quilt'), { type: 'jar', jar: 'quilt-server-launch.jar' });
    mk('forge/libraries/net/minecraftforge/forge/1.20.1-47.4.22/win_args.txt');
    mk('forge/libraries/net/minecraftforge/forge/1.20.1-47.4.22/unix_args.txt');
    const sf = Srv.resolveLaunchSpec(path.join(root, 'forge'), 'forge');
    assert.equal(sf.type, 'args');
    assert.match(sf.file, /libraries\/net\/minecraftforge\/forge\/1\.20\.1-47\.4\.22\/(win|unix)_args\.txt$/);
    mk('neo/libraries/net/neoforged/neoforge/21.1.72/win_args.txt');
    mk('neo/libraries/net/neoforged/neoforge/21.1.72/unix_args.txt');
    const sn = Srv.resolveLaunchSpec(path.join(root, 'neo'), 'neoforge');
    assert.equal(sn.type, 'args');
    assert.match(sn.file, /libraries\/net\/neoforged\/neoforge\/21\.1\.72\/(win|unix)_args\.txt$/);
    mk('old/forge-1.12.2-14.23.5.2847.jar');
    mk('old/forge-1.12.2-14.23.5.2847-installer.jar');
    assert.deepEqual(Srv.resolveLaunchSpec(path.join(root, 'old'), 'forge'), { type: 'jar', jar: 'forge-1.12.2-14.23.5.2847.jar' });
    const args = Srv.launchArgsFor({ type: 'jar', jar: 'server.jar' }, 2048);
    assert.ok(args.includes('-Xmx2048M'));
    assert.ok(args.includes('-jar') && args.includes('server.jar') && args.includes('nogui'));
    const args2 = Srv.launchArgsFor({ type: 'args', file: 'libraries/x/win_args.txt' }, 4096);
    assert.ok(args2.includes('-Xmx4096M'));
    assert.ok(args2.includes('@libraries/x/win_args.txt') && args2.includes('nogui'));
  });

  test('未运行的服务端停止 / 发送指令给出正确结果', async () => {
    const root = fs.mkdtempSync(path.join(tmpRoot, 'srv-stop-'));
    const r = await Srv.stopServer({ dir: root });
    assert.equal(r.ok, true);
    assert.equal(r.running, false);
    assert.throws(() => Srv.sendCommand({ dir: root, command: 'list' }), /未在运行/);
  });
});

group('自动更新（GitHub Releases 版本比较与资源选择）', () => {
  const SU = require(path.join(ROOT, 'src', 'main', 'lib', 'selfupdate'));
  test('BETA 版本号比较支持跨位数与 v 前缀', () => {
    assert.equal(SU.compareVersions('BETA1.8', 'BETA1.7'), 1);
    assert.equal(SU.compareVersions('BETA1.10', 'BETA1.9'), 1);
    assert.equal(SU.compareVersions('vBETA1.7', 'BETA1.7'), 0);
    assert.equal(SU.compareVersions('v1.7.0', 'BETA1.7'), 0);
    assert.equal(SU.compareVersions('BETA1.7', 'BETA1.7.1'), -1);
    assert.equal(SU.compareVersions('2.0.0', 'BETA1.99'), 1);
  });
  test('pickRelease 跳过草稿并兼容 Pre-release', () => {
    const rel = SU.pickRelease([
      { tag_name: 'BETA1.9', draft: true },
      { tag_name: 'BETA1.8', draft: false, prerelease: true },
      { tag_name: 'BETA1.7', draft: false, prerelease: false },
    ]);
    assert.equal(rel.tag_name, 'BETA1.8');
    assert.equal(SU.pickRelease([{ tag_name: 'BETA1.9', draft: true }]), null);
    assert.equal(SU.pickRelease([]), null);
  });
  test('pickAsset 按平台与架构挑选安装包及校验文件', () => {
    const rel = {
      assets: [
        { name: 'SHA256SUMS.txt', size: 200, browser_download_url: 'https://x/sha' },
        { name: '云杉启动器-BETA1.8-安装程序.exe', size: 1000, browser_download_url: 'https://x/win' },
        { name: 'spruce-launcher-BETA1.8-macos-arm64.tar.gz', size: 2000, browser_download_url: 'https://x/maca' },
        { name: 'spruce-launcher-BETA1.8-macos-x64.tar.gz', size: 2100, browser_download_url: 'https://x/macx' },
      ],
    };
    const w = SU.pickAsset(rel, 'win32', 'x64');
    assert.equal(w.name, '云杉启动器-BETA1.8-安装程序.exe');
    assert.equal(w.sha256Url, 'https://x/sha');
    const ma = SU.pickAsset(rel, 'darwin', 'arm64');
    assert.equal(ma.name, 'spruce-launcher-BETA1.8-macos-arm64.tar.gz');
    const mx = SU.pickAsset(rel, 'darwin', 'x64');
    assert.equal(mx.name, 'spruce-launcher-BETA1.8-macos-x64.tar.gz');
    assert.equal(SU.pickAsset({ assets: [{ name: 'a.zip' }] }, 'win32', 'x64'), null);
  });
  test('parseSha256Text 支持 sha256sum 双列格式并按文件名匹配', () => {
    const h1 = 'a'.repeat(64);
    const h2 = 'b'.repeat(64);
    const txt = `${h1}  other.exe\n${h2} *云杉启动器-BETA1.8-安装程序.exe\n`;
    assert.equal(SU.parseSha256Text(txt, '云杉启动器-BETA1.8-安装程序.exe'), h2);
    assert.equal(SU.parseSha256Text(h1, '任意'), h1);
    assert.equal(SU.parseSha256Text('not a hash', 'x'), '');
  });
  test('更新下载默认镜像优先并保留官方直连兜底；自定义 updateProxy 时优先自定义前缀', () => {
    const Store = require(path.join(ROOT, 'src', 'main', 'lib', 'store'));
    const url = 'https://github.com/FunnyBoxCute/SpruceLauncher/releases/download/v1.0.3/SpruceLauncher-1.0.3-Setup.exe';
    const prev = Store.getConfig().updateProxy;
    Store.setConfig({ updateProxy: '' });
    const def = SU.updateCandidates(url);
    assert.ok(Array.isArray(SU.DEFAULT_MIRRORS) && SU.DEFAULT_MIRRORS.length >= 3);
    assert.equal(def[0], `${SU.DEFAULT_MIRRORS[0]}${url}`);
    assert.equal(def.length, SU.DEFAULT_MIRRORS.length + 1);
    assert.equal(def[def.length - 1], url);
    assert.ok(def.every((u, i) => (i === def.length - 1 ? u === url : u.endsWith(url) && /^https:\/\//.test(u))));
    Store.setConfig({ updateProxy: 'https://mirror.example/' });
    const custom = SU.updateCandidates(url);
    assert.equal(custom[0], 'https://mirror.example/' + url);
    assert.equal(custom[custom.length - 1], url);
    Store.setConfig({ updateProxy: 'https://mirror.example' });
    assert.equal(SU.updateCandidates(url)[0], 'https://mirror.example/' + url);
    assert.deepEqual(SU.updateCandidates('https://example.com/a.exe'), ['https://example.com/a.exe']);
    Store.setConfig({ updateProxy: prev });
  });
  test('Windows 更新助手批处理：纯 ASCII，内置等待退出 / 静默安装 / 版本校验 / 重新拉起 / 结果文件', () => {
    const cmd = SU.buildWinApplyCmd();
    assert.ok(/^[\x00-\x7f]+$/.test(cmd), '批处理必须是纯 ASCII（避免中文 Windows 代码页乱码）');
    assert.ok(!/tasklist/i.test(cmd), '不再用 tasklist 轮询进程（隐藏控制台下 tasklist 会挂起）');
    assert.ok(cmd.includes('/FORCECLOSEAPPLICATIONS'), '依靠安装包的 /FORCECLOSEAPPLICATIONS 关闭仍在运行的旧启动器');
    assert.ok(cmd.includes('call :sleep') && cmd.includes('ping -n'), '用 ping 做固定等待，不依赖外部进程检测');
    assert.ok(cmd.includes('/VERYSILENT') && cmd.includes('/SUPPRESSMSGBOXES') && cmd.includes('/DIR="%DIR%"'));
    assert.ok(cmd.includes('started.flag') && cmd.includes('selfupdate-result.txt') && cmd.includes('cancel.flag'));
    assert.ok(cmd.includes('resources\\app\\package.json'), '应校验安装后的 package.json 版本');
    assert.ok(cmd.includes('findstr /R /C:"\\"version\\"[ ]*:[ ]*\\"%EXPECT%\\""'), '版本校验必须精确匹配 package.json 的 version 字段值');
    assert.ok(!cmd.includes('findstr /C:"%EXPECT%"'), '不能只用子串匹配版本号（依赖项 "7z-wasm": "^1.2.0" 会误命中导致跳过安装）');
    assert.ok(cmd.includes('explorer.exe'), '应通过 explorer 以普通权限重新拉起启动器');
    assert.ok(cmd.includes('start "" /wait "%INST%"'), '由安装包自己弹 UAC（start 使用 ShellExecute）');
    assert.ok(!/wscript|powershell|\.vbs/i.test(cmd), '不再依赖 VBS / PowerShell 提权');
  });
  test('Windows 更新助手以 detached 方式启动（不会随启动器 app.exit 被终结）', () => {
    const src = fs.readFileSync(path.join(ROOT, 'src', 'main', 'lib', 'selfupdate.js'), 'utf8');
    const body = src.slice(src.indexOf('function launchWinHelper'), src.indexOf('function waitForPath'));
    assert.ok(body.includes('detached: true'), 'launchWinHelper 必须 detached 启动 cmd 助手');
  });
  test('检查更新的网络错误会翻译成可读中文提示', () => {
    assert.ok(SU.describeCheckError(new Error('fetch failed')).includes('无法连接 GitHub'));
    assert.ok(SU.describeCheckError(new Error('This operation was aborted')).includes('无法连接 GitHub'));
    assert.ok(SU.describeCheckError(Object.assign(new Error('x'), { status: 403 })).includes('403'));
    assert.ok(SU.describeCheckError(Object.assign(new Error('x'), { status: 404 })).includes('仓库不存在'));
    assert.equal(SU.describeCheckError(new Error('GitHub API HTTP 500')), 'GitHub API HTTP 500');
  });
  test('Windows 更新助手命令行：/d /s /c 外层引号 + 每个参数独立引号（兼容空格 / 中文路径）', () => {
    const line = SU.buildWinHelperCommand('C:\\Users\\a b\\spruce-su-x\\apply.cmd', ['C:\\x y\\Setup.exe', 'C:\\Program Files\\Spruce Launcher']);
    assert.equal(line, '/d /s /c ""C:\\Users\\a b\\spruce-su-x\\apply.cmd" "C:\\x y\\Setup.exe" "C:\\Program Files\\Spruce Launcher""');
    const uni = SU.buildWinHelperCommand('C:\\Users\\张三\\Temp\\apply.cmd', []);
    assert.equal(uni, '/d /s /c ""C:\\Users\\张三\\Temp\\apply.cmd""');
  });
  test('上次自动更新失败的结果会提示用户，成功 / 过期 / 空结果不提示', () => {
    assert.equal(SU.noticeFromResult('fail', 1000), SU.UPDATE_NOTICE_FAIL);
    assert.ok(SU.noticeFromResult('fail\n', 1000).includes('上次自动更新没有完成'));
    assert.equal(SU.noticeFromResult('ok', 1000), '');
    assert.equal(SU.noticeFromResult('', 1000), '');
    assert.equal(SU.noticeFromResult('fail', 8 * 24 * 60 * 60 * 1000), '');
  });
});

// ---------------- 启动前 Java 版本匹配 ----------------
group('启动前 Java 版本匹配（选错 Java 时触发提示）', () => {
  const L = require(path.join(ROOT, 'src', 'main', 'lib', 'launch'));
  test('要求 Java 8 时接受 Java 8 或 Java 7，更高版本仍不匹配', () => {
    assert.equal(L.javaSatisfies(8, 8), true);
    assert.equal(L.javaSatisfies(7, 8), true);
    assert.equal(L.javaSatisfies(17, 8), false);
    assert.equal(L.javaSatisfies(21, 8), false);
  });
  test('较新版本允许 >= 要求的更高版本，低了则判定不匹配', () => {
    assert.equal(L.javaSatisfies(17, 17), true);
    assert.equal(L.javaSatisfies(21, 17), true);
    assert.equal(L.javaSatisfies(17, 21), false);
    assert.equal(L.javaSatisfies(25, 25), true);
    assert.equal(L.javaSatisfies(25, 21), true);
    assert.equal(L.javaSatisfies(17, 25), false);
  });
  test('chooseJava 精确匹配优先，否则取满足要求的最低版本', () => {
    const J = require(path.join(ROOT, 'src', 'main', 'lib', 'java'));
    const list = [{ major: 25, path: 'a' }, { major: 17, path: 'b' }, { major: 21, path: 'c' }, { major: 8, path: 'd' }];
    assert.equal(J.chooseJava(list, 17).path, 'b');
    assert.equal(J.chooseJava(list, 21).path, 'c');
    assert.equal(J.chooseJava(list, 22).path, 'a'); // 无 22 → 向上取 25
    assert.equal(J.chooseJava(list, 8).path, 'd'); // Java 8 优先
    assert.equal(J.chooseJava([{ major: 8, path: 'd' }, { major: 7, path: 'g' }], 8).path, 'd'); // 8 与 7 共存时优先 Java 8
    assert.equal(J.chooseJava([{ major: 7, path: 'g' }], 8).path, 'g'); // 没有 Java 8 时接受 Java 7（不强制只用 Java 8）
    assert.equal(J.chooseJava([{ major: 17 }], 8), null); // 不能用更高版本替代
    assert.equal(J.chooseJava([], 17), null);
  });
});

// ---------------- 游戏默认选项（语言 / 垂直同步） ----------------
group('游戏默认选项：语言代码与版本号识别', () => {
  const Prefs = require(path.join(ROOT, 'src', 'main', 'lib', 'gameprefs'));
  test('新版版本号 26.x 不会被误判为 1.x 旧版', () => {
    assert.equal(Prefs.isLegacyLang('26.1.2'), false);
    assert.equal(Prefs.isLegacyLang('26.1.2-Fabric 0.19.5'), false);
    assert.equal(Prefs.isLegacyLang('26.3-NeoForge_26.3.0.119'), false);
    assert.equal(Prefs.isLegacyLang('1.11.2'), false);
    assert.equal(Prefs.isLegacyLang('1.12.2-Forge_14.23.5.2847-OptiFine_G5'), false);
    assert.equal(Prefs.isLegacyLang('1.20.1'), false);
  });
  test('1.10 及更早（含 b1.7.3）仍使用旧语言代码', () => {
    assert.equal(Prefs.isLegacyLang('1.10.2'), true);
    assert.equal(Prefs.isLegacyLang('1.7.10'), true);
    assert.equal(Prefs.isLegacyLang('b1.7.3'), true);
    assert.equal(Prefs.isLegacyLang('1.0'), true);
  });
  test('26.1.2 的 options.txt 会把 zh_CN 纠正为小写 zh_cn', () => {
    const dir = fs.mkdtempSync(path.join(tmpRoot, 'lang-'));
    const f = path.join(dir, 'options.txt');
    fs.writeFileSync(f, 'version:4790\r\nlang:zh_CN\r\nenableVsync:true\r\n', 'utf8');
    Prefs.applyDefaultOptions(dir, '26.1.2');
    const lines = fs.readFileSync(f, 'utf8').split(/\r?\n/);
    assert.ok(lines.includes('lang:zh_cn'), `应改为 zh_cn，实际：${JSON.stringify(lines)}`);
    assert.ok(!lines.some((l) => l.includes('zh_CN')), '不应残留 zh_CN');
    assert.ok(lines.includes('enableVsync:true'), '已存在 enableVsync 时不应强制改动');
  });
  test('1.7.10 写入大写 zh_CN，并在首次接管时关闭垂直同步', () => {
    const dir = fs.mkdtempSync(path.join(tmpRoot, 'lang-old-'));
    const f = path.join(dir, 'options.txt');
    fs.writeFileSync(f, 'version:1343\r\nenableVsync:true\r\n', 'utf8');
    Prefs.applyDefaultOptions(dir, '1.7.10', { force: true });
    const lines = fs.readFileSync(f, 'utf8').split(/\r?\n/);
    assert.ok(lines.includes('lang:zh_CN'));
    assert.ok(lines.includes('enableVsync:false'));
  });
});

// ---------------- Beta模式（1.7 之前版本兼容） ----------------
group('Beta模式：1.7 之前版本识别与旧版资源展开', () => {
  const Legacy = require(path.join(ROOT, 'src', 'main', 'lib', 'legacy'));
  test('isLegacyVersion 识别 Beta / Alpha / Infdev / Classic / 1.0–1.6.4 / 旧快照', () => {
    for (const id of ['b1.7.3', 'b1.8.1', 'b1.0', 'a1.2.6', 'a1.0.4', 'inf-20100618', 'Infdev 20100313', 'Indev 20100223', 'c0.30_01c', 'rd-132211', '1.0', '1.5.2', '1.6.4', '13w36a', '12w50a']) {
      assert.equal(Legacy.isLegacyVersion(id), true, `${id} 应视为 1.7 之前版本`);
    }
    assert.equal(Legacy.isLegacyVersion('b1.7.3', { type: 'old_beta' }), true);
    assert.equal(Legacy.isLegacyVersion('我的旧版', { _releaseTime: '2011-06-30T00:00:00+00:00' }), true);
    assert.equal(Legacy.isLegacyVersion('我的旧版2', { _spruceBaseVersion: '1.6.4' }), true);
    assert.equal(Legacy.isLegacyVersion('我的整合', { inheritsFrom: 'b1.7.3' }), true);
  });
  test('isLegacyVersion 不误判 1.7 及以后版本', () => {
    for (const id of ['1.7.2', '1.7.10', '1.7.10-Forge10.13.4.1614', '1.8.9', '1.12.2', '1.16.5', '1.20.1', '1.21.11-Fabric', '26.1.2', "26.1.2 O'the back", '26.3-NeoForge_26.3.0.119', '13w37a', '14w02a', '23w31a']) {
      assert.equal(Legacy.isLegacyVersion(id), false, `${id} 不应视为 1.7 之前版本`);
    }
    assert.equal(Legacy.isLegacyVersion('1.20.1', { _releaseTime: '2023-06-12T13:25:51+00:00' }), false);
    assert.equal(Legacy.isLegacyVersion('我的现代整合'), false);
  });
  test('inferLegacyIndexId 为缺少资源索引的第三方档案选择 pre-1.6 / legacy', () => {
    assert.equal(Legacy.inferLegacyIndexId('b1.7.3', {}), 'pre-1.6');
    assert.equal(Legacy.inferLegacyIndexId('a1.2.6', {}), 'pre-1.6');
    assert.equal(Legacy.inferLegacyIndexId('1.5.2', {}), 'pre-1.6');
    assert.equal(Legacy.inferLegacyIndexId('1.6.4', {}), 'legacy');
    assert.equal(Legacy.inferLegacyIndexId('1.6.2', {}), 'legacy');
    assert.equal(Legacy.inferLegacyIndexId('13w23b', {}), 'pre-1.6');
    assert.equal(Legacy.inferLegacyIndexId('13w24a', {}), 'legacy');
    assert.equal(Legacy.inferLegacyIndexId('我的旧版', { _releaseTime: '2012-03-01T00:00:00+00:00' }), 'pre-1.6');
    assert.equal(Legacy.inferLegacyIndexId('我的旧版', { releaseTime: '2013-09-19T00:00:00+00:00' }), 'legacy');
    assert.equal(Legacy.inferLegacyIndexId('我的远古版', {}), 'pre-1.6');
  });
  test('节日彩蛋注册表（festivals.js）：4 月 1 日标题与实验性卡片文案，可扩展贴图', () => {
    require(path.join(ROOT, 'src', 'renderer', 'js', 'festivals.js'));
    const F = globalThis.SpruceFestivals;
    assert.ok(F && Array.isArray(F.list) && F.list.length >= 1);
    const apr = F.getActive(new Date(2027, 3, 1));
    assert.ok(apr && apr.id === 'april-fools');
    assert.equal(apr.brandTitle, '器动启衫云');
    assert.equal(apr.experimentalTitle, '惊喜！');
    assert.equal(F.getActive(new Date(2027, 3, 2)), null);
    assert.equal(F.getActive(new Date(2027, 2, 31)), null);
    // 贴图钩子：images.titlebarIcon / images.experimentalCard 可为未来节日提供
    assert.equal(typeof F.getImages, 'function');
  });
  test('Beta模式 标题：每次打开随机一个且不加空格', () => {
    const src = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'js', 'app.js'), 'utf8');
    for (const t of ['云杉启动器Beta！', '云杉启动器Infdev！', '云杉启动器Indev！', '云杉启动器Alpha！']) {
      assert.ok(src.includes(`'${t}'`), `缺少标题 ${t}`);
    }
    assert.ok(!/云杉启动器 (?:Beta|Infdev|Indev|Alpha)！/.test(src), '标题中不应含空格');
    assert.ok(!/setInterval\s*\(\s*\(\)\s*=>\s*\{[\s\S]{0,200}betaTitlePick/.test(src), '标题不应定时轮换');
  });
  test('materializeTree 把图标与声音从 objects 展开成旧版目录，且阻止路径穿越', () => {
    const root = fs.mkdtempSync(path.join(tmpRoot, 'beta-'));
    const objects = path.join(root, 'assets', 'objects');
    const h1 = 'a'.repeat(40);
    const h2 = 'b'.repeat(40);
    const h3 = 'c'.repeat(40);
    const mk = (hash) => {
      const p = path.join(objects, hash.slice(0, 2), hash);
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, `obj-${hash}`);
    };
    mk(h1); mk(h2); mk(h3);
    const index = {
      objects: {
        'icons/icon_16x16.png': { hash: h1, size: 44 },
        'newsound/random/click.ogg': { hash: h2, size: 44 },
        '../escape.txt': { hash: h3, size: 44 },
      },
    };
    const virtualDir = path.join(root, 'assets', 'virtual', 'pre-1.6');
    const made = Legacy.materializeTree(objects, index, virtualDir);
    assert.equal(made, 2);
    assert.ok(fs.existsSync(path.join(virtualDir, 'icons', 'icon_16x16.png')));
    assert.ok(fs.existsSync(path.join(virtualDir, 'newsound', 'random', 'click.ogg')));
    assert.ok(!fs.existsSync(path.join(root, 'escape.txt')));
    // 已展开过的不重复计数
    assert.equal(Legacy.materializeTree(objects, index, virtualDir), 0);
  });
  test('effectiveJavaMajor 对 1.7 之前版本一律按 Java 8 处理（忽略误写的 javaVersion 17）', () => {
    assert.equal(Legacy.effectiveJavaMajor('b1.7.3', { javaVersion: { majorVersion: 17 } }, 8), 8);
    assert.equal(Legacy.effectiveJavaMajor('Infdev 20100313', { type: 'old_alpha', javaVersion: { majorVersion: 17 } }, 8), 8);
    assert.equal(Legacy.effectiveJavaMajor('1.20.1', { javaVersion: { majorVersion: 17 } }, 8), 17);
    assert.equal(Legacy.effectiveJavaMajor('b1.7.3', {}, 8), 8);
    assert.equal(Legacy.effectiveJavaMajor('b1.7.3', {}, null), null);
  });
});

// ---------------- Beta模式：1.8 以下版本限制与旧版皮肤（1.2.4） ----------------
group('Beta模式：1.8 以下版本判断与 64×64 → 64×32 旧版皮肤', () => {
  const Legacy = require(path.join(ROOT, 'src', 'main', 'lib', 'legacy'));
  test('isBelow18Version 识别 1.0–1.7.10 / 远古版本 / 旧快照 / 分支', () => {
    for (const id of ['1.0', '1.2.5', '1.5.2', '1.6.4', '1.7.2', '1.7.10', '1.7.10-Forge10.13.4.1614', '1.7.10-Forge_14.23.5.2847', 'b1.7.3', 'a1.2.6', 'inf-20100618', 'c0.30_01c', 'rd-132211', '13w36a', '12w50a', '1.7.10 LiteLoader']) {
      assert.equal(Legacy.isBelow18Version(id), true, id + ' 应视为 1.8 以下');
    }
    assert.equal(Legacy.isBelow18Version('b1.7.3', { type: 'old_beta' }), true);
    assert.equal(Legacy.isBelow18Version('我的旧版', { _spruceBaseVersion: '1.7.10' }), true);
    assert.equal(Legacy.isBelow18Version('我的整合', { inheritsFrom: '1.6.4' }), true);
    assert.equal(Legacy.isBelow18Version('我的旧版', { releaseTime: '2013-09-19T00:00:00+00:00' }), true);
  });
  test('isBelow18Version 不误判 1.8 及以上版本', () => {
    for (const id of ['1.8', '1.8.9', '1.8.9-Forge', '1.9', '1.12.2', '1.16.5', '1.20.1', '1.21.11-Fabric', '26.1.2', '14w02a', '14w03a', '23w31a']) {
      assert.equal(Legacy.isBelow18Version(id), false, id + ' 不应视为 1.8 以下');
    }
    assert.equal(Legacy.isBelow18Version('我的现代整合', { _spruceBaseVersion: '1.20.1' }), false);
    assert.equal(Legacy.isBelow18Version('我的现代整合', { releaseTime: '2023-06-12T13:25:51+00:00' }), false);
    assert.equal(Legacy.isBelow18Version('Bedrock'), false);
    assert.equal(Legacy.isBelow18Version(''), false);
  });
  test('cropSkinToLegacy 取 64×64 皮肤上半部分得到 64×32，HD 皮肤按比例采样', () => {
    // 每个像素写入 (x, y, 255, 255) 便于核对取样位置
    const make = (w, h) => {
      const buf = Buffer.alloc(w * h * 4);
      for (let y = 0; y < h; y += 1) {
        for (let x = 0; x < w; x += 1) {
          const i = (y * w + x) * 4;
          buf[i] = x & 255;
          buf[i + 1] = y & 255;
          buf[i + 2] = 0xab;
          buf[i + 3] = 0xff;
        }
      }
      return buf;
    };
    const s64 = make(64, 64);
    const out = Legacy.cropSkinToLegacy({ width: 64, height: 64, data: s64 });
    assert.equal(out.width, 64);
    assert.equal(out.height, 32);
    assert.equal(out.data.length, 64 * 32 * 4);
    assert.deepEqual(out.data, s64.subarray(0, 64 * 32 * 4), '64×64 的上半部分应与旧版 64×32 布局一致');
    // 128×128（2 倍 HD）：每个像素取源 (2x, 2y)，且只取上半部分（y < 64）
    const s128 = make(128, 128);
    const hd = Legacy.cropSkinToLegacy({ width: 128, height: 128, data: s128 });
    assert.equal(hd.width, 64);
    assert.equal(hd.height, 32);
    const px = (buf, w, x, y) => { const i = (y * w + x) * 4; return [buf[i], buf[i + 1], buf[i + 2], buf[i + 3]]; };
    assert.deepEqual(px(hd.data, 64, 10, 5), px(s128, 128, 20, 10));
    assert.deepEqual(px(hd.data, 64, 63, 31), px(s128, 128, 126, 62));
    // 非法尺寸
    assert.equal(Legacy.cropSkinToLegacy({ width: 32, height: 32, data: Buffer.alloc(32 * 32 * 4) }), null);
    assert.equal(Legacy.cropSkinToLegacy(null), null);
    // 无 Electron 环境下 convertSkinPngToLegacy 安全返回 null
    assert.equal(Legacy.convertSkinPngToLegacy(Buffer.from([1, 2, 3])), null);
  });
  test('applyLegacySkinToJar / restoreLegacySkinJar 写入旧版默认皮肤并可还原', () => {
    const AdmZip = require('adm-zip');
    const root = fs.mkdtempSync(path.join(tmpRoot, 'legacy-skin-'));
    const jarPath = path.join(root, '1.7.10.jar');
    const backupRoot = path.join(root, 'backup');
    const origSteve = Buffer.from('ORIGINAL-STEVE');
    const origAlex = Buffer.from('ORIGINAL-ALEX');
    const origChar = Buffer.from('ORIGINAL-CHAR');
    const z = new AdmZip();
    z.addFile('assets/minecraft/textures/entity/steve.png', origSteve);
    z.addFile('assets/minecraft/textures/entity/alex.png', origAlex);
    z.addFile('char.png', origChar);
    z.addFile('net/minecraft/client/Minecraft.class', Buffer.from('CLASS'));
    z.writeZip(jarPath);
    const skin1 = Buffer.from('LEGACY-SKIN-64x32-ONE');
    const r1 = Legacy.applyLegacySkinToJar({ jarPath, versionId: '1.7.10', skinBuffer: skin1, backupRoot });
    assert.equal(r1.changed, 3);
    assert.deepEqual(r1.entries.sort(), ['assets/minecraft/textures/entity/alex.png', 'assets/minecraft/textures/entity/steve.png', 'char.png']);
    let zz = new AdmZip(jarPath);
    assert.deepEqual(zz.getEntry('assets/minecraft/textures/entity/steve.png').getData(), skin1);
    assert.deepEqual(zz.getEntry('assets/minecraft/textures/entity/alex.png').getData(), skin1);
    assert.deepEqual(zz.getEntry('char.png').getData(), skin1);
    assert.equal(zz.getEntry('net/minecraft/client/Minecraft.class').getData().toString(), 'CLASS', '其它条目不受影响');
    const backupFile = Legacy.legacySkinBackupFile('1.7.10', backupRoot);
    assert.ok(fs.existsSync(backupFile), '应保存原始皮肤备份');
    // 再次写入新皮肤：备份仍保留最初的原皮肤
    const skin2 = Buffer.from('LEGACY-SKIN-64x32-TWO');
    const r2 = Legacy.applyLegacySkinToJar({ jarPath, versionId: '1.7.10', skinBuffer: skin2, backupRoot });
    assert.equal(r2.changed, 3);
    zz = new AdmZip(jarPath);
    assert.deepEqual(zz.getEntry('assets/minecraft/textures/entity/steve.png').getData(), skin2);
    const backup = JSON.parse(fs.readFileSync(backupFile, 'utf8'));
    assert.equal(Buffer.from(backup.entries['assets/minecraft/textures/entity/steve.png'], 'base64').toString(), 'ORIGINAL-STEVE');
    // 还原
    const rr = Legacy.restoreLegacySkinJar({ jarPath, versionId: '1.7.10', backupRoot });
    assert.equal(rr.restored, 3);
    zz = new AdmZip(jarPath);
    assert.deepEqual(zz.getEntry('assets/minecraft/textures/entity/steve.png').getData(), origSteve);
    assert.deepEqual(zz.getEntry('assets/minecraft/textures/entity/alex.png').getData(), origAlex);
    assert.deepEqual(zz.getEntry('char.png').getData(), origChar);
    assert.equal(fs.existsSync(backupFile), false, '还原后删除备份');
    assert.equal(Legacy.restoreLegacySkinJar({ jarPath, versionId: '1.7.10', backupRoot }).restored, 0, '再次还原无操作');
    // 没有默认皮肤条目的 jar：跳过且不写备份
    const jar2 = path.join(root, 'bedrock-only.jar');
    const z2 = new AdmZip();
    z2.addFile('other.txt', Buffer.from('x'));
    z2.writeZip(jar2);
    const r3 = Legacy.applyLegacySkinToJar({ jarPath: jar2, versionId: '1.7.10', skinBuffer: skin1, backupRoot });
    assert.equal(r3.changed, 0);
    assert.ok(r3.skipped);
    assert.equal(fs.existsSync(backupFile), false);
    // 文件不存在时不抛错
    const r4 = Legacy.applyLegacySkinToJar({ jarPath: path.join(root, 'nope.jar'), versionId: '1.7.10', skinBuffer: skin1, backupRoot });
    assert.equal(r4.changed, 0);
  });
  test('启动链路：Beta模式 拦截高版本 / 高版本 Java，关闭 Beta模式 还原旧版皮肤', () => {
    const launchSrc = fs.readFileSync(path.join(ROOT, 'src', 'main', 'lib', 'launch.js'), 'utf8');
    assert.ok(launchSrc.includes('isBelow18Version(versionId, merged)'), '启动前应按 1.8 限制版本');
    assert.ok(launchSrc.includes('BETA_JAVA') && /preferred\.major > 8/.test(launchSrc), '应拒绝 Java 8 以上的 Java');
    assert.ok(launchSrc.includes('applyLegacySkinToJar') && launchSrc.includes('convertSkinPngToLegacy'), 'Beta模式 下应转换并写入旧版皮肤');
    assert.ok(launchSrc.includes('restoreLegacySkinJar'), '关闭 Beta模式 应还原旧版皮肤');
    assert.ok(launchSrc.includes('请先在「设置 → 更多」关闭 Beta模式后再启动'), '拒绝提示应引导关闭 Beta模式');
    const mainSrc = fs.readFileSync(path.join(ROOT, 'src', 'main', 'main.js'), 'utf8');
    assert.ok(mainSrc.includes("handle('bedrock:launch'") && mainSrc.includes("handle('bedrock-engine:launch'"), '基岩版启动入口存在');
    assert.ok((mainSrc.match(/betaMode\) throw new Error/g) || []).length >= 2, '基岩版 Ja 启动应在 Beta模式 下拒绝并提示');
    const pagesSrc = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'js', 'pages.js'), 'utf8');
    assert.ok(pagesSrc.includes('javasAll.filter((j) => Number(j.major) <= 8)'), 'Beta模式 应隐藏 Java 8 以上的 Java');
    const appSrc = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'js', 'app.js'), 'utf8');
    assert.ok(appSrc.includes('需要关闭 Beta 模式'), '渲染层应提示关闭 Beta模式');
    assert.ok(appSrc.includes('betaVersionBlockMessage') && appSrc.includes('betaJavaBlockMessage'), '渲染层应有版本与 Java 拦截');
  });
});

group('主题包音效与音乐盒（Sfx 渲染层配置）', () => {
  require(path.join(ROOT, 'src', 'renderer', 'js', 'sound.js'));
  const Sfx = globalThis.Sfx;
  test('Sfx.configure 解析槽位与曲目、切换主题重置，且默认配置含音效字段', () => {
    assert.ok(Sfx && typeof Sfx.play === 'function');
    Sfx.configure({
      folder: 'demo', assetVersion: '1',
      sounds: {
        click: 'sounds/click.mp3', volume: 0.5, musicVolume: 1,
        music: [{ title: '一', src: 'music/a.mp3' }, { title: '二', src: 'music/b.mp3' }],
      },
    }, { sfxEnabled: true, sfxVolume: 80, musicVolume: 50 });
    assert.equal(Sfx.hasSlot('click'), true);
    assert.equal(Sfx.hasSlot('error'), false);
    assert.equal(Sfx.play('click'), false); // 无 Audio 环境安全返回 false
    const m = Sfx.getMusic();
    assert.equal(m.list.length, 2);
    assert.equal(m.index, 0);
    assert.equal(m.title, '一');
    assert.equal(m.playing, false);
    Sfx.nextTrack();
    assert.equal(Sfx.getMusic().index, 1);
    assert.equal(Sfx.getMusic().title, '二');
    Sfx.prevTrack();
    assert.equal(Sfx.getMusic().index, 0);
    // 切换主题：曲目清空、回到第一首、旧槽位失效
    Sfx.configure({ folder: 'other', assetVersion: '2' }, {});
    assert.equal(Sfx.getMusic().list.length, 0);
    assert.equal(Sfx.getMusic().index, 0);
    assert.equal(Sfx.hasSlot('click'), false);
    // 默认配置包含音效与音乐盒音量
    assert.equal(Store.DEFAULT_CONFIG.sfxEnabled, true);
    assert.equal(Store.DEFAULT_CONFIG.sfxVolume, 80);
    assert.equal(Store.DEFAULT_CONFIG.musicVolume, 60);
    assert.equal(Store.DEFAULT_CONFIG.vinylSize, 68);
  });

  test('Sfx 支持导入的本机音乐（与主题曲目合并、无主题也可播放）', () => {
    Sfx.configure({
      folder: 'imp', assetVersion: '1',
      sounds: { music: [{ title: '主题曲', src: 'music/t.mp3' }] },
    }, { importedMusic: [{ title: '本地一', file: 'm-1.mp3' }] });
    let m = Sfx.getMusic();
    assert.equal(m.list.length, 2);
    assert.equal(m.list[0].title, '主题曲');
    assert.equal(m.list[1].title, '本地一');
    assert.equal(m.list[1].local, true);
    assert.ok(m.list[1].src.startsWith('spruce-asset://music/'));
    Sfx.playTrack(1);
    assert.equal(Sfx.getMusic().index, 1);
    // 无主题时导入音乐仍可用
    Sfx.configure(null, { importedMusic: [{ title: '本地一', file: 'm-1.mp3' }, { title: '本地二', file: 'm-2.mp3' }] });
    m = Sfx.getMusic();
    assert.equal(m.list.length, 2);
    assert.equal(m.list[0].local, true);
    // 音量变化不丢导入列表
    Sfx.applySettings({ musicVolume: 30 });
    assert.equal(Sfx.getMusic().list.length, 2);
    // 清理
    Sfx.configure(null, { importedMusic: [] });
    assert.equal(Sfx.getMusic().list.length, 0);
  });

  test('Sfx.stopMusicFade 在 0.2s 内把音乐音量缓慢淡出到 0 并停止', () => {
    const audios = [];
    class FakeAudio {
      constructor(src) { this.src = src; this.volume = 1; this.paused = false; audios.push(this); }
      addEventListener() {}
      play() { return Promise.resolve(); }
      pause() { this.paused = true; }
      removeAttribute() {}
      load() {}
    }
    const prevAudio = globalThis.Audio;
    const prevSetInterval = globalThis.setInterval;
    const prevClearInterval = globalThis.clearInterval;
    const prevPerf = globalThis.performance;
    let tick = null;
    let now = 0;
    globalThis.Audio = FakeAudio;
    globalThis.setInterval = (fn) => { tick = fn; return 1; };
    globalThis.clearInterval = () => { tick = null; };
    try { Object.defineProperty(globalThis, 'performance', { value: { now: () => now }, configurable: true }); } catch { /* ignore */ }
    try {
      Sfx.configure({
        folder: 'fade', assetVersion: '1',
        sounds: { musicVolume: 1, music: [{ title: 'a', src: 'music/a.mp3' }] },
      }, { musicVolume: 100 });
      // 未播放时调用：安全立即结束并回调
      let idleDone = 0;
      Sfx.stopMusicFade(200, () => { idleDone += 1; });
      assert.equal(idleDone, 1);
      // 开始播放：音量满值
      Sfx.playTrack(0);
      assert.equal(Sfx.getMusic().playing, true);
      const audio = audios[audios.length - 1];
      assert.ok(audio && audio.volume === 1);
      let done = 0;
      Sfx.stopMusicFade(200, () => { done += 1; });
      assert.ok(typeof tick === 'function', '应启动淡出计时器');
      now = 100; tick();
      assert.ok(audio.volume > 0 && audio.volume < 0.6, `100ms 时音量应已明显减小，实际 ${audio.volume}`);
      assert.equal(Sfx.getMusic().playing, true);
      assert.equal(done, 0);
      now = 200; tick();
      assert.equal(audio.volume, 0);
      assert.equal(audio.paused, true);
      assert.equal(Sfx.getMusic().playing, false);
      assert.equal(done, 1);
      assert.equal(tick, null);
    } finally {
      globalThis.Audio = prevAudio;
      globalThis.setInterval = prevSetInterval;
      globalThis.clearInterval = prevClearInterval;
      try { Object.defineProperty(globalThis, 'performance', { value: prevPerf, configurable: true }); } catch { /* ignore */ }
      Sfx.configure({ folder: 'reset-fade', assetVersion: '2' }, {});
    }
  });
});

group('种子地图（Cubiomes 真实世界生成、结构标记与 level.dat 种子读取）', () => {
  require(path.join(ROOT, 'src', 'renderer', 'js', 'vendor', 'seed_engine_wasm.js'));
  require(path.join(ROOT, 'src', 'renderer', 'js', 'vendor', 'seed_engine.js'));
  require(path.join(ROOT, 'src', 'renderer', 'js', 'seedmap.js'));
  const SM = globalThis.SeedMap;
  const ready = SM.loadEngine();

  test('引擎：内嵌 WASM 的 Cubiomes 世界生成引擎可加载', async () => {
    const eng = await ready;
    assert.ok(eng, '引擎加载失败');
    assert.equal(await SM.loadEngine(), eng, '重复调用应返回同一实例');
  });

  test('parseSeed：数字 / 负数 / 超大整数 / 文字种子与 Java hashCode 一致', async () => {
    await ready;
    assert.equal(SM.javaHash('hello'), 99162322);
    assert.equal(SM.javaHash(''), 0);
    const text = SM.parseSeed('云杉');
    assert.equal(text.numeric, false);
    assert.equal(text.hash, SM.javaHash('云杉') >>> 0);
    const num = SM.parseSeed('12345');
    assert.equal(num.numeric, true);
    assert.equal(num.value, '12345');
    assert.equal(num.hash, 12345);
    const neg = SM.parseSeed('  -1  ');
    assert.equal(neg.value, '-1');
    assert.equal(neg.raw, '-1');
    const big = SM.parseSeed('-4172144997902289642');
    assert.equal(big.numeric, true);
    assert.equal(big.value, '-4172144997902289642');
    assert.equal(typeof big.hash, 'number');
    const empty = SM.parseSeed('   ');
    assert.equal(empty.hash, 0);
    // 数字种子必须保留 BigInt 精度，不能走 Number 丢位
    const digits = '9007199254740993123';
    assert.equal(SM.parseSeed(digits).value, '9007199254740993123');
  });

  test('版本映射：Java / 快照 / 基岩版 → 引擎 mc 枚举与地形风格', async () => {
    await ready;
    const mcv = SM.mcForVersion;
    assert.equal(mcv('java:1.12.2'), 15);
    assert.equal(mcv('java:1.12'), 15);
    assert.equal(mcv('java:1.8.9'), 11);
    assert.equal(mcv('java:1.7.10'), 10);
    assert.equal(mcv('java:1.13.2'), 16);
    assert.equal(mcv('java:1.16.1'), 19);
    assert.equal(mcv('java:1.16.5'), 20);
    assert.equal(mcv('java:1.17.1'), 21);
    assert.equal(mcv('java:1.18.2'), 22);
    assert.equal(mcv('java:1.19.2'), 23);
    assert.equal(mcv('java:1.19.4'), 24);
    assert.equal(mcv('java:1.20.1'), 25);
    assert.equal(mcv('java:1.21.1'), 26);
    assert.equal(mcv('java:1.21.4'), 28);
    assert.equal(mcv('bedrock:latest'), 28);
    // 快照等无法直接识别的版本名按发布日期回退
    assert.equal(mcv('java:24w14a', '2024-04-03T00:00:00+00:00'), 25);
    assert.equal(mcv('java:b1.7.3', '2011-07-08T00:00:00+00:00'), 1);

    const pv = SM.profileForJavaVersion;
    assert.equal(pv('1.21.4', '2024-12-03T10:00:00+00:00', 'release'), 'modern');
    assert.equal(pv('1.18', '2021-11-30T08:00:00+00:00', 'release'), 'modern');
    assert.equal(pv('1.17.1', '2021-07-06T12:00:00+00:00', 'release'), 'classic');
    assert.equal(pv('1.7.10', '2014-06-26T00:00:00+00:00', 'release'), 'classic');
    assert.equal(pv('1.6.4', '2013-09-19T00:00:00+00:00', 'release'), 'beta');
    assert.equal(pv('b1.7.3', '2011-07-08T00:00:00+00:00', 'old_beta'), 'beta');
    assert.equal(pv('20w06a', '2020-02-05T00:00:00+00:00', 'snapshot'), 'classic');
    assert.equal(pv('24w14a', '2024-04-03T00:00:00+00:00', 'snapshot'), 'modern');
    assert.equal(pv('1.21.4'), 'modern');
    assert.equal(pv('1.16.5'), 'classic');
    assert.equal(pv('1.6.4'), 'beta');
    assert.equal(pv('a1.2.6', '', 'old_alpha'), 'beta');
    assert.equal(pv('spc-1.0', '2010-01-01T00:00:00+00:00', 'release'), 'beta');

    for (const key of ['bedrock', 'bedrock:latest']) {
      const b = SM.resolveVersion(key);
      assert.equal(b.key, 'bedrock:latest');
      assert.equal(b.type, 'bedrock');
      assert.equal(b.profile, 'bedrock');
    }
    const j = SM.resolveVersion('java:1.16.5');
    assert.equal(j.key, 'java:1.16.5');
    assert.equal(j.profile, 'classic');
    assert.equal(j.label, 'Java 1.16.5');
    assert.equal(SM.resolveVersion('').key, 'java:1.21.4');
    assert.equal(SM.BEDROCK_VERSION, 'bedrock:latest');
    const profiles = new Set(SM.FALLBACK_JAVA_VERSIONS.map((v) => pv(v[0], v[1], v[2])));
    for (const p of ['modern', 'classic', 'beta']) assert.ok(profiles.has(p), `回退清单缺少 ${p} 风格`);
  });

  test('群系表：按版本给出真实群系名称与调色板颜色', async () => {
    await ready;
    const t15 = SM.biomeTable(15);
    const t28 = SM.biomeTable(28);
    assert.equal(t15.length, 256);
    assert.equal(t28.length, 256);
    assert.equal(t15[0].key, 'ocean');
    assert.equal(t15[0].name, '海洋');
    assert.equal(t15[1].key, 'plains');
    assert.equal(t15[1].name, '平原');
    // 1.12 特有的群系名与 1.21 重命名后的群系名各自正确
    assert.equal(t15[133].key, 'taiga_mountains');
    assert.equal(t15[133].name, '针叶林山地');
    assert.equal(t15[18].key, 'wooded_hills');
    assert.equal(t15[18].name, '森林山丘');
    assert.equal(t15[17].name, '沙漠山丘');
    assert.equal(t28[3].key, 'windswept_hills');
    assert.equal(t28[186].key, 'pale_garden');
    assert.equal(t28[186].name, '苍白之园');
    assert.equal(t15[0].color, '#000070');
    assert.equal(t28[1].color, '#8db360');
    assert.equal(t15[0].water, true);
    assert.equal(t15[1].water, false);
    assert.equal(t15[133].water, false);
    // 该版本不存在的群系 id 标记为 unknown，不伪装成真实群系
    assert.equal(t15[99].key, 'unknown_99');
    assert.equal(SM.biomeTable(15), t15, '群系表应缓存复用');
  });

  test('结构标记目录：21 项，key 唯一且字段完整', async () => {
    await ready;
    const list = SM.MARKERS;
    assert.equal(Array.isArray(list), true);
    assert.equal(list.length, 21);
    const keys = new Set(list.map((m) => m.key));
    assert.equal(keys.size, list.length, '标记 key 必须唯一');
    for (const need of ['spawn', 'village', 'outpost', 'mansion', 'monument', 'desert_pyramid', 'jungle_temple', 'swamp_hut', 'igloo',
      'ruined_portal', 'ocean_ruins', 'shipwreck', 'buried_treasure', 'trail_ruins', 'desert_well', 'trial_chambers', 'ancient_city',
      'stronghold', 'mineshaft', 'amethyst_geode', 'slime']) {
      assert.ok(keys.has(need), `缺少标记类型 ${need}`);
    }
    for (const m of list) {
      assert.ok(typeof m.name === 'string' && m.name.length > 0, `${m.key} 缺少名称`);
      assert.ok(/^#[0-9a-fA-F]{6}$/.test(m.color), `${m.key} 颜色格式异常 ${m.color}`);
      assert.ok([0, 1, 2, 3].includes(m.shape), `${m.key} shape 异常`);
      assert.ok(typeof m.note === 'string' && m.note.length > 0, `${m.key} 缺少说明`);
    }
    assert.equal(list.find((m) => m.key === 'spawn').shape, 2);
    assert.equal(list.find((m) => m.key === 'slime').shape, 3);
  });

  test('版本过滤：按所选版本只保留该版本存在的结构', async () => {
    await ready;
    const keysOf = (mc) => new Set(SM.availableMarkers(mc).map((d) => d.key));
    // 1.12.2：只有 1.12 及以前就存在的结构
    const k15 = keysOf(15);
    for (const k of ['spawn', 'village', 'mansion', 'monument', 'desert_pyramid', 'jungle_temple', 'swamp_hut', 'igloo', 'stronghold', 'mineshaft', 'slime']) {
      assert.ok(k15.has(k), `1.12.2 应显示 ${k}`);
    }
    for (const k of ['outpost', 'ocean_ruins', 'shipwreck', 'buried_treasure', 'ruined_portal', 'desert_well', 'trail_ruins', 'trial_chambers', 'ancient_city', 'amethyst_geode']) {
      assert.equal(k15.has(k), false, `1.12.2 不应显示 ${k}`);
    }
    // 1.16.5：加入 1.13 / 1.14 的结构，仍没有 1.17+ 的内容
    const k20 = keysOf(20);
    for (const k of ['outpost', 'ruined_portal', 'ocean_ruins', 'shipwreck', 'buried_treasure', 'desert_well']) assert.ok(k20.has(k), `1.16.5 应显示 ${k}`);
    for (const k of ['amethyst_geode', 'ancient_city', 'trail_ruins', 'trial_chambers']) assert.equal(k20.has(k), false, `1.16.5 不应显示 ${k}`);
    // 1.19.2：紫晶洞、远古城市上线，古迹废墟与试炼密室尚未加入
    const k23 = keysOf(23);
    assert.ok(k23.has('ancient_city') && k23.has('amethyst_geode'));
    assert.equal(k23.has('trail_ruins'), false);
    assert.equal(k23.has('trial_chambers'), false);
    const k25 = keysOf(25);
    assert.ok(k25.has('trail_ruins'));
    assert.equal(k25.has('trial_chambers'), false);
    const k26 = keysOf(26);
    assert.ok(k26.has('trail_ruins') && k26.has('trial_chambers'));
    const k28 = keysOf(28);
    assert.equal(k28.size, SM.MARKERS.length, '最新版本应显示全部标记');
  });

  test('结构标记：1.12.2 不出现后续版本结构，1.21.4 结构齐全且与真实坐标一致', async () => {
    await ready;
    const square = (n) => ({ cMin: -n / 2, cMax: n / 2 - 1, rMin: -n / 2, rMax: n / 2 - 1 });
    // 1.12.2：只有 1.12 及以前的结构
    const m12 = SM.createMap({ seed: '云杉', version: 'java:1.12.2', chunks: 512 });
    assert.equal(m12.mc, 15);
    const k12 = SM.collectMarkers(m12, square(512), { cache: new Map() });
    const t12 = {};
    for (const m of k12) t12[m.type] = (t12[m.type] || 0) + 1;
    for (const k of ['outpost', 'ocean_ruins', 'shipwreck', 'buried_treasure', 'ruined_portal', 'desert_well', 'trail_ruins', 'trial_chambers', 'ancient_city', 'amethyst_geode']) {
      assert.equal(t12[k], undefined, `1.12.2 地图上不应出现 ${k}`);
    }
    assert.equal(t12.spawn, 1);
    assert.ok(t12.village >= 3, `1.12.2 村庄数量异常 ${t12.village}`);
    assert.ok(t12.desert_pyramid >= 1 && t12.jungle_temple >= 1 && t12.monument >= 1 && t12.mineshaft >= 10, '1.12.2 基础结构缺失');
    assert.ok(t12.stronghold >= 3, `512 区块范围应包含至少 3 座要塞，实际 ${t12.stronghold}`);
    m12.dispose();

    // 同一份 1.21.4：新旧结构齐全
    const m28 = SM.createMap({ seed: '云杉', version: 'java:1.21.4', chunks: 512 });
    assert.equal(m28.mc, 28);
    const k28 = SM.collectMarkers(m28, square(512), { cache: new Map() });
    const t28 = {};
    for (const m of k28) t28[m.type] = (t28[m.type] || 0) + 1;
    assert.equal(t28.spawn, 1);
    assert.equal(t28.slime, undefined, '史莱姆区块由独立覆盖层绘制，不进入图钉列表');
    assert.ok(t28.village >= 5 && t28.outpost >= 3 && t28.monument >= 3, '1.21.4 地面结构数量异常');
    assert.ok(t28.ruined_portal >= 20 && t28.ocean_ruins >= 20 && t28.shipwreck >= 20 && t28.buried_treasure >= 5, '1.21.4 水下 / 1.16 结构数量异常');
    assert.ok(t28.trail_ruins >= 1 && t28.desert_well >= 1 && t28.trial_chambers >= 10 && t28.ancient_city >= 1 && t28.amethyst_geode >= 100, '1.21.4 新结构数量异常');
    assert.ok(t28.stronghold >= 3 && t28.mineshaft >= 10, '1.21.4 要塞 / 矿井数量异常');
    const keys = new Set(SM.MARKERS.map((m) => m.key));
    for (const m of k28) {
      assert.ok(keys.has(m.type), `未知标记类型 ${m.type}`);
      assert.ok(Number.isInteger(m.col) && m.col >= 0 && m.col < m28.size, `${m.type} col 越界 ${m.col}`);
      assert.ok(Number.isInteger(m.row) && m.row >= 0 && m.row < m28.size, `${m.type} row 越界 ${m.row}`);
      assert.equal(m.col, m.bx - m28.origin, 'col 应与真实方块坐标一致');
      assert.equal(m.row, m.bz - m28.origin, 'row 应与真实方块坐标一致');
      assert.equal(m.x, m.bx + 0.5);
      assert.equal(m.z, m.bz + 0.5);
      assert.ok(Number.isFinite(m.y));
      assert.equal(typeof m.deep, 'boolean');
      assert.ok(typeof m.note === 'string' && m.note.length > 0, `${m.type} 缺少说明`);
    }
    // 同格同类型不重复（出生点除外）
    const seen = new Set();
    for (const m of k28) {
      if (m.type === 'spawn') continue;
      const k = `${m.type}:${m.col}:${m.row}`;
      assert.ok(!seen.has(k), `同格出现重复标记 ${k}`);
      seen.add(k);
    }
    // 排序稳定：按目录顺序、行、列
    for (let i = 1; i < k28.length; i += 1) {
      const a = k28[i - 1];
      const b = k28[i];
      assert.equal(a.ord, SM.MARKERS.findIndex((x) => x.key === a.type), '标记应带目录顺序 ord');
      assert.ok(a.ord < b.ord || (a.ord === b.ord && (a.row < b.row || (a.row === b.row && a.col <= b.col))), '标记排序不稳定');
    }
    // 一次性整体计算（placeMarkers，3D 地形用）与按矩形加载（collectMarkers，2D 地图用）结果一致
    const oldCount = {};
    for (const m of SM.placeMarkers(m28)) oldCount[m.type] = (oldCount[m.type] || 0) + 1;
    assert.deepEqual(t28, oldCount, 'collectMarkers 与 placeMarkers 结果应一致');
    m28.dispose();

    // 出生点：与游戏真实出生点算法一致（seed 0）
    const s12 = SM.createMap({ seed: '0', version: 'java:1.12.2', chunks: 50 });
    const sp12 = SM.collectMarkers(s12, square(50), {}).filter((m) => m.type === 'spawn');
    assert.equal(sp12.length, 1);
    assert.equal(sp12[0].bx, 44);
    assert.equal(sp12[0].bz, 176);
    assert.equal(sp12[0].col, 44 - s12.origin);
    assert.equal(sp12[0].row, 176 - s12.origin);
    s12.dispose();
    const s28 = SM.createMap({ seed: '0', version: 'java:1.21.4', chunks: 20 });
    const sp28 = SM.collectMarkers(s28, square(20), {}).filter((m) => m.type === 'spawn');
    assert.equal(sp28.length, 1);
    assert.equal(sp28[0].bx, -32);
    assert.equal(sp28[0].bz, 0);
    // 视野拖到不含出生点的远处时，collectMarkers 不会硬塞出生点（由界面钉在画面边缘提示方向）
    const farSpawn = SM.collectMarkers(s28, { cMin: 100, cMax: 110, rMin: 100, rMax: 110 }, {});
    assert.equal(farSpawn.filter((m) => m.type === 'spawn').length, 0);
    s28.dispose();
  });

  test('generate：真实群系数组、确定性、统计与图例自洽', async () => {
    await ready;
    const a = SM.generate({ seed: '云杉', profile: 'modern', size: 96 });
    const b = SM.generate({ seed: ' 云杉 ', profile: 'modern', size: 96 });
    const c = SM.generate({ seed: '云杉2', profile: 'modern', size: 96 });
    assert.deepEqual(Array.from(a.biomes), Array.from(b.biomes));
    assert.deepEqual(Array.from(a.heights), Array.from(b.heights));
    assert.notDeepEqual(Array.from(a.biomes), Array.from(c.biomes));
    assert.equal(a.size, 96);
    assert.equal(a.seaLevel, 30);
    assert.equal(a.mc, 28);
    assert.equal(a.biomeTable.length, 256);
    assert.equal(a.heights.length, 96 * 96);
    assert.equal(a.biomes.length, 96 * 96);

    // 旧风格别名映射到对应版本 mc；高度噪声用于 3D 预览，范围仍受风格限制
    for (const [profile, mc, sea] of [['classic', 20, 28], ['beta', 10, 26], ['bedrock', 28, 32]]) {
      const g = SM.generate({ seed: '114514', profile, size: 64 });
      assert.equal(g.mc, mc, `${profile} 应映射到 mc ${mc}`);
      assert.equal(g.seaLevel, sea);
      const max = SM.PROFILES[profile].maxHeight;
      for (let i = 0; i < g.heights.length; i += 1) {
        assert.ok(g.heights[i] >= 2 && g.heights[i] <= max, `${profile} 高度越界 ${g.heights[i]}`);
        assert.ok(g.biomes[i] < 256, '群系 id 越界');
      }
      assert.equal(g.legend.reduce((n, x) => n + x.count, 0), 64 * 64);
    }

    // 统计与图例自洽（水域按真实群系是否为海洋 / 河流统计）
    let water = 0;
    const counts = new Map();
    for (let i = 0; i < a.biomes.length; i += 1) {
      const id = a.biomes[i];
      counts.set(id, (counts.get(id) || 0) + 1);
      if (a.biomeTable[id].water) water += 1;
    }
    assert.ok(Math.abs(a.stats.waterPct - (water / a.biomes.length) * 100) < 0.15, '水域占比与群系数组不一致');
    assert.equal(a.stats.biomeCount, counts.size);
    assert.equal(a.legend.length, counts.size);
    let countSum = 0;
    for (const item of a.legend) {
      assert.ok(item.name && /^#[0-9a-f]{6}$/.test(item.color), '图例条目缺少名称或颜色');
      assert.equal(item.count, counts.get(item.id), '图例计数与群系数组不一致');
      countSum += item.count;
    }
    assert.equal(countSum, a.biomes.length);
    assert.equal(a.legend[0].count, Math.max(...a.legend.map((x) => x.count)));
    const pctSum = a.legend.reduce((s, x) => s + x.pct, 0);
    assert.ok(Math.abs(pctSum - 100) < 2.5, `图例占比之和应约等于 100，实际 ${pctSum}`);

    // 同一世界种子在不同版本下群系不同（1.12.2 与 1.21.4 不能混用）
    const old = SM.generate({ seed: '114514', version: 'java:1.12.2', size: 64 });
    const cur = SM.generate({ seed: '114514', version: 'java:1.21.4', size: 64 });
    assert.equal(old.mc, 15);
    assert.equal(cur.mc, 28);
    assert.notDeepEqual(Array.from(old.biomes), Array.from(cur.biomes), '不同版本的群系结果不应相同');

    // 尺寸与参数边界
    assert.equal(SM.generate({ seed: 'x', size: 10 }).size, 64);
    assert.equal(SM.generate({ seed: 'x', size: 9999 }).size, 192);
    const invalid = SM.generate({ seed: 'x', profile: 'unknown', size: 'abc' });
    assert.equal(invalid.profile, 'modern');
    assert.equal(invalid.size, 128);
    assert.equal(SM.generate({ seed: 0, size: 96 }).seedInfo.value, '0');
    const labeled = SM.generate({ seed: '114514', profile: 'bedrock', size: 64, label: '基岩版（最新）' });
    assert.equal(labeled.profileLabel, '基岩版（最新）');
  });

  test('buildMesh：顶点/颜色数量一致、数值有限且在范围里', async () => {
    await ready;
    const g = SM.generate({ seed: 'minecraft', profile: 'modern', size: 96 });
    const m = SM.buildMesh(g);
    assert.ok(m.vertexCount > g.size * g.size * 6, '应至少包含每个格子的顶面三角形');
    assert.equal(m.vertexCount % 6, 0, '非索引三角形按四边形 6 个顶点分组');
    assert.equal(m.triangleCount, m.vertexCount / 3);
    assert.equal(m.pos.length, m.vertexCount * 3);
    assert.equal(m.col.length, m.vertexCount * 3);
    for (let i = 0; i < m.pos.length; i += 1) assert.ok(Number.isFinite(m.pos[i]), '顶点坐标出现非有限值');
    for (let i = 0; i < m.col.length; i += 1) {
      assert.ok(m.col[i] >= 0 && m.col[i] <= 1.05, `颜色越界 ${m.col[i]}`);
    }
    // 确定性：同种子重复构建得到逐字节一致的网格
    const m2 = SM.buildMesh(SM.generate({ seed: 'minecraft', profile: 'modern', size: 96 }));
    assert.equal(m2.vertexCount, m.vertexCount);
    assert.deepEqual(Array.from(m2.pos.slice(0, 300)), Array.from(m.pos.slice(0, 300)));
    assert.deepEqual(Array.from(m2.col), Array.from(m.col));
  });

  test('readWorldSeed：读取 level.dat 种子（含大整数、gzip、WorldGenSettings 回退）', async () => {
    await ready;
    // 主进程 world:list 通过 lib('U').readWorldSeed 取值，必须挂在模块顶层导出上
    const readWorldSeed = U.readWorldSeed;
    assert.equal(typeof readWorldSeed, 'function', 'upgrade 模块应导出 readWorldSeed');
    const mkLong = (v) => { const b = Buffer.alloc(8); b.writeBigInt64BE(BigInt(v), 0); return b; };
    const makeDat = (seed, opts = {}) => {
      const parts = [];
      if (opts.genSettings) parts.push(nbtTag(10, 'WorldGenSettings', Buffer.concat([nbtTag(4, 'seed', mkLong(seed)), Buffer.from([0])])));
      else parts.push(nbtTag(4, 'Seed', mkLong(seed)));
      if (opts.withVersion) {
        parts.push(nbtTag(10, 'Version', Buffer.concat([nbtTag(8, 'Name', nbtString('1.21.4')), Buffer.from([0])])));
      }
      const data = Buffer.concat([...parts, Buffer.from([0])]);
      return Buffer.concat([Buffer.from([10, 0, 0]), nbtTag(10, 'Data', data), Buffer.from([0])]);
    };
    const root = fs.mkdtempSync(path.join(tmpRoot, 'seed-'));
    const mkWorld = (name, buf, gz) => {
      const dir = path.join(root, name);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'level.dat'), gz ? zlib.gzipSync(buf) : buf);
      return dir;
    };
    assert.equal(readWorldSeed(mkWorld('plain', makeDat('-4172144997902289642'), false)), '-4172144997902289642');
    assert.equal(readWorldSeed(mkWorld('gz', makeDat('0'), true)), '0');
    assert.equal(readWorldSeed(mkWorld('big', makeDat('9007199254740993123'), false)), '9007199254740993123');
    // 没有 Data.Seed 时回退到 WorldGenSettings.seed
    const genOnly = (() => {
      const longB = mkLong('123456789012345');
      const data = Buffer.concat([nbtTag(10, 'WorldGenSettings', Buffer.concat([nbtTag(4, 'seed', longB), Buffer.from([0])])), Buffer.from([0])]);
      return Buffer.concat([Buffer.from([10, 0, 0]), nbtTag(10, 'Data', data), Buffer.from([0])]);
    })();
    assert.equal(readWorldSeed(mkWorld('gen', genOnly, false)), '123456789012345');
    const emptyDir = path.join(root, 'none');
    fs.mkdirSync(emptyDir);
    assert.equal(readWorldSeed(emptyDir), null);
    assert.equal(readWorldSeed(path.join(root, 'missing')), null);
  });

  test('史莱姆区块：Java 公式约 10% 命中率、确定性与覆盖层网格', async () => {
    await ready;
    // 世界种子必须是完整 64 位：数字种子保留原值，文字种子取有符号 String.hashCode()
    assert.equal(SM.parseSeed('云杉').seed64, String(SM.javaHash('云杉')));
    assert.equal(SM.parseSeed('  -1  ').seed64, '-1');
    assert.equal(SM.parseSeed('-4172144997902289642').seed64, '-4172144997902289642');
    assert.equal(SM.parseSeed('9007199254740993123').seed64, '9007199254740993123');
    assert.equal(SM.javaHash('polygenelubricants'), -2147483648);
    assert.equal(SM.parseSeed('polygenelubricants').seed64, '-2147483648');

    const seed64 = SM.parseSeed('云杉').seed64;
    let hits = 0;
    for (let cx = -50; cx < 50; cx += 1) for (let cz = -50; cz < 50; cz += 1) if (SM.isSlimeChunk(seed64, cx, cz)) hits += 1;
    assert.equal(SM.isSlimeChunk(seed64, 12, -34), SM.isSlimeChunk(seed64, 12, -34));
    assert.ok(hits >= 700 && hits <= 1300, `史莱姆区块比例异常 ${hits}/10000`);
    // 与 Java java.util.Random 的独立实现逐位对照（大数值种子，验证 64 位种子未折叠）
    const javaSlime = (seedStr, cx, cz) => {
      const M48 = (1n << 48n) - 1n;
      const x = BigInt(cx);
      const z = BigInt(cz);
      let s = ((BigInt.asIntN(64, BigInt(seedStr)) + x * x * 4987142n + x * 5947611n + z * z * 4392871n + z * 389711n) ^ 987234911n);
      s = (s ^ 0x5deece66dn) & M48;
      for (let attempt = 0; attempt < 16; attempt += 1) {
        s = (s * 0x5deece66dn + 0xbn) & M48;
        const bits = Number(s >> 17n);
        const val = bits % 10;
        if (((bits - val + 9) | 0) >= 0) return val === 0;
      }
      return false;
    };
    for (const raw of ['-4172144997902289642', '9007199254740993123', '114514']) {
      let agree = 0;
      for (let cx = -20; cx < 20; cx += 1) for (let cz = -20; cz < 20; cz += 1) {
        if (SM.isSlimeChunk(raw, cx, cz) === javaSlime(raw, cx, cz)) agree += 1;
      }
      assert.equal(agree, 1600, `种子 ${raw} 的史莱姆判定与 Java 参考实现不一致`);
    }

    const g = SM.generate({ seed: '云杉', profile: 'modern', size: 128 });
    assert.ok(g.slime instanceof Uint8Array);
    assert.equal(g.slime.length, 128 * 128);
    let sum = 0;
    for (let i = 0; i < g.slime.length; i += 1) sum += g.slime[i];
    assert.equal(sum, g.slimeCount);
    assert.ok(g.slimeCount >= 1200 && g.slimeCount <= 2000, `128×128 史莱姆区块数异常 ${g.slimeCount}`);
    // 格中心世界坐标为 col - half + 0.5（half = (size - 1) / 2），区块坐标为其向下取整
    const origin = Math.floor((g.size - 1) / 2);
    for (let row = 0; row < g.size; row += 1) {
      for (let col = 0; col < g.size; col += 1) {
        const expect = SM.isSlimeChunk(seed64, col - origin, row - origin) ? 1 : 0;
        assert.equal(g.slime[row * g.size + col], expect, '史莱姆区块掩码与公式不一致');
      }
    }
    const other = SM.generate({ seed: '114514', profile: 'beta', size: 96 });
    assert.notEqual(other.slimeCount, g.slimeCount, '不同种子的史莱姆区块应不同');
    // 覆盖层网格：只给陆地上的史莱姆区块铺片，每片 2 个三角形共 18 个 float
    const mesh = SM.buildSlimeMesh(g);
    let land = 0;
    for (let i = 0; i < g.slime.length; i += 1) if (g.slime[i] && g.heights[i] > g.seaLevel) land += 1;
    assert.equal(mesh.length, land * 18, '覆盖层顶点数应等于陆地史莱姆区块数 × 18');
    assert.ok(mesh.length > 0, '应至少有一块陆地史莱姆区块');
    for (let i = 0; i < mesh.length; i += 1) assert.ok(Number.isFinite(mesh[i]), '覆盖层出现非有限坐标');
    for (let i = 1; i < mesh.length; i += 3) assert.ok(mesh[i] > g.seaLevel, '覆盖层不应出现在水面以下');
    assert.equal(SM.buildSlimeMesh(SM.generate({ seed: '云杉', profile: 'beta', size: 64 })).length % 18, 0);
  });

  test('区块范围常量：默认 20×20、最小 5×5、缩小与拖动无上限', async () => {
    await ready;
    assert.equal(SM.CHUNK_MIN, 5);
    assert.equal(SM.CHUNK_MAX, 1 << 26);
    assert.equal(SM.CHUNK_DEFAULT, 20);
    assert.deepEqual(SM.CHUNKS, [5, 10, 20, 50, 100, 256, 512, 1024, 2048]);
    assert.ok(SM.CHUNKS.every((n) => n >= SM.CHUNK_MIN && n <= SM.CHUNK_MAX));
    // 2D 地图世界：±33,554,432 区块（±536870912 方块），可向任意方向拖动到未加载区域按需加载
    assert.equal(SM.WORLD_HALF, SM.CHUNK_MAX * 8);
    assert.equal(SM.WORLD_HALF, 536870912);
    assert.equal(SM.WORLD_CHUNKS, 33554432);
    assert.equal(SM.clampChunks(20), 20);
    assert.equal(SM.clampChunks('1'), 5);
    assert.equal(SM.clampChunks(9999), 9999);
    assert.equal(SM.clampChunks(1e12), SM.CHUNK_MAX);
    assert.equal(SM.clampChunks('abc'), 20);
    assert.equal(SM.clampChunks(-3), 20);
    assert.equal(SM.clampChunks(63.6), 64);
    const prefs = SM.getPrefs();
    assert.equal(prefs.chunks, 20);
    assert.equal(prefs.mode, '2d');
  });

  test('createMap：5×5 到无上限快速建图、同一世界方块跨范围一致', async () => {
    await ready;
    for (const n of [5, 20, 128, 512, 2048]) {
      const t0 = Date.now();
      const m = SM.createMap({ seed: '云杉', version: 'java:1.21.4', chunks: n });
      const ms = Date.now() - t0;
      assert.equal(m.is2dMap, true);
      assert.equal(m.chunks, n);
      assert.equal(m.size, n * 16);
      assert.equal(m.origin, -Math.floor(m.size / 2));
      assert.equal(m.heights, null, '2D 地图不应生成整张高度数组');
      assert.deepEqual(m.markers, [], '建图时不预计算整幅标记（由 collectMarkers 按可见范围加载）');
      assert.ok(ms < 2000, `createMap ${n}×${n} 耗时过长 ${ms}ms`);
      assert.ok(m.legend.length >= 1 && m.stats.biomeCount === m.legend.length);
      const pctSum = m.legend.reduce((s, b) => s + b.pct, 0);
      assert.ok(Math.abs(pctSum - 100) < 2.5, `图例占比之和应约等于 100，实际 ${pctSum}`);
      assert.ok(m.stats.waterPct >= 0 && m.stats.waterPct <= 100);
      assert.ok(m.slimeChunks < n * n, `史莱姆区块数异常 ${m.slimeChunks}`);
      if (n >= 20) assert.ok(m.slimeChunks > 0, `史莱姆区块数异常 ${m.slimeChunks}`);
      m.dispose();
    }
    // 同一世界方块 (0,0) 在 20×20、2048×2048 与采样器中应得到完全相同的群系与高度
    const a = SM.createMap({ seed: '云杉', version: 'java:1.21.4', chunks: 20 });
    const b = SM.createMap({ seed: '云杉', version: 'java:1.21.4', chunks: 2048 });
    const smp = SM.makeSampler({ seed: '云杉', version: 'java:1.21.4' });
    assert.equal(a.sampleAt(160, 160), b.sampleAt(16384, 16384));
    assert.equal(a.sampleAt(160, 160), smp.sample(0, 0));
    const tiny = SM.createMap({ seed: '云杉', version: 'java:1.21.4', chunks: 5 });
    assert.equal(tiny.sampleAt(40, 40), smp.sample(0, 0));
    // 越界输入按 5..CHUNK_MAX 夹取；上限极大（无上限）时也能秒建图，不分配整图数组
    assert.equal(SM.createMap({ seed: '云杉', chunks: 1 }).chunks, 5);
    assert.equal(SM.createMap({ seed: '云杉', chunks: 9999 }).chunks, 9999);
    const hugeT0 = Date.now();
    const huge = SM.createMap({ seed: '云杉', version: 'java:1.21.4', chunks: SM.CHUNK_MAX });
    assert.equal(huge.chunks, SM.CHUNK_MAX);
    assert.equal(huge.size, SM.CHUNK_MAX * 16);
    assert.equal(huge.heights, null);
    assert.ok(Date.now() - hugeT0 < 2000, '无上限范围建图不应卡顿');
    huge.dispose();
    // 采样值打包格式：(群系 << 8) | 高度；群系 id 来自真实生成
    const pk = smp.sample(0, 0);
    assert.ok((pk & 255) >= 2 && (pk & 255) <= SM.PROFILES.modern.maxHeight);
    assert.ok((pk >> 8) >= 0 && (pk >> 8) < 256);
    a.dispose();
    b.dispose();
    tiny.dispose();
    smp.dispose();
  });

  test('collectMarkers：按区块矩形按需收集结构标记（拖动到未加载区域只算看到的部分）', async () => {
    await ready;
    const m = SM.createMap({ seed: '云杉', version: 'java:1.21.4', chunks: 20 });
    const cache = new Map();
    // 小矩形：只返回落在矩形内的标记
    const rect = { cMin: -10, cMax: 9, rMin: -10, rMax: 9 };
    const got = SM.collectMarkers(m, rect, { cache });
    assert.ok(got.length > 0, '20×20 范围内应有结构标记');
    for (const k of got) {
      assert.ok(k.bx >= -160 && k.bx < 160 && k.bz >= -160 && k.bz < 160, `${k.type} 越界 ${k.bx},${k.bz}`);
      assert.equal(k.col, k.bx - m.origin);
      assert.equal(k.row, k.bz - m.origin);
    }
    assert.ok(cache.size > 0, '稀疏结构应写入区域缓存');
    // 远处未加载的矩形单独加载：只含该范围的标记、去重、有序
    const farRect = { cMin: 300, cMax: 320, rMin: 300, rMax: 320 };
    const far = SM.collectMarkers(m, farRect, { cache });
    assert.ok(far.length > 0, '远处区域应能按需加载到标记');
    for (const k of far) assert.ok(k.bx >= 4800 && k.bx < 5136 && k.bz >= 4800 && k.bz < 5136, `${k.type} 不在请求范围内`);
    const farKeys = new Set(far.map((k) => `${k.type}:${k.bx},${k.bz}`));
    assert.equal(farKeys.size, far.length, '同一矩形内不应有重复标记');
    for (let i = 1; i < far.length; i += 1) {
      const x = far[i - 1];
      const y = far[i];
      assert.ok(x.ord < y.ord || (x.ord === y.ord && (x.bz < y.bz || (x.bz === y.bz && x.bx <= y.bx))), '标记排序不稳定');
    }
    // 缓存命中后结果一致且很快
    const t0 = Date.now();
    const again = SM.collectMarkers(m, farRect, { cache });
    assert.equal(again.length, far.length);
    assert.ok(Date.now() - t0 < 300, '命中区域缓存后应很快返回');
    // 密集结构（区域尺寸 ≤ 1 区块）可按 skipDense / denseOnly 分开加载：缩小时界面不加载密集结构
    const noDense = SM.collectMarkers(m, rect, { skipDense: true });
    const onlyDense = SM.collectMarkers(m, rect, { denseOnly: true });
    const all = SM.collectMarkers(m, rect, {});
    assert.equal(noDense.length + onlyDense.length, all.length, 'skipDense 与 denseOnly 合并应等于全部标记');
    const denseKeys = ['mineshaft', 'amethyst_geode', 'buried_treasure', 'desert_well'];
    assert.ok(noDense.every((k) => !denseKeys.includes(k.type)), 'skipDense 不应包含密集结构');
    assert.ok(onlyDense.every((k) => denseKeys.includes(k.type)), 'denseOnly 只应包含密集结构');
    // 2048×2048 整幅世界：稀疏结构按需算出（密集结构在缩小时不加载）
    const big = SM.createMap({ seed: '云杉', version: 'java:1.21.4', chunks: 2048 });
    const t1 = Date.now();
    const sparse = SM.collectMarkers(big, { cMin: -1024, cMax: 1023, rMin: -1024, rMax: 1023 }, { skipDense: true, cache: new Map() });
    const cost = Date.now() - t1;
    assert.ok(sparse.length > 5000, `2048 范围稀疏标记数量异常 ${sparse.length}`);
    assert.ok(cost < 8000, `2048 范围稀疏标记耗时过长 ${cost}ms`);
    assert.ok(sparse.every((k) => k.bx >= -16384 && k.bx < 16384 && k.bz >= -16384 && k.bz < 16384), '标记应落在世界范围内');
    // 空矩形 / 无地图参数容错
    assert.deepEqual(SM.collectMarkers(m, { cMin: 5, cMax: 4, rMin: 0, rMax: 0 }, {}), []);
    assert.deepEqual(SM.collectMarkers(null, rect, {}), []);
    big.dispose();
    m.dispose();
  });

  test('generate({chunks})：2D 区块模式史莱姆按 16×16 方块整块铺设', async () => {
    await ready;
    const g = SM.generate({ seed: '云杉', version: 'java:1.21.4', chunks: 20 });
    assert.equal(g.chunks, 20);
    assert.equal(g.size, 320);
    assert.equal(g.is2dMap, false);
    assert.equal(g.heights.length, 320 * 320);
    assert.equal(g.biomes.length, 320 * 320);
    assert.equal(g.origin, -160);
    let sum = 0;
    for (let i = 0; i < g.slime.length; i += 1) sum += g.slime[i];
    assert.equal(sum, g.slimeCount);
    assert.equal(g.slimeCount, g.slimeChunks * 256, '每个史莱姆区块应铺满 16×16 方块');
    const seed64 = SM.parseSeed('云杉').seed64;
    for (let cz = 0; cz < 20; cz += 1) {
      for (let cx = 0; cx < 20; cx += 1) {
        const hit = SM.isSlimeChunk(seed64, cx - 10, cz - 10) ? 1 : 0;
        for (let r = 0; r < 16; r += 1) {
          for (let c = 0; c < 16; c += 1) {
            assert.equal(g.slime[(cz * 16 + r) * g.size + cx * 16 + c], hit, '区块内史莱姆掩码应整块一致');
          }
        }
      }
    }
    // generate 的真实群系 / 高度与采样器逐方块一致（同一世界、同一版本）
    const smp = SM.makeSampler({ seed: '云杉', version: 'java:1.21.4' });
    assert.equal(g.biomes[0], smp.biomeAt(g.origin, g.origin) & 0xff);
    assert.equal(g.heights[0], smp.heightAt(g.origin, g.origin));
    assert.equal(g.biomes[(0 - g.origin) * g.size + (0 - g.origin)], smp.biomeAt(0, 0) & 0xff);
    smp.dispose();
    // 大范围 generate 受直接生成上限保护（分块批量填充，不逐方块回退单点采样）
    assert.equal(SM.DIRECT_CHUNK_LIMIT, 64);
    const big = SM.generate({ seed: '云杉', version: 'java:1.12.2', chunks: 512 });
    assert.equal(big.chunks, 64);
    assert.equal(big.size, 1024);
    assert.equal(big.origin, -512);
    assert.equal(big.biomes.length, 1024 * 1024);
    // 分块填充结果与 20 区块 generate 在 (0,0) 方块一致
    assert.equal(big.biomes[(0 - big.origin) * big.size + (0 - big.origin)], SM.generate({ seed: '云杉', version: 'java:1.12.2', chunks: 20 }).biomes[160 * 320 + 160]);
    big.dispose();
  });
});

// ---------------- 下载 / 安装报错日志分析（erroranalyze） ----------------

group('下载 / 安装报错日志分析（erroranalyze）', () => {
  const fetchErr = (code, msg) => {
    const c = new Error(msg || `connect ${code}`);
    c.code = code;
    const e = new TypeError('fetch failed');
    e.cause = c;
    return e;
  };
  const noRawInMessage = (msg) => {
    // 面向用户的文案里不应出现原始错误码 / 堆栈 / fetch failed
    assert.ok(!/ENOTFOUND|ETIMEDOUT|ECONNREFUSED|ECONNRESET|UND_ERR|fetch failed|java\.net\.|^\s+at\s/m.test(msg), `文案不应包含原始错误码或堆栈：\n${msg}`);
    assert.ok(!/^\s+at\s/m.test(msg), '文案不应包含 Java 堆栈');
  };

  test('网络错误码翻译：超时 / DNS / 拒绝 / 重置 / 不可达 / 证书', () => {
    const mk = (code, msg, url = 'https://bmclapi2.bangbang93.com/neoforge/list/1.21.1') => EA.explainHttpFailure({
      kind: 'request', url, err: fetchErr(code, msg), timeout: 30000, errorContext: { action: '获取版本列表' },
    });
    const t = mk('ETIMEDOUT', 'connect ETIMEDOUT 104.21.1.1:443');
    assert.equal(t.category, 'timeout');
    assert.match(t.title, /NeoForge 获取版本列表失败：网络连接超时/);
    assert.match(t.reason, /超过 30 秒没有响应/);
    assert.ok(t.suggestions.length >= 2);
    noRawInMessage(t.message);

    const d = mk('ENOTFOUND', 'getaddrinfo ENOTFOUND bmclapi2.bangbang93.com');
    assert.equal(d.category, 'dns');
    assert.match(d.message, /域名解析失败/);
    assert.match(d.reason, /bmclapi2\.bangbang93\.com/);
    assert.match(d.message, /建议：/);
    noRawInMessage(d.message);

    assert.equal(mk('ECONNREFUSED').category, 'refused');
    assert.equal(mk('ECONNRESET', 'read ECONNRESET').category, 'reset');
    assert.equal(mk('EHOSTUNREACH').category, 'unreachable');
    const cert = mk('DEPTH_ZERO_SELF_SIGNED_CERT', 'self-signed certificate');
    assert.equal(cert.category, 'tls');
    assert.match(cert.message, /证书校验失败/);
    noRawInMessage(cert.message);

    // AbortError（请求超时触发 abort）也算超时；Undici 的连接超时码同样识别
    const abort = new TypeError('fetch failed');
    abort.cause = Object.assign(new Error('This operation was aborted'), { name: 'AbortError', code: 'ABORT_ERR' });
    assert.equal(EA.explainHttpFailure({ url: 'https://meta.fabricmc.net/v2/versions/loader/1.20.1', err: abort }).category, 'timeout');
    // Undici 的 AggregateError（多个 IP 均连接失败）
    const agg = new TypeError('fetch failed');
    agg.cause = new AggregateError([Object.assign(new Error('connect ECONNREFUSED ::1:443'), { code: 'ECONNREFUSED' })], '');
    assert.equal(EA.explainHttpFailure({ url: 'https://meta.fabricmc.net/x', err: agg }).category, 'refused');
  });

  test('服务识别：NeoForge / Forge / Fabric / Quilt / Mojang / Modrinth / GitHub 与下载源建议', () => {
    assert.equal(EA.serviceFromText('https://bmclapi2.bangbang93.com/neoforge/list/1.21.1'), 'NeoForge');
    assert.equal(EA.serviceFromText('https://bmclapi2.bangbang93.com/maven/net/neoforged/neoforge/21.1.0/neoforge-21.1.0-installer.jar'), 'NeoForge');
    assert.equal(EA.serviceFromText('https://maven.minecraftforge.net/net/minecraftforge/forge/1.20.1-47.2.0/forge-1.20.1-47.2.0-installer.jar'), 'Forge');
    assert.equal(EA.serviceFromText('https://meta.fabricmc.net/v2/versions/loader/1.20.1'), 'Fabric');
    assert.equal(EA.serviceFromText('https://meta.quiltmc.org/v3/versions/loader/1.20.1'), 'Quilt');
    assert.equal(EA.serviceFromText('https://bmclapi2.bangbang93.com/optifine/1.20.1'), 'OptiFine');
    assert.equal(EA.serviceFromText('https://piston-meta.mojang.com/mc/game/version_manifest_v2.json'), 'Minecraft 官方服务器');
    assert.equal(EA.serviceFromText('https://api.modrinth.com/v2/project/sodium'), 'Modrinth');
    assert.equal(EA.serviceFromText('https://api.github.com/repos/CleanroomMC/Cleanroom/releases'), 'Cleanroom');

    // 官方源失败时建议改用 BMCLAPI / 智能多源；BMCLAPI 失败时建议换源
    const official = EA.explainHttpFailure({ kind: 'request', url: 'https://meta.fabricmc.net/v2/versions/loader/1.20.1', err: fetchErr('ETIMEDOUT'), timeout: 30000 });
    assert.match(official.title, /^Fabric /);
    assert.ok(official.suggestions.some((s) => /BMCLAPI 镜像或智能多源/.test(s)), official.suggestions.join(' | '));
    const mirror = EA.explainHttpFailure({ kind: 'request', url: 'https://bmclapi2.bangbang93.com/maven/net/minecraftforge/forge/1.20.1-47.2.0/forge-1.20.1-47.2.0-installer.jar', err: fetchErr('ECONNRESET'), ctx: { action: '下载安装器', label: 'forge' } });
    assert.match(mirror.title, /^Forge 下载安装器失败：连接被中断/);
    assert.ok(mirror.suggestions.some((s) => /切换下载源/.test(s)), mirror.suggestions.join(' | '));
  });

  test('HTTP 状态码：404 / 403 / 429 / 503 与候选源回退说明', () => {
    const statusErr = (status, extra = '') => Object.assign(new Error(`HTTP ${status} ${extra}`), { status });
    const u404 = 'https://bmclapi2.bangbang93.com/maven/net/neoforged/neoforge/21.1.0/neoforge-21.1.0-installer.jar';
    const a = EA.explainHttpFailure({ kind: 'download', url: u404, err: statusErr(404, 'Not Found'), ctx: { action: '下载安装器' } });
    assert.equal(a.category, 'http-404');
    assert.equal(a.status, 404);
    assert.match(a.title, /NeoForge 下载安装器失败：文件不存在（HTTP 404）/);
    assert.match(a.reason, /还没同步到镜像|没有找到/);
    assert.ok(a.suggestions.some((s) => /NeoForge 版本/.test(s)), a.suggestions.join(' | '));

    const b = EA.explainHttpFailure({ kind: 'request', url: 'https://meta.fabricmc.net/v2/versions/loader/1.20.1', err: statusErr(403, 'Forbidden') });
    assert.equal(b.category, 'http-403');
    assert.match(b.message, /访问被拒绝/);
    assert.equal(EA.explainHttpFailure({ url: 'https://api.modrinth.com/v2/x', err: statusErr(429) }).category, 'http-429');
    const c = EA.explainHttpFailure({ kind: 'download', url: 'https://piston-data.mojang.com/x.jar', err: statusErr(503, 'Service Unavailable') });
    assert.equal(c.category, 'http-5xx');
    assert.match(c.title, /Minecraft 官方服务器 下载失败：服务器暂时出错（HTTP 503）/);
    assert.match(c.reason, /不是你的网络问题/);
    noRawInMessage(c.message);

    // 候选源（原始地址 + 镜像）都失败时说明已自动尝试
    const multi = EA.explainHttpFailure({
      kind: 'download',
      url: 'https://libraries.minecraft.net/com/example/a.jar',
      candidates: ['https://libraries.minecraft.net/com/example/a.jar', 'https://bmclapi2.bangbang93.com/maven/com/example/a.jar'],
      err: fetchErr('ETIMEDOUT'),
      timeout: 60000,
    });
    assert.match(multi.suggestions.join(' '), /已自动尝试 2 个下载源/);
  });

  test('返回内容不是有效 JSON：给出可读原因而不是 JSON 解析异常', () => {
    const a = EA.explainBadResponse({ url: 'https://bmclapi2.bangbang93.com/neoforge/list/1.21.1', preview: '<html><body>502 Bad Gateway</body></html>', status: 200 });
    assert.equal(a.category, 'bad-response');
    assert.match(a.title, /^NeoForge .*失败：返回的数据无法解析/);
    assert.match(a.reason, /不是有效的 JSON/);
    assert.match(a.reason, /502 Bad Gateway/);
    assert.ok(a.suggestions.length >= 2);
  });

  test('NeoForge 安装器日志：UnknownHostException → 域名解析失败（不甩整段堆栈）', () => {
    const log = [
      '[main/INFO] Loading NeoForge installer',
      'Downloading libraries...',
      'java.net.UnknownHostException: maven.neoforged.net',
      '    at java.base/java.net.InetAddress.checkLookupTable(InetAddress.java:1)',
      '    at java.base/java.net.InetAddress.getAllByName0(InetAddress.java:2)',
      '    at java.base/java.net.Socket.connect(Socket.java:3)',
      'Caused by: java.net.UnknownHostException: maven.neoforged.net',
      '    at installer.ClientInstall.download(ClientInstall.java:4)',
      'Failed to download libraries',
    ].join('\n');
    const a = EA.analyzeInstallerLog(log, { label: 'neoforge', exitCode: 1, gameVersion: '1.21.1' });
    assert.equal(a.category, 'dns');
    assert.equal(a.host, 'maven.neoforged.net');
    assert.equal(a.service, 'NeoForge');
    assert.match(a.title, /^NeoForge 安装器运行失败：下载依赖时域名解析失败/);
    assert.match(a.reason, /无法解析/);
    assert.match(a.reason, /maven\.neoforged\.net/);
    assert.match(a.reason, /安装器在下载依赖库时网络出错/);
    assert.ok(a.suggestions.length >= 2);
    noRawInMessage(a.message);
    assert.ok(!/ClientInstall\.java|InetAddress\.java/.test(a.message), '用户文案不应包含堆栈行');
    assert.ok(a.evidence.length >= 1 && /UnknownHostException/.test(a.evidence[0]));
    assert.ok(a.technical.includes('ClientInstall.java'), '完整日志仍保留在 technical 中便于落盘');
  });

  test('安装器日志：连接超时 / 连接被拒绝 / HTTP 503 / 校验失败 → 归类到具体网络问题', () => {
    const timeoutLog = 'Downloading\njava.net.SocketTimeoutException: Connect timed out\n\tat java.base/sun.nio.ch.Net.connect(Net.java:1)\n';
    const t = EA.analyzeInstallerLog(timeoutLog, { label: 'neoforge', exitCode: 1 });
    assert.equal(t.category, 'timeout');
    assert.match(t.title, /下载依赖时网络连接超时/);
    assert.match(t.reason, /超时/);
    noRawInMessage(t.message);

    const refusedLog = 'java.net.ConnectException: Connection refused: connect\n\tat java.base/sun.nio.ch.Net.connect(Net.java:1)\n';
    assert.equal(EA.analyzeInstallerLog(refusedLog, { label: 'forge', exitCode: 1 }).category, 'refused');

    const httpLog = 'Failed to download\njava.io.IOException: Server returned HTTP response code: 503 for URL: https://maven.neoforged.net/releases/net/neoforged/neoforge/21.1.0/neoforge-21.1.0-universal.jar\n    at java.base/sun.net.www.protocol.http.HttpURLConnection.getInputStream(HttpURLConnection.java:1)\n';
    const h = EA.analyzeInstallerLog(httpLog, { label: 'neoforge', exitCode: 1 });
    assert.equal(h.category, 'http-5xx');
    assert.equal(h.status, 503);
    assert.equal(h.host, 'maven.neoforged.net');
    assert.match(h.title, /下载依赖时服务器暂时出错（HTTP 503）/);
    assert.match(h.reason, /暂时不可用/);
    noRawInMessage(h.message);

    const hashLog = 'Downloading neoforge-21.1.0-universal.jar\nHash mismatch for file neoforge-21.1.0-universal.jar\nInstallation failed\n';
    const hm = EA.analyzeInstallerLog(hashLog, { label: 'neoforge', exitCode: 1 });
    assert.equal(hm.category, 'checksum');
    assert.match(hm.title, /下载依赖时文件校验失败/);
  });

  test('安装器日志：Java 版本过低 / 内存不足 / 安装器损坏 / 文件被占用', () => {
    const java = EA.analyzeInstallerLog('Exception in thread "main" java.lang.UnsupportedClassVersionError: com/example/Main has been compiled by a more recent version of the Java Runtime (class file version 65.0)\n\tat java.base/java.lang.ClassLoader.defineClass1(Native Method)\n', { label: 'neoforge', exitCode: 1 });
    assert.equal(java.category, 'java-version');
    assert.match(java.title, /NeoForge 安装失败：Java 版本过低/);
    assert.match(java.reason, /更高版本的 Java/);
    assert.ok(java.suggestions.some((s) => /设置 → Java 运行时/.test(s)));

    const oom = EA.analyzeInstallerLog('Exception in thread "main" java.lang.OutOfMemoryError: Java heap space\n', { label: 'forge', exitCode: 1 });
    assert.equal(oom.category, 'java-oom');
    assert.match(oom.title, /Forge 安装失败：安装器内存不足/);

    const corrupt = EA.analyzeInstallerLog("Error: Invalid or corrupt jarfile /home/player/.spruce/installers/neoforge-21.1.0-installer.jar\n", { label: 'neoforge', exitCode: 1 });
    assert.equal(corrupt.category, 'installer-corrupt');
    assert.match(corrupt.title, /安装器文件损坏或不完整/);

    const locked = EA.analyzeInstallerLog('java.nio.file.AccessDeniedException: /home/player/mc/libraries/a.jar\n\tat java.base/sun.nio.fs.WindowsException.translateToIOException(WindowsException.java:1)\n', { label: 'neoforge', exitCode: 1 });
    assert.equal(locked.category, 'file-locked');
    assert.match(locked.title, /文件被占用或没有写入权限/);
  });

  test('无特征日志 / 超时兜底：保留关键行、不输出整段日志', () => {
    const log = [
      'Some installer banner',
      'Loading 12 libraries',
      'Exception in thread "main" java.lang.IllegalStateException: Unexpected installer state',
      '\tat installer.Main.run(Main.java:1)',
      '\tat installer.Main.main(Main.java:2)',
      'more noise line 1',
      'more noise line 2',
    ].join('\n');
    const a = EA.analyzeInstallerLog(log, { label: 'neoforge', exitCode: 2 });
    assert.equal(a.category, 'installer-failed');
    assert.match(a.title, /NeoForge 安装器运行失败（退出码 2）/);
    assert.match(a.reason, /IllegalStateException|Unexpected installer state/);
    assert.ok(a.message.length < 300, `兜底文案不应过长：${a.message.length}`);
    assert.ok(!/more noise line 2/.test(a.message), '不应把整段日志塞进用户文案');
    assert.ok(!/^\s+at\s/m.test(a.message), '不应输出堆栈行');

    const t = EA.analyzeInstallerLog('Downloading libraries...\nstill waiting...\n', { label: 'neoforge', timedOut: true });
    assert.equal(t.category, 'timeout');
    assert.match(t.title, /NeoForge 安装器运行超时/);
    assert.match(t.reason, /下载依赖库/);
    assert.ok(t.suggestions.length >= 2);
  });

  test('安装器日志落盘：写入 logs 目录、保留原始堆栈、旧日志自动裁剪', () => {
    const P2 = require(path.join(ROOT, 'src/main/lib/paths'));
    const dir = P2.logsDir();
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    const log = 'java.net.UnknownHostException: maven.neoforged.net\n\tat installer.ClientInstall.run(ClientInstall.java:9)\n';
    const file = EA.saveInstallerLog(log, { label: 'neoforge', exitCode: 1, gameVersion: '1.21.1' });
    assert.ok(file && fs.existsSync(file), '应写出安装器日志文件');
    assert.match(path.basename(file), /^install-neoforge-\d{8}-\d{6}\.log$/);
    const content = fs.readFileSync(file, 'utf8');
    assert.match(content, /gameVersion=1\.21\.1/);
    assert.match(content, /exitCode=1/);
    assert.match(content, /ClientInstall\.run\(ClientInstall\.java:9\)/);
    // 裁剪：只保留最近 12 份
    for (let i = 0; i < 15; i += 1) EA.saveInstallerLog(`dummy ${i}`, { label: 'neoforge', exitCode: 1 });
    const left = fs.readdirSync(dir).filter((n) => /^install-neoforge-.*\.log$/.test(n));
    assert.ok(left.length <= 12, `旧日志应被裁剪，实际保留 ${left.length} 份`);
  });

  test('安装器启动失败（spawn）：ENOENT → 找不到 Java 的说明', () => {
    const e = Object.assign(new Error('spawn java.exe ENOENT'), { code: 'ENOENT' });
    const a = EA.explainSpawnError(e, { label: 'neoforge' });
    assert.equal(a.category, 'spawn');
    assert.match(a.title, /NeoForge 安装器无法启动：找不到 Java/);
    assert.ok(a.suggestions.some((s) => /Java 运行时/.test(s)));
    noRawInMessage(a.message.replace(/spawn java\.exe ENOENT/g, ''));
  });

  test('http.js 集成：抓取失败 / 404 / 非 JSON 都抛出中文分析（保留 status 与 analysis）', async () => {
    const H = require(path.join(ROOT, 'src/main/lib/http'));
    const origFetch = global.fetch;
    try {
      global.fetch = async () => {
        const e = new TypeError('fetch failed');
        e.cause = Object.assign(new Error('getaddrinfo ENOTFOUND bmclapi2.bangbang93.com'), { code: 'ENOTFOUND' });
        throw e;
      };
      let caught = null;
      try {
        await H.request('https://bmclapi2.bangbang93.com/neoforge/list/1.21.1', { retries: 0, timeout: 5000, errorContext: { action: '获取版本列表' } });
      } catch (e) { caught = e; }
      assert.ok(caught, '应当抛出错误');
      assert.equal(caught.analysis.category, 'dns');
      assert.match(caught.message, /^NeoForge 获取版本列表失败：域名解析失败/);
      assert.match(caught.message, /建议：/);
      assert.ok(!/ENOTFOUND|fetch failed|bmclapi2\.bangbang93\.com\/neoforge\/list/.test(caught.message), `不应暴露原始错误码与 URL：${caught.message}`);

      global.fetch = async () => new Response('not found', { status: 404, statusText: 'Not Found' });
      caught = null;
      const jar = path.join(tmpRoot, 'neoforge-test-installer.jar');
      try {
        await H.download('https://bmclapi2.bangbang93.com/maven/net/neoforged/neoforge/21.1.0/neoforge-21.1.0-installer.jar', jar, { retries: 0, errorContext: { action: '下载安装器', label: 'neoforge' } });
      } catch (e) { caught = e; }
      assert.ok(caught, '404 应当抛出错误');
      assert.equal(caught.status, 404);
      assert.equal(caught.analysis.category, 'http-404');
      assert.match(caught.message, /^NeoForge 下载安装器失败：文件不存在（HTTP 404）/);
      assert.ok(!fs.existsSync(jar), '失败时不应留下目标文件');

      global.fetch = async () => new Response('<html><body>Bad Gateway</body></html>', { status: 200, headers: { 'content-type': 'text/html' } });
      caught = null;
      try {
        await H.json('https://bmclapi2.bangbang93.com/neoforge/list/1.21.1');
      } catch (e) { caught = e; }
      assert.ok(caught, '非 JSON 应当抛出错误');
      assert.equal(caught.analysis.category, 'bad-response');
      assert.match(caught.message, /^NeoForge 请求失败：返回的数据无法解析/);

      // 池化下载失败：汇总为「N 个文件未能下载完成」+ 首个错误的可读原因
      global.fetch = async () => { throw Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('connect ETIMEDOUT'), { code: 'ETIMEDOUT' }) }); };
      caught = null;
      try {
        await H.pool([1, 2, 3], 2, async (i) => H.download(`https://bmclapi2.bangbang93.com/neoforge/list/${i}`, path.join(tmpRoot, `pool-${i}.jar`), { retries: 0, timeout: 5000 }));
      } catch (e) { caught = e; }
      assert.ok(caught, '池化下载失败应当抛出错误');
      assert.match(caught.message, /^3 个文件未能下载完成：NeoForge 下载失败：网络连接超时。/);
      assert.match(caught.message, /建议：/);
      assert.equal(caught.errors.length, 3);
    } finally {
      global.fetch = origFetch;
    }
  });
});


// ---------------- Horizon（Rust版MC）接入 ----------------
group('Horizon（Rust版MC）接入', () => {
  test('版本识别：带 horizon 字段或 Rust- / Rust版MC 名称都识别为 horizon 加载器', () => {
    assert.equal(M.detectLoader({ horizon: { tag: 'nightly-2026-12-31-b7fad5b', instance: 'x' } }, 'whatever'), 'horizon');
    assert.equal(M.detectLoader({}, 'Rust-2026-12-31'), 'horizon');
    assert.equal(M.detectLoader({}, 'Rust版MC 2026-12-31'), 'horizon');
    assert.equal(M.detectLoader({}, 'Horizon 2026-12-30'), 'horizon');
    assert.equal(M.detectLoader({}, 'Bedrock-1.26.7101.0'), 'bedrock');
    assert.equal(M.detectLoader({ mainClass: 'net.minecraft.client.main.Main' }, '1.21.11'), 'vanilla');
  });

  test('加载器版本解析：Rust-2026-12-31 / Bedrock-1.26.7101.0 → 版本号', () => {
    assert.equal(M.parseLoaderVersion('Rust-2026-12-31', 'horizon'), '2026-12-31');
    assert.equal(M.parseLoaderVersion('Rust版MC 2026-12-31', 'horizon'), '2026-12-31');
    assert.equal(M.parseLoaderVersion('Rust版MC_2026-12-30', 'horizon'), '2026-12-30');
    assert.equal(M.parseLoaderVersion('Bedrock-1.26.7101.0', 'bedrock'), '1.26.7101.0');
    assert.equal(M.parseLoaderVersion('1.21.11-Fabric 0.20.1', 'fabric'), '0.20.1');
  });

  test('游戏版本推断：优先使用 marker 里的 horizon.game，版本命名 Horizon-游戏版本号', () => {
    assert.equal(M.inferGameVersionFast('Rust-2026-12-31', { horizon: { game: '26.4.1' } }), '26.4.1');
    assert.equal(M.inferGameVersionFast('Horizon-26.4.1', { horizon: { game: '26.4.1' } }), '26.4.1');
    assert.equal(HZ.GAME_BASE, '26.4.1');
    assert.equal(HZ.horizonVersionId(), 'Horizon-26.4.1');
    assert.equal(M.detectLoader({ horizon: {} }, 'Horizon-26.4.1'), 'horizon');
    assert.equal(M.detectLoader({}, 'Bedrock'), 'bedrock');
    assert.equal(M.detectLoader({}, 'BedrockPre'), 'bedrock');
    assert.equal(M.inferGameVersionFast('Fabric-26.4.1', { libraries: [] }), '26.4.1');
  });

  test('模组分类映射：kindGroup 把界面分类映射到目录 kind', () => {
    assert.deepEqual(HZ.kindGroup('mod'), ['mod', 'native-mod']);
    assert.deepEqual(HZ.kindGroup('shader'), ['shader', 'shaderpack']);
    assert.deepEqual(HZ.kindGroup('resourcepack'), ['resourcepack']);
    assert.deepEqual(HZ.kindGroup('modpack'), ['modpack']);
    assert.deepEqual(HZ.kindGroup('anything-else'), ['mod', 'native-mod']);
  });

  test('下载镜像候选：GitHub 资源默认镜像优先 + 直连兜底，自定义 updateProxy 时自定义前缀优先', () => {
    const Store = require(path.join(ROOT, 'src', 'main', 'lib', 'store'));
    const prev = Store.getConfig().updateProxy;
    const url = 'https://github.com/horizon-rust/horizon/releases/download/launcher%400.2.177/horizon-launcher-windows-x64.zip';
    Store.setConfig({ updateProxy: '' });
    const def = HZ.mirrorCandidates(url);
    assert.ok(Array.isArray(HZ.MIRROR_PREFIXES) && HZ.MIRROR_PREFIXES.length >= 3);
    assert.equal(def[0], `${HZ.MIRROR_PREFIXES[0]}${url}`);
    assert.equal(def[def.length - 1], url);
    assert.equal(def.length, HZ.MIRROR_PREFIXES.length + 1);
    Store.setConfig({ updateProxy: 'https://mirror.example/' });
    const custom = HZ.mirrorCandidates(url);
    assert.equal(custom[0], 'https://mirror.example/' + url);
    assert.equal(custom[custom.length - 1], url);
    Store.setConfig({ updateProxy: 'https://mirror.example' });
    assert.equal(HZ.mirrorCandidates(url)[0], 'https://mirror.example/' + url);
    assert.deepEqual(HZ.mirrorCandidates('https://dl.playhorizon.dev/r2/x'), ['https://dl.playhorizon.dev/r2/x']);
    Store.setConfig({ updateProxy: prev });
  });

  test('卡片映射：cardOf 汇总作者、分类标签、下载量与最新版本', () => {
    const p = {
      id: 'blockseed', kind: 'native-mod', name: 'Blockseed', summary: '种子查看',
      authors: ['A', 'B', 'C', 'D'], owners: [], tags: ['seed', 'utility'], categories: [],
      downloads: 1234, stars: 56, icon: 'https://x/i.png',
      versions: [
        { version: '1.0.2', published: '2026-12-01T00:00:00Z' },
        { version: '1.0.3', published: '2026-12-20T00:00:00Z' },
        { version: '1.0.1', published: '2026-11-01T00:00:00Z' },
      ],
    };
    const c = HZ.cardOf(p);
    assert.equal(c.id, 'blockseed');
    assert.equal(c.title, 'Blockseed');
    assert.match(c.author, /^A, B 等 4 人$/);
    assert.equal(c.description, '种子查看');
    assert.deepEqual(c.categories, ['seed', 'utility']);
    assert.equal(c.downloads, 1234);
    assert.equal(c.follows, 56);
    assert.equal(c.horizonKind, 'native-mod');
    assert.equal(c.horizonKindLabel, '原生模组');
    assert.equal(c.latestVersion, '1.0.3');
  });

  test('卡片映射：没有版本 / 没有作者时给出安全默认值', () => {
    const c = HZ.cardOf({ id: 'x', kind: 'shader', name: 'X' });
    assert.equal(c.author, '未知作者');
    assert.equal(c.latestVersion, '');
    assert.equal(c.horizonKindLabel, '光影');
    assert.deepEqual(c.categories, []);
  });

  test('CLI 输出解析：ANSI 清理、宽松 JSON 提取、错误取最后一行', () => {
    const esc = String.fromCharCode(27);
    assert.equal(HZ.cleanCliError(`${esc}[31merror:${esc}[0m 不兼容的 WebAssembly 模组\n`, ''), '不兼容的 WebAssembly 模组');
    assert.equal(HZ.cleanCliError('', 'first\nlast line\n'), 'last line');
    assert.deepEqual(HZ.parseJsonLoose('warning: something\n[{"a":1}]\n'), [{ a: 1 }]);
    assert.equal(HZ.parseJsonLoose('no json here'), null);
    assert.equal(HZ.parseJsonLoose(''), null);
  });

  test('Horizon 模组文件夹：清单解析、扫描未启用模组、写入 horizon-mods.txt 开关、落盘与 mod-browser.json', async () => {
    const prevAppData = process.env.APPDATA;
    const fakeApp = path.join(tmpRoot, 'hz-appdata-modtest');
    const inst = 'inst-a';
    const idir = path.join(fakeApp, 'horizon', 'instances', inst);
    fs.mkdirSync(path.join(idir, 'horizon-mods', 'blockseed'), { recursive: true });
    fs.mkdirSync(path.join(idir, 'horizon-native-mods', 'first_person_body'), { recursive: true });
    fs.writeFileSync(path.join(idir, 'horizon-mods', 'blockseed', 'horizon-mod.toml'), 'id = "blockseed"\nname = "Blockseed"\nversion = "1.0.3"\nauthors = ["Aero", "B"]\napi = "0.2"\n');
    fs.writeFileSync(path.join(idir, 'horizon-native-mods', 'first_person_body', 'horizon-mod.toml'), 'id = "first_person_body"\nname = "First Person Body"\nversion = "3.0.1"\nauthors = ["self"]\napi = "0.2"\n[native]\ngame = "x"\n');
    fs.writeFileSync(path.join(idir, 'horizon-mods.txt'), 'mod.blockseed:true\n');
    fs.writeFileSync(path.join(idir, 'mod-browser.json'), JSON.stringify({ entries: [{ project: 'blockseed', kind: 'mod', version: '1.0.3' }] }));
    try {
      process.env.APPDATA = fakeApp;
      const m = HZ.parseModManifest('id = "a"\nname = "A"\nversion = "1"\nauthors = ["x", "y"]\n[native]\n');
      assert.equal(m.id, 'a');
      assert.equal(m.name, 'A');
      assert.equal(m.native, true);
      assert.deepEqual(m.authors, ['x', 'y']);
      assert.equal(HZ.parseModManifest('id = "b"\n').native, false);

      const scanned = HZ.scanInstanceMods(inst);
      assert.equal(scanned.length, 2);
      const nm = scanned.find((x) => x.id === 'first_person_body');
      assert.ok(nm);
      assert.equal(nm.native, true);
      assert.equal(nm.enabled, false);
      assert.equal(nm.file, 'horizon-native-mods/first_person_body');
      const cm = scanned.find((x) => x.id === 'blockseed');
      assert.equal(cm.native, false);
      assert.equal(cm.enabled, true);
      assert.equal(HZ.pendingMods('不存在的版本').mods.length, 0);
      assert.equal(HZ.scanInstanceMods('不存在').length, 0);
      assert.equal(HZ.scanInstanceMods('../越权').length, 0);

      HZ.setModEnabled(inst, 'first_person_body', true);
      assert.equal(HZ.readModsTxt(inst).get('first_person_body'), true);
      assert.equal(HZ.readModsTxt(inst).get('blockseed'), true);
      HZ.setModEnabled(inst, 'first_person_body', false);
      assert.equal(HZ.readModsTxt(inst).get('first_person_body'), false);

      const src = path.join(tmpRoot, 'hz-src-native.hmod');
      fs.writeFileSync(src, 'fake');
      const placed = HZ.placeModFile(inst, { proj: { id: 'first_person_body', name: 'First Person Body', kind: 'native-mod' }, manifest: { id: 'first_person_body', name: 'First Person Body', version: '3.0.1', native: true }, sourcePath: src, fileName: 'first_person_body-3.0.1.hmod', version: '3.0.1', sha256: 'abc' });
      assert.equal(placed.file, 'horizon-native-mods/first_person_body-3.0.1.hmod');
      assert.equal(placed.native, true);
      assert.equal(HZ.readModsTxt(inst).get('first_person_body'), true);
      const br = JSON.parse(fs.readFileSync(path.join(idir, 'mod-browser.json'), 'utf8'));
      const e = br.entries.find((x) => x.project === 'first_person_body');
      assert.ok(e);
      assert.equal(e.file, 'horizon-native-mods/first_person_body-3.0.1.hmod');
      assert.equal(e.checksum, 'SHA-256:abc');
      assert.equal(br.entries.filter((x) => x.project === 'blockseed').length, 1);

      const src2 = path.join(tmpRoot, 'hz-src-content.hmod');
      fs.writeFileSync(src2, 'fake2');
      const placed2 = HZ.placeModFile(inst, { proj: { id: 'blockseed', name: 'Blockseed' }, manifest: { id: 'blockseed', version: '1.0.4', native: false }, sourcePath: src2, fileName: 'anything.bin', version: '1.0.4', sha256: 'def' });
      assert.equal(placed2.file, 'horizon-mods/blockseed.hmod');
      assert.equal(placed2.native, false);
      const br2 = JSON.parse(fs.readFileSync(path.join(idir, 'mod-browser.json'), 'utf8'));
      assert.equal(br2.entries.length, 2);
      assert.equal(br2.entries.find((x) => x.project === 'blockseed').version, '1.0.4');

      assert.equal(await HZ.installModFromMirror({ id: 'x', kind: 'shader' }, { instance: inst }, () => {}), null);
    } finally {
      process.env.APPDATA = prevAppData;
    }
  });

  test('平台运行时资产：Windows 使用 zip 与 horizon-launcher.exe', () => {
    const a = HZ.platformAsset();
    if (process.platform === 'win32') {
      assert.match(a.name, /^horizon-launcher-windows-(x64|arm64)\.zip$/);
      assert.equal(a.exe, 'horizon-launcher.exe');
      assert.equal(a.kind, 'zip');
    }
    assert.equal(typeof HZ.runtimeRoot(), 'string');
    assert.ok(HZ.runtimeRoot().endsWith(path.join('horizon', 'runtime')));
  });

  test('夜间构建列表：从 GitHub Releases 映射为日期版本并去重（同一天优先滚动 nightly）', async () => {
    const origFetch = global.fetch;
    try {
      const page1 = [
        { tag_name: 'launcher@0.2.177', name: 'Horizon Launcher 0.2.177', published_at: '2026-12-31T00:00:00Z', prerelease: false, assets: [] },
        { tag_name: 'nightly', name: 'Nightly 2026-12-31 · b7fad5b', published_at: '2026-12-31T03:00:00Z', prerelease: false, target_commitish: 'main' },
        { tag_name: 'nightly-2026-12-31-deadbee', name: 'Nightly 2026-12-31 · deadbee', published_at: '2026-12-31T01:00:00Z', prerelease: true, target_commitish: 'main' },
        { tag_name: 'nightly-2026-12-30-66610a2', name: 'Nightly 2026-12-30 · 66610a2', published_at: '2026-12-30T03:00:00Z', prerelease: true, target_commitish: 'main' },
        { tag_name: 'nightly-2026-12-29', name: 'Nightly build', published_at: '2026-12-29T03:00:00Z', prerelease: true, target_commitish: 'fbf1ec3abcdef' },
        { tag_name: 'some-other-release', name: 'Other', published_at: '2026-12-28T00:00:00Z', prerelease: false },
      ];
      global.fetch = async () => new Response(JSON.stringify(page1), { status: 200, headers: { 'content-type': 'application/json' } });
      const list = await HZ.listVersions({ force: true });
      assert.equal(list.length, 3);
      assert.deepEqual(list.map((v) => v.version), ['2026-12-31', '2026-12-30', '2026-12-29']);
      assert.equal(list[0].ghTag, 'nightly');
      assert.equal(list[0].label, 'Nightly 2026-12-31 · b7fad5b');
      assert.equal(list[0].build, 'b7fad5b');
      assert.equal(list[0].stable, true);
      assert.equal(list[1].ghTag, 'nightly-2026-12-30-66610a2');
      assert.equal(list[1].prerelease, true);
      assert.equal(list[1].build, '66610a2');
      assert.equal(list[2].build, 'fbf1ec3');
    } finally {
      global.fetch = origFetch;
    }
  });

  test('实验性：基岩版并入版本列表后以 Bedrock / BedrockPre 出现，并在其它版本文件夹也显示', () => {
    const Bedrock = require(path.join(ROOT, 'src/main/lib/bedrock'));
    const VH = require(path.join(ROOT, 'src/main/lib/versionhub'));
    const prev = Store.getConfig().bedrockAsVersion;
    try {
      Store.setConfig({ bedrockAsVersion: false });
      assert.ok(!M.listInstalled().some((v) => v.loader === 'bedrock'), '关闭时不应出现基岩版');
      Store.setConfig({ bedrockAsVersion: true });
      Bedrock.writeStatusCache({
        installed: true, version: '1.26.7101.0', name: 'Microsoft.MinecraftUWP', path: 'C:/x',
        editions: [
          { kind: 'release', name: 'Microsoft.MinecraftUWP', version: '1.26.7101.0', path: 'C:/x', packageFamilyName: 'Microsoft.MinecraftUWP_8wekyb3d8bbwe', appId: 'Game' },
          { kind: 'beta', name: 'Microsoft.MinecraftWindowsBeta', version: '1.27.22.0', path: 'C:/y', packageFamilyName: 'Microsoft.MinecraftWindowsBeta_8wekyb3d8bbwe', appId: 'Game' },
        ],
      });
      const list = M.listInstalled();
      const bd = list.find((v) => v.id === 'Bedrock');
      const pre = list.find((v) => v.id === 'BedrockPre');
      assert.ok(bd, '开启后应出现 Bedrock');
      assert.ok(pre, '开启后应出现 BedrockPre');
      assert.equal(bd.loader, 'bedrock');
      assert.equal(bd.virtual, 'bedrock');
      assert.equal(bd.gameVersion, '1.26.7101.0');
      assert.equal(pre.loader, 'bedrock');
      assert.equal(pre.virtual, 'bedrock');
      assert.equal(pre.gameVersion, '1.27.22.0');
      assert.equal(M.isInstalled('Bedrock'), true);
      assert.equal(M.isInstalled('BedrockPre'), true);
      const folders = VH.listFolders().folders;
      for (const fo of folders) {
        assert.ok(fo.versions.some((v) => v.id === 'Bedrock'), '文件夹 ' + fo.label + ' 应显示 Bedrock');
        assert.ok(fo.versions.some((v) => v.id === 'BedrockPre'), '文件夹 ' + fo.label + ' 应显示 BedrockPre');
      }
    } finally {
      Store.setConfig({ bedrockAsVersion: prev });
      try { Bedrock.writeStatusCache({ installed: false }); } catch { /* ignore */ }
    }
  });
});

// ---------------- 基岩版多版本引擎（LeviLauncher CLI，实验性） ----------------
group('基岩版多版本引擎（LeviLauncher CLI）', () => {
  const BL = require(path.join(ROOT, 'src/main/lib/bedrocklevi'));

  test('默认关闭：bedrockEngine 默认 false，引擎未下载时 status 返回未安装', async () => {
    const prev = Store.getConfig().bedrockEngine;
    try {
      assert.equal(Store.DEFAULT_CONFIG.bedrockEngine, false);
      Store.setConfig({ bedrockEngine: false });
      assert.equal(BL.isEnabled(), false);
      const st = await BL.status();
      assert.equal(st.engine.installed, false);
      assert.deepEqual(st.instances, []);
      assert.equal(st.account, null);
    } finally {
      Store.setConfig({ bedrockEngine: prev });
    }
  });

  test('引擎来源：官方仓库、固定标签、SHA-256 校验与镜像候选', () => {
    assert.equal(BL.ENGINE_REPO, 'LiteLDev/LeviLauncher');
    assert.match(BL.ENGINE_URL, /^https:\/\/github\.com\/LiteLDev\/LeviLauncher\/releases\/download\/v[0-9.]+\/LeviLauncher\.exe$/);
    assert.match(BL.ENGINE_SHA, /^[0-9a-f]{64}$/);
    assert.ok(BL.ENGINE_SIZE > 30 * 1024 * 1024);
    assert.ok(HZ.mirrorCandidates(BL.ENGINE_URL).length >= 2, 'GitHub 资源应有镜像候选');
    assert.ok(BL.enginePath().endsWith(path.join('bedrock-engine', 'LeviLauncher.exe')));
  });

  test('实例名称校验：拒绝空、过长与非法字符', () => {
    assert.equal(BL._validateName('  1.21.60-生存  '), '1.21.60-生存');
    assert.throws(() => BL._validateName(''), /请输入实例名称/);
    assert.throws(() => BL._validateName('a'.repeat(49)), /48/);
    assert.throws(() => BL._validateName('a/b'), /不能包含/);
    assert.throws(() => BL._validateName('-abc'), /不能包含/);
    assert.throws(() => BL._validateName('abc.'), /不能包含/);
  });

  test('错误解析：stderr JSON error.message + hint，无 JSON 时取最后一行并清理 ANSI', () => {
    const esc = String.fromCharCode(27);
    const pe = BL._parseErrorPayload(`${esc}[31m{"error":{"code":"ERR_INSTANCE_NOT_FOUND","message":"instance not found","hint":"check name"}}${esc}[0m\n`, '');
    assert.equal(pe.code, 'ERR_INSTANCE_NOT_FOUND');
    assert.equal(pe.message, 'instance not found（check name）');
    const pe2 = BL._parseErrorPayload('first line\nlast line\n', '');
    assert.equal(pe2.message, 'last line');
    assert.equal(pe2.code, '');
  });

  test('参数校验：安装版本号 / 模组标识 / 模组操作在调用引擎前拦截', async () => {
    await assert.rejects(() => BL.installBuild({ version: 'bad version' }), /版本号无效/);
    await assert.rejects(() => BL.installMod({ instance: 'x', pkg: 'not a pkg' }), /模组标识无效/);
    await assert.rejects(() => BL.modAction({ instance: 'x', ref: 'r', action: 'boom' }), /不支持的模组操作/);
    await assert.rejects(() => BL.modAction({ instance: 'x', ref: '-i', action: 'remove' }), /参数无效/);
    await assert.rejects(() => BL.importFiles({ instance: 'x', files: [] }), /没有可导入的文件/);
    await assert.rejects(() => BL.launch('bad/name'), /不能包含/);
  });

  test('安装参数：GDK / UWP 透传 --type，UWP 不传 --loader（放宽前端登录限制）', async () => {
    const os = require('os');
    const probe = path.join(os.tmpdir(), 'spruce-levi-args-probe.js');
    fs.writeFileSync(probe, 'process.stdout.write(JSON.stringify(process.argv.slice(2)))');
    const prevArgs = process.env.SPRUCE_LEVI_TEST_ARGS;
    const prevExe = process.env.SPRUCE_LEVI_EXE;
    process.env.SPRUCE_LEVI_TEST_ARGS = probe;
    process.env.SPRUCE_LEVI_EXE = process.execPath;
    try {
      const g = await BL.installBuild({ version: '1.26.71.01', type: 'gdk', loader: true });
      assert.ok(g.includes('--type') && g.includes('gdk') && g.includes('--loader'), 'GDK 应传 --type gdk 与 --loader');
      const u = await BL.installBuild({ version: '1.21.114.1', type: 'uwp', loader: true });
      assert.ok(u.includes('--type') && u.includes('uwp') && !u.includes('--loader'), 'UWP 应传 --type uwp 且不传 --loader');
      const d = await BL.installBuild({ version: '1.26.71.01', loader: false });
      assert.ok(!d.includes('--type') && !d.includes('--loader'), '未指定类型时不传 --type');
    } finally {
      if (prevArgs === undefined) delete process.env.SPRUCE_LEVI_TEST_ARGS; else process.env.SPRUCE_LEVI_TEST_ARGS = prevArgs;
      if (prevExe === undefined) delete process.env.SPRUCE_LEVI_EXE; else process.env.SPRUCE_LEVI_EXE = prevExe;
      try { fs.rmSync(probe, { force: true }); } catch { /* ignore */ }
    }
  });
});

group('新式菜单（衣柜皮肤 / YesSteveModel 模型 / 游玩记录 / 3D 玩家模型）', () => {
  // 衣柜模块在加载时会 require('adm-zip')，这里临时放行（并恢复原状，避免影响其它还在进行中的 ZIP 用例）
  const prevAllowZip = allowAdmZip;
  allowAdmZip = true;
  const Wardrobe = require(path.join(ROOT, 'src/main/lib/wardrobe'));
  allowAdmZip = prevAllowZip;
  const PlayLog = require(path.join(ROOT, 'src/main/lib/playlog'));
  const vm = require('vm');
  const M3D = (() => {
    const ctx = { window: {} };
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'src/renderer/js/model3d.js'), 'utf8'), ctx);
    return ctx.window.Model3D;
  })();
  const M3I = M3D._internal;

  // ---- 最小 PNG 编码（8 位 RGBA、非隔行），可在 (54,20) 留透明像素模拟纤细皮肤 ----
  const crcTable = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n += 1) {
      let c = n;
      for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c >>> 0;
    }
    return t;
  })();
  function crc32(buf) {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i += 1) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }
  function pngChunk(type, data) {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body), 0);
    return Buffer.concat([len, body, crc]);
  }
  function makePng(w, h, opts = {}) {
    const rgba = Buffer.alloc(w * h * 4);
    for (let i = 0; i < w * h; i += 1) {
      rgba[i * 4] = (i * 37) & 255;
      rgba[i * 4 + 1] = (i * 91) & 255;
      rgba[i * 4 + 2] = (i * 53) & 255;
      rgba[i * 4 + 3] = 255;
    }
    if (opts.slim && w >= 64 && h >= 64) {
      const x = Math.floor((54 * w) / 64);
      const y = Math.floor((20 * h) / 64);
      rgba[(y * w + x) * 4 + 3] = 0;
    }
    const stride = w * 4;
    const raw = Buffer.alloc(h * (stride + 1));
    for (let y = 0; y < h; y += 1) rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(w, 0);
    ihdr.writeUInt32BE(h, 4);
    ihdr[8] = 8;
    ihdr[9] = 6;
    return Buffer.concat([
      Buffer.from('89504e470d0a1a0a', 'hex'),
      pngChunk('IHDR', ihdr),
      pngChunk('IDAT', zlib.deflateSync(raw)),
      pngChunk('IEND', Buffer.alloc(0)),
    ]);
  }

  const GEO_TEST = {
    format_version: '1.12.0',
    'minecraft:geometry': [{
      description: { identifier: 'geometry.test', texture_width: 64, texture_height: 64 },
      bones: [
        { name: 'root', pivot: [0, 0, 0], cubes: [{ origin: [-4, 0, -2], size: [8, 12, 4], uv: [0, 0] }] },
        { name: 'arm', parent: 'root', pivot: [4, 12, 0], rotation: [0, 0, -90], cubes: [{ origin: [4, 12, -2], size: [4, 12, 4], uv: [16, 16] }] },
      ],
    }],
  };

  const makeYsmFixture = () => {
    const root = fs.mkdtempSync(path.join(tmpRoot, 'nh-ysm-'));
    const vid = 'YSM-Hero';
    const ysmRoot = path.join(root, 'versions', vid, 'config', 'yes_steve_model');
    const custom = path.join(ysmRoot, 'custom');
    fs.mkdirSync(custom, { recursive: true });
    // 文件夹模型 Hero：ysm.json 元数据 + 主几何 + textures/main.png
    const hero = path.join(custom, 'Hero');
    fs.mkdirSync(path.join(hero, 'textures'), { recursive: true });
    fs.writeFileSync(path.join(hero, 'ysm.json'), JSON.stringify({
      metadata: { name: '森林游侠', authors: [{ name: '云杉工坊' }] },
      properties: { default_texture: 'main' },
      files: { player: { model: { main: 'main.json' }, texture: ['textures/main.png'] } },
    }));
    fs.writeFileSync(path.join(hero, 'main.json'), JSON.stringify(GEO_TEST));
    fs.writeFileSync(path.join(hero, 'textures', 'main.png'), makePng(64, 64));
    // 嵌套文件夹模型（只有 main.json，没有 ysm.json）
    const mage = path.join(custom, 'pack', 'Mage');
    fs.mkdirSync(mage, { recursive: true });
    fs.writeFileSync(path.join(mage, 'main.json'), JSON.stringify(GEO_TEST));
    fs.writeFileSync(path.join(mage, 'main.png'), makePng(64, 64));
    // 加密 .ysm（YSGP 头 + 明文 Metadata）
    fs.writeFileSync(path.join(custom, '博丽灵梦.ysm'),
      '\uFEFFYSGP\r\n----- [ Metadata ] -----\r\n<name> 博丽灵梦\r\n<author>\r\n  <name> 碎de帆\r\n</author>\r\n<license> CC-BY-NC-SA 4.0 </license>\r\n\u0000\u0001\u0002encrypted');
    // 压缩包模型 星界旅者.zip
    const z = new RealAdmZip();
    z.addFile('星界旅者/ysm.json', Buffer.from(JSON.stringify({
      metadata: { name: '星界旅者', authors: [{ name: 'Momo' }] },
      files: { player: { model: { main: 'main.json' }, texture: ['main.png'] } },
    })));
    z.addFile('星界旅者/main.json', Buffer.from(JSON.stringify(GEO_TEST)));
    z.addFile('星界旅者/main.png', makePng(64, 64));
    z.writeZip(path.join(custom, '星界旅者.zip'));
    return { root, vid, ysmRoot, custom };
  };

  test('皮肤 PNG 识别、合法尺寸与纤细/旧版判定', () => {
    for (const [w, h] of [[64, 64], [64, 32], [128, 128], [128, 64]]) {
      const info = Wardrobe.pngInfo(makePng(w, h));
      assert.deepEqual(info, { width: w, height: h });
      assert.equal(Wardrobe.validSkinSize(info.width, info.height), true, `${w}×${h} 应合法`);
    }
    for (const [w, h] of [[0, 0], [32, 32], [64, 48], [63, 64], [128, 96]]) {
      assert.equal(Wardrobe.validSkinSize(w, h), false, `${w}×${h} 不应合法`);
    }
    assert.equal(Wardrobe.pngInfo(Buffer.from('not a png')), null);
    assert.equal(Wardrobe.pngInfo(Buffer.alloc(4)), null);
    assert.equal(Wardrobe.detectVariant(makePng(64, 64), 64, 64), 'classic');
    assert.equal(Wardrobe.detectVariant(makePng(64, 64, { slim: true }), 64, 64), 'slim');
    assert.equal(Wardrobe.detectVariant(makePng(128, 128, { slim: true }), 128, 128), 'slim');
    assert.equal(Wardrobe.detectVariant(makePng(64, 32, { slim: true }), 64, 32), 'classic', '64×32 旧版皮肤没有第二层，按经典处理');
  });

  test('衣柜导入 / 列表 / 选择 / 删除（中文名、纤细、旧版、重名）', () => {
    const dir = fs.mkdtempSync(path.join(tmpRoot, 'nh-skins-'));
    const classicPng = path.join(dir, 'classic.png');
    const slimPng = path.join(dir, 'slim.png');
    const legacyPng = path.join(dir, 'legacy.png');
    fs.writeFileSync(classicPng, makePng(64, 64));
    fs.writeFileSync(slimPng, makePng(64, 64, { slim: true }));
    fs.writeFileSync(legacyPng, makePng(64, 32));

    const r1 = Wardrobe.importSkin({ filePath: classicPng, name: '森林探险' });
    assert.equal(r1.file, '森林探险.png');
    assert.equal(r1.variant, 'classic');
    assert.equal(r1.width, 64);
    assert.equal(r1.height, 64);
    assert.ok(fs.existsSync(path.join(Wardrobe.skinsDir(), '森林探险.png')), '中文文件名应原样落盘');
    const r2 = Wardrobe.importSkin({ filePath: slimPng, name: '薄荷纤细' });
    assert.equal(r2.variant, 'slim');
    const r3 = Wardrobe.importSkin({ filePath: legacyPng, name: '旧版复古' });
    assert.equal(r3.variant, 'classic');
    assert.equal(r3.height, 32);
    const r4 = Wardrobe.importSkin({ filePath: classicPng, name: '森林探险' });
    assert.equal(r4.file, '森林探险-2.png', '同名导入自动追加序号');

    let list = Wardrobe.listSkins();
    assert.equal(list.length, 4);
    assert.equal(list.find((s) => s.file === '旧版复古.png').legacy, true);
    assert.equal(list.find((s) => s.file === '森林探险.png').legacy, false);
    assert.ok(list.every((s) => s.dataUrl.startsWith('data:image/png;base64,')));

    // 选择 / 取消选择（中文文件名能对上）
    assert.equal(Wardrobe.selectSkin('薄荷纤细.png').selectedSkin, '薄荷纤细.png');
    assert.throws(() => Wardrobe.selectSkin('不存在.png'), /没有这件皮肤/);
    assert.equal(Wardrobe.selectSkin('').selectedSkin, '');

    // 删除：磁盘文件与索引一起清掉，已删除的不能再选中
    const rm = Wardrobe.removeSkin('薄荷纤细.png');
    assert.equal(rm.skins.some((s) => s.file === '薄荷纤细.png'), false);
    assert.equal(fs.existsSync(path.join(Wardrobe.skinsDir(), '薄荷纤细.png')), false);
    assert.throws(() => Wardrobe.selectSkin('薄荷纤细.png'), /没有这件皮肤/);
    assert.equal(Wardrobe.removeSkin('不存在.png').skins.length, 3);
    assert.equal(fs.existsSync(Wardrobe.indexFile()), true);
    list = Wardrobe.listSkins();
    assert.equal(list.length, 3);
  });

  test('导入校验：空路径、不存在、非 PNG、尺寸不对都会报错', () => {
    const dir = fs.mkdtempSync(path.join(tmpRoot, 'nh-bad-'));
    const txt = path.join(dir, 'fake.png');
    fs.writeFileSync(txt, 'hello');
    assert.throws(() => Wardrobe.importSkin({}), /请选择要导入的皮肤/);
    assert.throws(() => Wardrobe.importSkin({ filePath: path.join(dir, 'none.png') }), /读取皮肤文件失败/);
    assert.throws(() => Wardrobe.importSkin({ filePath: txt }), /不是有效的 PNG/);
    const bad = path.join(dir, 'bad.png');
    fs.writeFileSync(bad, makePng(32, 32));
    assert.throws(() => Wardrobe.importSkin({ filePath: bad }), /64×64 或 64×32/);
  });

  test('磁盘同步补入索引与文件名清洗', () => {
    const dir = Wardrobe.skinsDir();
    fs.writeFileSync(path.join(dir, '手动放入.png'), makePng(64, 64, { slim: true }));
    fs.writeFileSync(path.join(dir, '坏图.png'), Buffer.from('not png'));
    const list = Wardrobe.listSkins();
    const hit = list.find((s) => s.file === '手动放入.png');
    assert.ok(hit, '手动放进衣柜的 PNG 应自动补入');
    assert.equal(hit.variant, 'slim');
    assert.equal(hit.name, '手动放入');
    assert.equal(list.some((s) => s.file === '坏图.png'), false, '无效图片不进入衣柜');
    assert.equal(Wardrobe.safeName('a/b\\c:d*e?f"g<h>i|j', 'x'), 'a_b_c_d_e_f_g_h_i_j');
    assert.equal(Wardrobe.safeName('..隐藏', 'x'), '隐藏');
    assert.equal(Wardrobe.safeName('   ', 'fallback'), 'fallback');
    assert.equal(Wardrobe.safeName('博丽灵梦', 'x'), '博丽灵梦');
  });

  test('加密 .ysm 明文元数据解析（名称 / 作者）', () => {
    const dir = fs.mkdtempSync(path.join(tmpRoot, 'nh-ysmmeta-'));
    const enc = path.join(dir, 'Hakurei_Reimu.ysm');
    fs.writeFileSync(enc, '\uFEFFYSGP\r\n----- [ Metadata ] -----\r\n<name> 博丽灵梦\r\n<author>\r\n  <name> 碎de帆\r\n</author>\r\n<license> CC-BY-NC-SA 4.0 </license>\r\n\u0000\u0001\u0002encrypted-bytes');
    assert.deepEqual(Wardrobe.parseYsmTextMeta(enc), { name: '博丽灵梦', author: '碎de帆' });
    const plain = path.join(dir, 'plain.ysm');
    fs.writeFileSync(plain, 'not ysm at all');
    assert.equal(Wardrobe.parseYsmTextMeta(plain), null);
    const noMeta = path.join(dir, 'nometa.ysm');
    fs.writeFileSync(noMeta, 'YSGP\r\nno metadata here');
    assert.equal(Wardrobe.parseYsmTextMeta(noMeta), null);
    assert.equal(Wardrobe.parseYsmTextMeta(path.join(dir, 'missing.ysm')), null);
  });

  test('YSM 模型扫描：文件夹 / 嵌套文件夹 / .zip / 加密 .ysm', () => {
    const fx = makeYsmFixture();
    const models = Wardrobe.listYsmModels(fx.ysmRoot);
    assert.deepEqual(
      models.map((m) => m.id).sort(),
      ['custom/Hero', 'custom/pack/Mage', 'custom/博丽灵梦.ysm', 'custom/星界旅者.zip'].sort()
    );
    const hero = models.find((m) => m.id === 'custom/Hero');
    assert.equal(hero.kind, 'folder');
    assert.equal(hero.name, '森林游侠');
    assert.equal(hero.author, '云杉工坊');
    assert.equal(hero.hasGeometry, true);
    assert.equal(hero.folder, 'custom');
    const mage = models.find((m) => m.id === 'custom/pack/Mage');
    assert.equal(mage.kind, 'folder');
    assert.equal(mage.name, 'Mage');
    assert.equal(mage.author, '');
    assert.equal(mage.hasGeometry, true);
    const reimu = models.find((m) => m.id === 'custom/博丽灵梦.ysm');
    assert.equal(reimu.kind, 'ysm');
    assert.equal(reimu.name, '博丽灵梦');
    assert.equal(reimu.author, '碎de帆');
    assert.equal(reimu.encrypted, true);
    assert.equal(reimu.hasGeometry, false);
    const star = models.find((m) => m.id === 'custom/星界旅者.zip');
    assert.equal(star.kind, 'zip');
    assert.equal(star.name, '星界旅者');
    assert.equal(star.author, 'Momo');
    assert.equal(star.prefix, '星界旅者/');
    assert.equal(star.encrypted, false);
    // 没有 YSM 目录 / 空目录时返回空列表
    assert.deepEqual(Wardrobe.listYsmModels(path.join(tmpRoot, 'no-such-ysm')), []);
  });

  test('YSM 模型数据读取（ysmData）与选择（selectYsm）', () => {
    const fx = makeYsmFixture();
    const prevCfg = Store.getConfig();
    const prevGameDir = prevCfg.gameDir;
    const prevIso = prevCfg.versionIsolation;
    Store.setConfig({ gameDir: fx.root, versionIsolation: true });
    try {
    const dHero = Wardrobe.ysmData({ versionId: fx.vid, id: 'custom/Hero' });
    assert.equal(dHero.kind, 'folder');
    assert.equal(dHero.name, '森林游侠');
    assert.equal(dHero.author, '云杉工坊');
    assert.ok(dHero.geometry && Array.isArray(dHero.geometry['minecraft:geometry']));
    assert.ok(dHero.texture.startsWith('data:image/png;base64,'));
    assert.equal(dHero.textureWidth, 64);
    assert.equal(dHero.textureHeight, 64);

    const dMage = Wardrobe.ysmData({ versionId: fx.vid, id: 'custom/pack/Mage' });
    assert.equal(dMage.kind, 'folder');
    assert.ok(dMage.geometry, '只有 main.json 的文件夹模型也能读到几何');
    assert.ok(dMage.texture.startsWith('data:image/png;base64,'), '缺少 ysm.json 时兜底使用目录内 main.png');

    const dStar = Wardrobe.ysmData({ versionId: fx.vid, id: 'custom/星界旅者.zip' });
    assert.equal(dStar.kind, 'zip');
    assert.equal(dStar.name, '星界旅者');
    assert.ok(dStar.geometry && dStar.texture.startsWith('data:image/png;base64,'));

    const dReimu = Wardrobe.ysmData({ versionId: fx.vid, id: 'custom/博丽灵梦.ysm' });
    assert.deepEqual(dReimu, { id: 'custom/博丽灵梦.ysm', name: '博丽灵梦', author: '碎de帆', kind: 'ysm', unsupported: true });
    assert.throws(() => Wardrobe.ysmData({ versionId: fx.vid, id: 'custom/nope' }), /找不到这个 YSM 模型/);

    const sel = Wardrobe.selectYsm({ versionId: fx.vid, id: 'custom/Hero' });
      assert.equal(sel.selectedYsm, 'custom/Hero');
      assert.equal(sel.models.length, 4);
      assert.throws(() => Wardrobe.selectYsm({ versionId: fx.vid, id: 'custom/不存在' }), /没有这个 YSM 模型/);
    } finally {
      Store.setConfig({ gameDir: prevGameDir, versionIsolation: prevIso });
    }
  });

  test('YSM 模型导入：文件夹 / .ysm / .zip，拦截非法压缩包与不支持的文件', () => {
    const fx = makeYsmFixture();
    const prevCfg = Store.getConfig();
    const prevGameDir = prevCfg.gameDir;
    const prevIso = prevCfg.versionIsolation;
    Store.setConfig({ gameDir: fx.root, versionIsolation: true });
    try {
    const src = fs.mkdtempSync(path.join(tmpRoot, 'nh-ysmsrc-'));
    // 文件夹
    const folderSrc = path.join(src, 'NewHero');
    fs.mkdirSync(folderSrc, { recursive: true });
    fs.writeFileSync(path.join(folderSrc, 'ysm.json'), JSON.stringify({ metadata: { name: '新英雄', authors: [{ name: '测试员' }] } }));
    fs.writeFileSync(path.join(folderSrc, 'main.json'), JSON.stringify(GEO_TEST));
    fs.writeFileSync(path.join(folderSrc, 'main.png'), makePng(64, 64));
    const r1 = Wardrobe.importYsm({ versionId: fx.vid, paths: [folderSrc] });
    assert.deepEqual(r1.imported, ['NewHero']);
    assert.ok(fs.existsSync(path.join(fx.custom, 'NewHero', 'ysm.json')));
    assert.ok(r1.models.some((m) => m.id === 'custom/NewHero' && m.name === '新英雄' && m.author === '测试员'));
    // 同名文件夹再导入 → 自动加 -2
    const r1b = Wardrobe.importYsm({ versionId: fx.vid, paths: [folderSrc] });
    assert.deepEqual(r1b.imported, ['NewHero-2']);

    // .ysm 文件
    const ysmSrc = path.join(src, 'Reimu2.ysm');
    fs.writeFileSync(ysmSrc, '\uFEFFYSGP\r\n----- [ Metadata ] -----\r\n<name> 博丽灵梦\r\n<author>\r\n  <name> 碎de帆\r\n</author>\r\n<license> CC-BY-NC-SA 4.0 </license>\r\n\u0000encrypted');
    const r2 = Wardrobe.importYsm({ versionId: fx.vid, paths: [ysmSrc] });
    assert.deepEqual(r2.imported, ['Reimu2.ysm']);
    assert.ok(fs.existsSync(path.join(fx.custom, 'Reimu2.ysm')));
    const importedReimu = r2.models.find((m) => m.id === 'custom/Reimu2.ysm');
    assert.equal(importedReimu.name, '博丽灵梦');
    assert.equal(importedReimu.author, '碎de帆');
    assert.equal(importedReimu.encrypted, true);
    const r2b = Wardrobe.importYsm({ versionId: fx.vid, paths: [ysmSrc] });
    assert.deepEqual(r2b.imported, ['Reimu2-2.ysm']);

    // 合法的 .zip 模型包
    const zipSrc = path.join(src, 'GoodPack.zip');
    const z = new RealAdmZip();
    z.addFile('GoodPack/ysm.json', Buffer.from(JSON.stringify({
      metadata: { name: '压缩包英雄', authors: [{ name: '打包员' }] },
      files: { player: { model: { main: 'main.json' }, texture: ['main.png'] } },
    })));
    z.addFile('GoodPack/main.json', Buffer.from(JSON.stringify(GEO_TEST)));
    z.addFile('GoodPack/main.png', makePng(64, 64));
    z.writeZip(zipSrc);
    const r3 = Wardrobe.importYsm({ versionId: fx.vid, paths: [zipSrc], mode: 'file' });
    assert.deepEqual(r3.imported, ['GoodPack.zip']);
    assert.ok(r3.models.some((m) => m.id === 'custom/GoodPack.zip' && m.name === '压缩包英雄' && m.author === '打包员'));

    // 没有 ysm.json / main.json 的压缩包被拒绝，且不会落盘
    const badZip = path.join(src, 'Bad.zip');
    const zb = new RealAdmZip();
    zb.addFile('readme.txt', Buffer.from('nothing here'));
    zb.writeZip(badZip);
    assert.throws(() => Wardrobe.importYsm({ versionId: fx.vid, paths: [badZip] }), /没有找到 ysm\.json/);
    assert.equal(fs.existsSync(path.join(fx.custom, 'Bad.zip')), false);
    // 不支持的文件类型
    const txt = path.join(src, 'note.txt');
    fs.writeFileSync(txt, 'x');
    assert.throws(() => Wardrobe.importYsm({ versionId: fx.vid, paths: [txt] }), /不支持的模型文件/);
    // 空导入
      assert.throws(() => Wardrobe.importYsm({ versionId: fx.vid, paths: [] }), /没有导入任何 YSM 模型/);
    } finally {
      Store.setConfig({ gameDir: prevGameDir, versionIsolation: prevIso });
    }
  });

  test('实例上下文：YSM 实例显示模型、无 YSM 实例恢复正常，模组 jar 也能启用 YSM', () => ({
    // 用惰性 thenable 推迟到测试链真正轮到自己时再改共享配置，避免与其它异步用例互相干扰
    then(resolve, reject) {
      (async () => {
        const fx = makeYsmFixture();
        const prevCfg = Store.getConfig();
        const prevGameDir = prevCfg.gameDir;
        const prevIso = prevCfg.versionIsolation;
        Store.setConfig({ gameDir: fx.root, versionIsolation: true });
        try {
          const ctx1 = await Wardrobe.context({ versionId: fx.vid });
      assert.equal(ctx1.ysm.hasYsm, true);
      assert.equal(ctx1.ysm.dir, fx.ysmRoot);
      assert.equal(ctx1.ysm.modJar, false);
      assert.equal(ctx1.ysm.models.length, 4);
      assert.ok(ctx1.ysm.models.some((m) => m.id === 'custom/Hero'));
      assert.ok(ctx1.ysm.models.some((m) => m.id === ctx1.ysm.selected), '默认选中的模型应在列表内');

      // 切到没有 YSM 的实例：恢复正常皮肤模式
      const plainDir = path.join(fx.root, 'versions', 'Steve');
      fs.mkdirSync(path.join(plainDir, 'mods'), { recursive: true });
      const ctx2 = await Wardrobe.context({ versionId: 'Steve' });
      assert.equal(ctx2.ysm.hasYsm, false);
      assert.equal(ctx2.ysm.modJar, false);
      assert.deepEqual(ctx2.ysm.models, []);
      assert.equal(ctx2.ysm.selected, '');
      assert.equal(Wardrobe.hasYsmMod(plainDir), false);
      assert.equal(Wardrobe.hasYsmMod(path.join(fx.root, 'versions', fx.vid)), false);

      // 只装了 YesSteveModel 模组 jar、还没有模型文件夹时也算启用 YSM
      fs.writeFileSync(path.join(plainDir, 'mods', 'YesSteveModel-2.3.0-neoforge.jar'), 'jar');
      const ctx3 = await Wardrobe.context({ versionId: 'Steve' });
      assert.equal(ctx3.ysm.hasYsm, true);
      assert.equal(ctx3.ysm.modJar, true);
      assert.deepEqual(ctx3.ysm.models, []);
      assert.equal(Wardrobe.hasYsmMod(plainDir), true);
      // 其它模组 jar 不会被误判为 YSM
      fs.rmSync(path.join(plainDir, 'mods', 'YesSteveModel-2.3.0-neoforge.jar'), { force: true });
          fs.writeFileSync(path.join(plainDir, 'mods', 'sodium-fabric-0.6.0.jar'), 'jar');
          assert.equal(Wardrobe.hasYsmMod(plainDir), false);
        } finally {
          Store.setConfig({ gameDir: prevGameDir, versionIsolation: prevIso });
        }
      })().then(resolve, reject);
    },
  }));

  test('游玩记录：按天累计、3 秒内忽略与进行中状态', () => {
    const t0 = new Date(2026, 0, 1, 12, 0, 0).getTime();
    const t1 = new Date(2026, 0, 2, 9, 30, 0).getTime();
    PlayLog.active.clear();
    assert.equal(PlayLog.begin('', t0), false);
    assert.equal(PlayLog.begin('  ', t0), false);
    assert.equal(PlayLog.begin('Steve', t0), true);
    assert.equal(PlayLog.isActive('Steve'), true);
    assert.equal(PlayLog.isActive('Other'), false);
    // 同实例重复 begin 不重置开始时间
    PlayLog.begin('Steve', t0 + 10000);
    const e1 = PlayLog.end('Steve', t0 + 65000);
    assert.equal(e1.day, PlayLog.dateKey(t0));
    assert.equal(e1.day, '2026-01-01');
    assert.equal(e1.seconds, 65);
    assert.equal(PlayLog.isActive('Steve'), false);
    assert.equal(PlayLog.end('Steve', t0 + 70000), null, '已结束后再 end 返回 null');
    assert.equal(PlayLog.end('', t0), null);

    // 不足 3 秒的游戏不计入
    PlayLog.begin('YSM-Hero', t1);
    assert.equal(PlayLog.end('YSM-Hero', t1 + 2000), null);
    assert.equal(PlayLog.summary().days[PlayLog.dateKey(t1)], undefined);

    // 同一天多次启动累计时长与场次
    PlayLog.begin('YSM-Hero', t1 + 5000);
    const e2 = PlayLog.end('YSM-Hero', t1 + 10000);
    assert.equal(e2.seconds, 5);
    PlayLog.begin('YSM-Hero', t1 + 20000);
    const e3 = PlayLog.end('YSM-Hero', t1 + 40000);
    assert.equal(e3.seconds, 20);
    const day = PlayLog.summary().days['2026-01-02'];
    assert.equal(day.seconds, 25);
    assert.equal(day.sessions.length, 2);
    assert.equal(day.sessions[0].versionId, 'YSM-Hero');
    assert.equal(day.sessions[1].versionId, 'YSM-Hero');
    assert.equal(day.sessions[1].seconds, 20);
    assert.equal(PlayLog.summary().days['2026-01-01'].seconds, 65);
    assert.ok(fs.existsSync(PlayLog.file()));
    assert.equal(PlayLog.dateKey(new Date(2026, 8, 5, 0, 0, 0).getTime()), '2026-09-05');
  });

  test('3D 玩家模型网格：标准 / 纤细 / 高清 / 64×32 旧版皮肤', () => {
    const classic = M3I.buildSkinMeshData(false, 64, 64);
    assert.equal(Object.prototype.toString.call(classic.array), '[object Float32Array]');
    assert.equal(classic.count, 432);
    assert.equal(classic.array.length, 432 * 8);
    assert.ok(Math.abs(classic.bbox.max[1] - 32.55) < 1e-6, '头顶 = 32 + 帽子层 0.55');
    assert.ok(Math.abs(classic.bbox.min[1] + 0.22) < 1e-6, '腿部第二层外扩 0.22');
    assert.ok(Math.abs(classic.bbox.min[0] + 8.28) < 1e-6);
    assert.ok(Math.abs(classic.bbox.max[0] - 8.28) < 1e-6);
    assert.ok(Math.abs(classic.bbox.max[2] - 4.55) < 1e-6);

    const slim = M3I.buildSkinMeshData(true, 64, 64);
    assert.equal(slim.count, 432);
    assert.ok(Math.abs(slim.bbox.max[0] - 7.28) < 1e-6, '纤细手臂宽 3 + 第二层 0.28');
    assert.ok(Math.abs(slim.bbox.min[0] + 7.28) < 1e-6);

    const hd = M3I.buildSkinMeshData(false, 128, 128);
    assert.equal(hd.count, 432);
    let hdMaxU = 0;
    for (let i = 0; i < hd.array.length; i += 8) hdMaxU = Math.max(hdMaxU, hd.array[i + 6]);
    assert.ok(hdMaxU > 64 && hdMaxU <= 128, '高清皮肤 UV 应放大到 128 纹理');

    const legacy = M3I.buildSkinMeshData(false, 64, 32);
    assert.equal(legacy.count, 222, '旧版皮肤没有外套与四肢第二层');
    let legacyMaxV = 0;
    for (let i = 0; i < legacy.array.length; i += 8) legacyMaxV = Math.max(legacyMaxV, legacy.array[i + 7]);
    assert.ok(legacyMaxV <= 32, '旧版皮肤贴图只有 32 行，UV 不应超出：' + legacyMaxV);
    assert.ok(Math.abs(legacy.bbox.max[1] - 32.55) < 1e-6);
    assert.equal(legacy.bbox.max[0], 8);
    assert.equal(legacy.bbox.min[1], 0);
  });

  test('YSM 基岩几何烘焙：骨骼旋转、多定义挑选与空几何', () => {
    const mesh = M3I.buildBedrockMeshData(GEO_TEST, 64, 64);
    assert.ok(mesh);
    assert.equal(mesh.count, 72, '2 个立方体 × 6 面 × 6 顶点');
    // 手臂骨骼绕 Z 轴 -90°：原本向上 0..12 的手臂被转到 +X 方向，包围盒超出身体（x 最大到 16）
    assert.ok(Math.abs(mesh.bbox.max[0] - 16) < 1e-6);
    assert.ok(Math.abs(mesh.bbox.min[0] + 4) < 1e-6);
    assert.ok(Math.abs(mesh.bbox.min[1]) < 1e-6);
    assert.ok(Math.abs(mesh.bbox.max[1] - 12) < 1e-6);
    // 纹理缩放：声明贴图 64×64、实际贴图 128×128 时 UV 放大 2 倍
    const scaled = M3I.buildBedrockMeshData(GEO_TEST, 128, 128);
    let maxU = 0;
    for (let i = 0; i < scaled.array.length; i += 8) maxU = Math.max(maxU, scaled.array[i + 6]);
    assert.ok(maxU > 32, '贴图分辨率更高时 UV 应同步放大：' + maxU);

    assert.equal(M3I.buildBedrockMeshData({}, 64, 64), null);
    assert.equal(M3I.pickGeometryDefs(null).length, 0);
    assert.equal(M3I.pickGeometryDefs({}).length, 0);
    assert.equal(M3I.pickGeometryDefs({ geometry: { bones: [{ name: 'x' }] } }).length, 1, '兼容旧版单模型格式');
    assert.equal(M3I.pickGeometryDefs(GEO_TEST).length, 1);
  });

  test('源码接线：设置开关 / 添加入口只在衣柜内 / 主页复用单一 WebGL 上下文', () => {
    const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
    const appSrc = read('src/renderer/js/app.js');
    const pagesSrc = read('src/renderer/js/pages.js');
    const storeSrc = read('src/main/lib/store.js');
    const m3dSrc = read('src/renderer/js/model3d.js');
    assert.ok(storeSrc.includes('newHomeMenu: false'), '新式菜单默认关闭');
    assert.ok(pagesSrc.includes('data-act="nh-change-skin"'));
    assert.ok(pagesSrc.includes('data-act="nh-open-wardrobe"'));
    assert.ok(pagesSrc.includes('data-act="toggle-newhome"'), '设置里有新式菜单开关');
    assert.ok(appSrc.includes("case 'toggle-newhome'"));
    assert.ok(!pagesSrc.includes('nh-add-wardrobe'), '左侧卡片不再有独立添加按钮');
    assert.ok(!appSrc.includes("case 'nh-add-wardrobe'"), '不再处理左侧添加按钮事件');
    assert.ok(appSrc.includes('nhShowFallback'), '3D 无法显示时显示占位卡');
    assert.ok(appSrc.includes('data-wd-ysm-add'), 'YSM 衣柜内有添加模型入口');
    assert.ok(appSrc.includes('data-wd-import'), '皮肤衣柜内有添加衣服入口');
    assert.ok(appSrc.includes('wd-ph-lock'), '加密 YSM 显示锁图标占位');
    assert.ok(m3dSrc.includes('getMountRenderer') && m3dSrc.includes('isContextLost'), '主页复用同一个 WebGL 上下文');
  });

  test('3D 皮肤层样式：外层按不透明像素凸起为立体层（透明像素不凸起）', () => {
    const all = M3I.buildSkinMeshData(false, 64, 64, { layers3d: true, alphaAt: () => 255 });
    assert.equal(all.count, 49176, '全不透明外层应生成按像素凸起的 3D 皮肤层');
    assert.equal(all.count, all.array.length / 8);
    assert.ok(Math.abs(all.bbox.max[1] - 32.55) < 1e-6);
    assert.ok(Math.abs(all.bbox.min[1] + 0.22) < 1e-6);
    assert.ok(Math.abs(all.bbox.max[0] - 8.28) < 1e-6);
    assert.ok(Math.abs(all.bbox.max[2] - 4.55) < 1e-6);
    let maxU = 0; let maxV = 0;
    for (let i = 0; i < all.array.length; i += 8) {
      assert.ok(Number.isFinite(all.array[i]) && Number.isFinite(all.array[i + 6]) && Number.isFinite(all.array[i + 7]));
      maxU = Math.max(maxU, all.array[i + 6]);
      maxV = Math.max(maxV, all.array[i + 7]);
    }
    assert.ok(maxU <= 64 && maxV <= 64, 'UV 不应超出贴图范围');
    const slim = M3I.buildSkinMeshData(true, 64, 64, { layers3d: true, alphaAt: () => 255 });
    assert.equal(slim.count, 47256);
    // 外层纹理全透明：只剩基础 6 个方块，没有凸起
    const none = M3I.buildSkinMeshData(false, 64, 64, { layers3d: true, alphaAt: () => 0 });
    assert.equal(none.count, 216);
    // 旧版 64×32 皮肤没有外层第二层贴图：保持原样
    const legacy = M3I.buildSkinMeshData(false, 64, 32, { layers3d: true, alphaAt: () => 255 });
    assert.equal(legacy.count, 222);
    // 未开启时与原行为完全一致
    assert.equal(M3I.buildSkinMeshData(false, 64, 64).count, 432);
    // 单像素凸起：只让外层一个像素不透明（帽子左侧面第一格）
    const one = M3I.buildSkinMeshData(false, 64, 64, { layers3d: true, alphaAt: (x, y) => (x === 32 && y === 8 ? 255 : 0) });
    assert.equal(one.count, 216 + 30, '单个不透明像素 = 外表面 1 个四边形 + 4 个侧壁 = 30 个顶点');
  });

  test('账号皮肤自动加入衣柜（正版 / 皮肤站），离线账号不加入', () => {
    const png = makePng(64, 64, { slim: true });
    const dataUrl = `data:image/png;base64,${png.toString('base64')}`;
    const acc = { type: 'microsoft', name: '正版玩家', skinUrl: 'https://example.invalid/skin.png' };
    const synced = Wardrobe.syncAccountSkin(acc, { dataUrl, variant: 'slim', width: 64, height: 64 });
    assert.ok(synced && synced.file === '账号皮肤-正版玩家.png');
    assert.equal(synced.source, 'account');
    assert.equal(fs.existsSync(path.join(Wardrobe.skinsDir(), '账号皮肤-正版玩家.png')), true);
    const list = Wardrobe.listSkins();
    const hit = list.find((x) => x.file === '账号皮肤-正版玩家.png');
    assert.ok(hit && hit.account === true && hit.accountName === '正版玩家' && hit.variant === 'slim');
    // 重复同步不会产生重复条目
    Wardrobe.syncAccountSkin(acc, { dataUrl, variant: 'slim', width: 64, height: 64 });
    assert.equal(Wardrobe.listSkins().filter((x) => x.file === '账号皮肤-正版玩家.png').length, 1);
    assert.equal(Wardrobe.isPremiumAccount(acc), true);
    assert.equal(Wardrobe.isPremiumAccount({ type: 'authlib' }), true);
    assert.equal(Wardrobe.isPremiumAccount({ type: 'offline' }), false);
  });

  test('实例上下文：正版账号皮肤自动入衣柜并排在第一位，离线账号不显示账号皮肤', () => ({
    then(resolve, reject) {
      (async () => {
        const prevCfg = Store.getConfig();
        const prevGameDir = prevCfg.gameDir;
        const prevIso = prevCfg.versionIsolation;
        const prevYsmStyle = prevCfg.ysmStyle;
        Store.setConfig({ gameDir: fs.mkdtempSync(path.join(tmpRoot, 'nh-acc-')), versionIsolation: true, ysmStyle: false });
        const png = makePng(64, 64);
        const origFetch = global.fetch;
        global.fetch = async () => ({ ok: true, arrayBuffer: async () => png.buffer.slice(png.byteOffset, png.byteOffset + png.byteLength) });
        try {
          Wardrobe.selectSkin('');
          const ctx = await Wardrobe.context({ versionId: '', account: { type: 'microsoft', name: '正版玩家', skinUrl: 'https://example.invalid/skin-a.png' } });
          assert.ok(ctx.accountSkin && ctx.accountSkin.file === '账号皮肤-正版玩家.png');
          assert.equal(ctx.skins[0].file, '账号皮肤-正版玩家.png', '账号皮肤排在衣柜第一位');
          assert.equal(ctx.selectedSkin, '');
          assert.equal(ctx.currentSkin.source, 'account');
          assert.equal(ctx.currentSkin.name, '账号当前皮肤');
          assert.equal(ctx.accountSkin.accountName, '正版玩家');
          // 双击账号皮肤 = 选中衣柜里的账号皮肤文件，仍按账号皮肤显示
          Wardrobe.selectSkin('账号皮肤-正版玩家.png');
          const ctx2 = await Wardrobe.context({ versionId: '', account: { type: 'microsoft', name: '正版玩家', skinUrl: 'https://example.invalid/skin-a.png' } });
          assert.equal(ctx2.selectedSkin, '账号皮肤-正版玩家.png');
          assert.equal(ctx2.currentSkin.source, 'account');
          // 皮肤站账号同样自动加入衣柜
          const ctx3 = await Wardrobe.context({ versionId: '', account: { type: 'authlib', name: '皮肤站玩家', skinUrl: 'https://example.invalid/skin-b.png' } });
          assert.ok(ctx3.skins.some((x) => x.file === '账号皮肤-皮肤站玩家.png' && x.account));
          // 离线账号：不产生账号皮肤
          Wardrobe.selectSkin('');
          const ctx4 = await Wardrobe.context({ versionId: '', account: { type: 'offline', name: '离线玩家' } });
          assert.equal(ctx4.accountSkin, null);
          assert.equal(ctx4.currentSkin, null);
        } finally {
          global.fetch = origFetch;
          Store.setConfig({ gameDir: prevGameDir, versionIsolation: prevIso, ysmStyle: prevYsmStyle });
        }
      })().then(resolve, reject);
    },
  }));

  test('YSM 样式（实验性）：无需实例内 YSM，模型存于启动器数据目录', () => ({
    then(resolve, reject) {
      (async () => {
        const fx = makeYsmFixture();
        const plainDir = path.join(fx.root, 'versions', 'Steve');
        fs.mkdirSync(path.join(plainDir, 'mods'), { recursive: true });
        const prevCfg = Store.getConfig();
        const prevGameDir = prevCfg.gameDir;
        const prevIso = prevCfg.versionIsolation;
        const prevYsmStyle = prevCfg.ysmStyle;
        Store.setConfig({ gameDir: fx.root, versionIsolation: true, ysmStyle: false });
        try {
          const ctx0 = await Wardrobe.context({ versionId: 'Steve' });
          assert.equal(ctx0.ysm.hasYsm, false, '关闭 YSM 样式时，没有 YSM 的实例仍为普通皮肤模式');
          assert.equal(ctx0.ysm.launcherStyle, false);
          // 开启 YSM 样式：即使实例里没有 YesSteveModel，也进入 YSM 模型模式
          Store.setConfig({ ysmStyle: true });
          const root = Wardrobe.launcherYsmRoot();
          assert.equal(root, path.join(Wardrobe.wardrobeDir(), 'ysm'));
          const ctx1 = await Wardrobe.context({ versionId: 'Steve' });
          assert.equal(ctx1.ysm.hasYsm, true);
          assert.equal(ctx1.ysm.launcherStyle, true);
          assert.equal(ctx1.ysm.dir, root);
          assert.deepEqual(ctx1.ysm.models, [], '启动器数据目录里还没有模型');
          // 导入的模型落到启动器数据目录，而不是实例目录
          const src = fs.mkdtempSync(path.join(tmpRoot, 'nh-ysmstyle-'));
          const folder = path.join(src, 'LauncherHero');
          fs.mkdirSync(folder, { recursive: true });
          fs.writeFileSync(path.join(folder, 'ysm.json'), JSON.stringify({ metadata: { name: '启动器模型', authors: [{ name: '实验员' }] } }));
          fs.writeFileSync(path.join(folder, 'main.json'), JSON.stringify(GEO_TEST));
          fs.writeFileSync(path.join(folder, 'main.png'), makePng(64, 64));
          const imp = Wardrobe.importYsm({ versionId: 'Steve', paths: [folder] });
          assert.deepEqual(imp.imported, ['LauncherHero']);
          assert.ok(fs.existsSync(path.join(root, 'custom', 'LauncherHero', 'ysm.json')));
          assert.equal(fs.existsSync(path.join(plainDir, 'config', 'yes_steve_model', 'custom', 'LauncherHero')), false);
          const ctx2 = await Wardrobe.context({ versionId: 'Steve' });
          assert.ok(ctx2.ysm.models.some((m) => m.id === 'custom/LauncherHero'));
          const sel = Wardrobe.selectYsm({ versionId: 'Steve', id: 'custom/LauncherHero' });
          assert.equal(sel.selectedYsm, 'custom/LauncherHero');
          const data = Wardrobe.ysmData({ versionId: 'Steve', id: 'custom/LauncherHero' });
          assert.ok(data.geometry && data.texture.startsWith('data:image/png;base64,'));
          // 关闭开关后恢复按实例检测
          Store.setConfig({ ysmStyle: false });
          const ctx3 = await Wardrobe.context({ versionId: 'Steve' });
          assert.equal(ctx3.ysm.hasYsm, false);
          assert.equal(ctx3.ysm.launcherStyle, false);
        } finally {
          Store.setConfig({ gameDir: prevGameDir, versionIsolation: prevIso, ysmStyle: prevYsmStyle });
        }
      })().then(resolve, reject);
    },
  }));

  test('源码接线：3D皮肤层 / YSM样式 / 自动旋转 / 双击更换与离线提示', () => {
    const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
    const appSrc = read('src/renderer/js/app.js');
    const pagesSrc = read('src/renderer/js/pages.js');
    const storeSrc = read('src/main/lib/store.js');
    const m3dSrc = read('src/renderer/js/model3d.js');
    const mainSrc = read('src/main/main.js');
    assert.ok(storeSrc.includes('skinLayers3d: false') && storeSrc.includes('ysmStyle: false') && storeSrc.includes('nhAutoRotate: true'));
    assert.ok(mainSrc.includes('clean.skinLayers3d') && mainSrc.includes('clean.ysmStyle') && mainSrc.includes('clean.nhAutoRotate'));
    assert.ok(pagesSrc.includes('data-act="toggle-skin-layers3d"') && pagesSrc.includes('data-act="toggle-ysm-style"'));
    assert.ok(pagesSrc.includes('data-act="nh-toggle-rotate"') && pagesSrc.includes('nhRotateLabel'));
    assert.ok(appSrc.includes("case 'toggle-skin-layers3d'") && appSrc.includes("case 'toggle-ysm-style'") && appSrc.includes("case 'nh-toggle-rotate'"));
    assert.ok(appSrc.includes('layers3d: nhLayers3dOn()') && appSrc.includes("ysm.launcherStyle ? 'launcher' : 'instance'"));
    assert.ok(m3dSrc.includes('addPixelLayer') && m3dSrc.includes('makeAlphaReader') && m3dSrc.includes('spec.layers3d'));
    assert.ok(appSrc.includes("addEventListener('dblclick'") && appSrc.includes('离线玩家不可使用此功能'));
    assert.ok(appSrc.includes('isOfflineAccount') && appSrc.includes('账号当前皮肤'));
    // 基岩引擎：放宽 GDK 安装的登录强制限制，前端不再拦截，类型透传给引擎
    assert.ok(appSrc.includes('App.installBedrockBuild = async function (version, type)'));
    assert.ok(!appSrc.includes('安装基岩版 GDK 版本需要登录拥有基岩版的正版微软账号。'));
    assert.ok(appSrc.includes('type: buildType || undefined'));
    assert.ok(pagesSrc.includes('data-type="${attr(btype)}"') && pagesSrc.includes('无需登录'));
    assert.ok(mainSrc.includes("BL: 'bedrocklevi'"));
  });


  test('镜像候选：Modrinth / CurseForge 文件走 MCIM，Forge / NeoForge Maven 走 BMCLAPI', () => {
    const H = require(path.join(ROOT, 'src/main/lib/http'));
    const mod = 'https://cdn.modrinth.com/data/AANobbMI/versions/abc/sodium.jar';
    assert.deepEqual(H.mirrorCandidates(mod, 'official'), [mod, 'https://mod.mcimirror.top/data/AANobbMI/versions/abc/sodium.jar']);
    assert.deepEqual(H.mirrorCandidates(mod, 'smart'), [mod, 'https://mod.mcimirror.top/data/AANobbMI/versions/abc/sodium.jar']);
    assert.equal(H.mirrorCandidates(mod, 'bmclapi')[0], 'https://mod.mcimirror.top/data/AANobbMI/versions/abc/sodium.jar');
    const cf = 'https://mediafilez.forgecdn.net/files/1234/567/mod.jar';
    assert.deepEqual(H.mirrorCandidates(cf, 'official'), [cf, 'https://mod.mcimirror.top/files/1234/567/mod.jar']);
    assert.equal(H.mirrorCandidates('https://edge.forgecdn.net/files/1234/567/mod.jar', 'bmclapi')[0], 'https://mod.mcimirror.top/files/1234/567/mod.jar');
    const forge = 'https://maven.minecraftforge.net/net/minecraftforge/forge/1.20.1-47.2.0/forge-1.20.1-47.2.0-installer.jar';
    assert.deepEqual(H.mirrorCandidates(forge, 'official'), [forge, 'https://bmclapi2.bangbang93.com/maven/net/minecraftforge/forge/1.20.1-47.2.0/forge-1.20.1-47.2.0-installer.jar']);
    assert.equal(H.mirrorCandidates(forge, 'bmclapi')[0], 'https://bmclapi2.bangbang93.com/maven/net/minecraftforge/forge/1.20.1-47.2.0/forge-1.20.1-47.2.0-installer.jar');
    const neo = 'https://maven.neoforged.net/releases/net/neoforged/neoforge/21.1.0/neoforge-21.1.0-installer.jar';
    assert.deepEqual(H.mirrorCandidates(neo, 'official'), [neo, 'https://bmclapi2.bangbang93.com/maven/net/neoforged/neoforge/21.1.0/neoforge-21.1.0-installer.jar']);
    // 已是镜像地址不再改写；未匹配的地址保持原样
    assert.deepEqual(H.mirrorCandidates('https://mod.mcimirror.top/data/a/b.jar', 'official'), ['https://mod.mcimirror.top/data/a/b.jar']);
    assert.deepEqual(H.mirrorCandidates('https://example.com/a.jar', 'smart'), ['https://example.com/a.jar']);
  });

  test('Modrinth 接口镜像：官方与 MCIM 双候选，BMCLAPI 下载源优先 MCIM', () => {
    assert.equal(Modrinth.MCIM, 'https://mod.mcimirror.top/modrinth/v2');
    const prev = Store.getConfig().downloadSource;
    try {
      Store.setConfig({ downloadSource: 'official' });
      assert.deepEqual(Modrinth.apiBases(), ['https://api.modrinth.com/v2', 'https://mod.mcimirror.top/modrinth/v2']);
      Store.setConfig({ downloadSource: 'smart' });
      assert.equal(Modrinth.apiBases()[0], 'https://api.modrinth.com/v2');
      Store.setConfig({ downloadSource: 'bmclapi' });
      assert.deepEqual(Modrinth.apiBases(), ['https://mod.mcimirror.top/modrinth/v2', 'https://api.modrinth.com/v2']);
    } finally {
      Store.setConfig({ downloadSource: prev });
    }
  });

  test('源码接线：多模组下载队列、后台运行不弹下载界面、Forge / NeoForge 镜像', () => {
    const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
    const appSrc = read('src/renderer/js/app.js');
    const cssSrc = read('src/renderer/css/app.css');
    const installSrc = read('src/main/lib/install.js');
    const httpSrc = read('src/main/lib/http.js');
    const modrinthSrc = read('src/main/lib/modrinth.js');
    // 队列：安装入口入队 + 队列按顺序执行 + 安装界面显示队列进度
    assert.ok(appSrc.includes('App.installMod = function') && appSrc.includes('App.installModNow = async function'));
    assert.ok(appSrc.includes('App.pumpModQueue = async function') && appSrc.includes('State.modQueueRunning') && appSrc.includes('State.installQueue'));
    assert.ok(appSrc.includes('已加入下载队列') && appSrc.includes('下载队列：第 ') && cssSrc.includes('.is-queue'));
    assert.ok(appSrc.includes('if (State.install.active && !State.modQueueRunning)'));
    // 后台运行：进度胶囊模式不弹出安装界面，等队列全部结束统一提示
    assert.ok(appSrc.includes('if (State.installBg)') && appSrc.includes('State.installBg = true'));
    assert.ok(appSrc.includes('if (State.installBg && State.modQueueRunning)'));
    assert.ok(appSrc.includes("title: bg ? '后台下载完成' : '队列下载完成'"));
    assert.ok(appSrc.includes('queue: pos || null') && appSrc.includes('queue: opts._queue || null'));
    // 镜像
    assert.ok(httpSrc.includes('function mcimUrl') && httpSrc.includes("const MCIM = 'https://mod.mcimirror.top'"));
    assert.ok(httpSrc.includes('FORGE_MAVEN_HOSTS') && httpSrc.includes('MOD_CDN_HOSTS') && httpSrc.includes('candidates: candOpt'));
    assert.ok(modrinthSrc.includes('function apiBases') && modrinthSrc.includes("const MCIM = 'https://mod.mcimirror.top/modrinth/v2'"));
    assert.ok(installSrc.includes('function loaderInstallerCandidates') && installSrc.includes('function prefetchInstallerLibraries'));
    assert.ok(installSrc.includes("'--mirror'") && installSrc.includes('candidates: loaderInstallerCandidates'));
  });


});

// ---------------- 汇总 ----------------
pendingChain.then(() => {
  const failed = results.filter((r) => !r.ok);
  console.log(`\n========================================`);
  console.log(`共 ${results.length} 项：通过 ${results.length - failed.length}，失败 ${failed.length}`);
  if (failed.length) {
    console.log('失败项：');
    for (const f of failed) console.log(` - ${f.name}`);
  }
  try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* ignore */ }
  process.exit(failed.length ? 1 : 0);
});
