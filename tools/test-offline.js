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
Module._load = function patchedLoad(request, parent, isMain) {
  if (request === 'electron') return fakeElectron;
  if (request === 'adm-zip') {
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

// ---------------- 迷你测试框架 ----------------
const results = [];
function test(name, fn) {
  try {
    fn();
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
    ['fabric', '1.21.4', '0.16.9', 'fabric-loader-0.16.9-1.21.4'],
    ['quilt', '1.21.1', '0.27.1', 'quilt-loader-0.27.1-1.21.1'],
    ['forge', '1.20.1', '47.3.0', '1.20.1-forge-47.3.0'],
    ['neoforge', '1.21.1', '21.1.72', 'neoforge-21.1.72'],
    ['optifine', '1.20.1', 'HD U I6', '1.20.1-OptiFine_HD_U_I6'],
    ['liteloader', '1.12.2', '1.12.2-SNAPSHOT', '1.12.2-LiteLoader-1.12.2-SNAPSHOT'],
    ['cleanroom', '1.12.2', '0.4.0-alpha', '1.12.2-cleanroom-0.4.0-alpha'],
    ['xyz', '1.21.4', '1.0', '1.21.4-xyz-1.0'],
  ];
  for (const [loader, gv, lv, expectedId] of cases) {
    test(`${loader} → ${expectedId}`, () => {
      const id = upgradeInternal.predictTargetId(gv, loader, lv);
      assert.equal(id, expectedId);
    });
  }
  test('非 OptiFine 加载器的版本号可被 parseLoaderVersion 原样还原', () => {
    for (const [loader, gv, lv] of cases) {
      if (loader === 'vanilla' || loader === 'optifine' || loader === 'xyz') continue;
      const id = upgradeInternal.predictTargetId(gv, loader, lv);
      assert.equal(M.parseLoaderVersion(id, loader), lv, `${loader}: ${id}`);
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

// ---------------- 启动器自动更新（GitHub Releases） ----------------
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

// ---------------- 汇总 ----------------
const failed = results.filter((r) => !r.ok);
console.log(`\n========================================`);
console.log(`共 ${results.length} 项：通过 ${results.length - failed.length}，失败 ${failed.length}`);
if (failed.length) {
  console.log('失败项：');
  for (const f of failed) console.log(` - ${f.name}`);
}
try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* ignore */ }
process.exit(failed.length ? 1 : 0);
