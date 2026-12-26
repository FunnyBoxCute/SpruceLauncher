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
