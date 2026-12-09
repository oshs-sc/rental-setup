'use strict';

const { execFile } = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const { promisify } = require('node:util');

const execute = promisify(execFile);
const executableName = 'ohsung-rental-admin';

function safeArchiveList(stdout) {
  const entries = stdout.trimEnd().split('\n');
  return entries.length > 0 && entries.every(entry => {
    const parts = entry.replace(/\/$/, '').split('/');
    return parts.every(part => part && part !== '.' && part !== '..' && !/[\\\x00-\x1f\x7f]/.test(part)) &&
      (parts[0].endsWith('.app') || parts[0] === '__MACOSX');
  });
}

async function prepareMacUpdate(archive, executable, version) {
  const installPath = path.resolve(path.dirname(executable), '../..');
  if (path.extname(installPath) !== '.app' || path.basename(executable) !== executableName) {
    throw new Error('업데이트를 적용하려면 앱을 응용 프로그램 폴더에 설치하세요.');
  }
  let staging;
  try {
    staging = await fs.mkdtemp(path.join(path.dirname(installPath), '.ohsung-update-'));
  } catch {
    throw new Error('업데이트를 적용하려면 쓰기 가능한 위치에 앱을 설치하세요.');
  }
  try {
    const unpacked = path.join(staging, 'unpacked');
    await fs.mkdir(unpacked, { mode: 0o700 });
    const { stdout } = await execute('/usr/bin/zipinfo', ['-1', archive], { timeout: 30000, maxBuffer: 16 * 1024 * 1024 });
    if (!safeArchiveList(stdout)) throw new Error('업데이트 압축 파일의 구조가 올바르지 않습니다.');
    await execute('/usr/bin/ditto', ['-x', '-k', archive, unpacked], { timeout: 90000 });
    const entries = await fs.readdir(unpacked, { withFileTypes: true });
    const bundles = entries.filter(entry => entry.isDirectory() && entry.name.endsWith('.app'));
    if (bundles.length !== 1) throw new Error('업데이트에 올바른 Mac 앱이 없습니다.');
    const bundle = path.join(unpacked, bundles[0].name);
    const info = path.join(bundle, 'Contents', 'Info.plist');
    const read = async key => (await execute('/usr/bin/plutil', ['-extract', key, 'raw', '-o', '-', info], { timeout: 10000 })).stdout.trim();
    const [identifier, versionFound, main] = await Promise.all([
      read('CFBundleIdentifier'), read('CFBundleShortVersionString'), read('CFBundleExecutable'),
    ]);
    if (identifier !== 'kr.oshs.rental.admin' || versionFound !== version || main !== executableName) {
      throw new Error('업데이트에 포함된 앱이나 버전이 일치하지 않습니다.');
    }
    await execute('/usr/bin/codesign', ['--verify', '--deep', '--strict', bundle], { timeout: 30000 });
    const probe = await execute(path.join(bundle, 'Contents', 'MacOS', executableName), [
      `--user-data-dir=${path.join(staging, 'probe')}`, '--desktop-smoke-test',
    ], { timeout: 30000 });
    if (!probe.stdout.includes('Desktop renderer and bundled CLI help passed.')) {
      throw new Error('업데이트용 Mac 앱을 시작하지 못했습니다.');
    }
    await fs.rename(bundle, path.join(staging, 'next.app'));
    return { installPath, staging };
  } catch (error) {
    await fs.rm(staging, { recursive: true, force: true });
    if (error?.message?.startsWith('업데이트')) throw error;
    throw new Error('업데이트용 Mac 앱을 검증하지 못했습니다.');
  }
}

module.exports = { prepareMacUpdate, safeArchiveList };
