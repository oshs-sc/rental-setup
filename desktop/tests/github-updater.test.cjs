'use strict';

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { publicUpdateInfo, latestPublicRelease, streamAsset } = require('../main/github-updater.cjs');
const { safeArchiveList } = require('../main/mac-update.cjs');
const { installBundle } = require('../main/mac-update-install.cjs');
const { readTrust, verifyDownloadedFile } = require('../main/updater.cjs');

const payload = Buffer.from('sample update');
const sha256 = createHash('sha256').update(payload).digest('hex');
const release = {
  draft: false,
  prerelease: false,
  tag_name: 'v0.2.0',
  assets: ['mac-arm64.zip', 'win-x64.exe'].map(suffix => ({
    name: `Ohsung-Rental-0.2.0-${suffix}`,
    state: 'uploaded',
    size: payload.length,
    digest: 'sha256:' + sha256,
    browser_download_url: `https://github.com/oshs-sc/rental-setup/releases/download/v0.2.0/Ohsung-Rental-0.2.0-${suffix}`,
  })),
};

function temp(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'rental-github-update-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}

test('GitHub release updater accepts only a newer stable release and the expected asset for this platform', () => {
  assert.match(publicUpdateInfo(release, '0.1.0', 'darwin').files[0].url, /mac-arm64\.zip$/);
  assert.match(publicUpdateInfo(release, '0.1.0', 'win32').files[0].url, /win-x64\.exe$/);
  assert.equal(publicUpdateInfo(release, '0.2.0', 'darwin'), null);
  assert.equal(publicUpdateInfo(release, '0.2.1', 'darwin'), null);
  assert.throws(() => publicUpdateInfo({ ...release, prerelease: true }, '0.1.0', 'darwin'), /정식/);
  for (const changes of [{ digest: undefined }, { browser_download_url: 'https://example.test/file' }, { state: 'new' }]) {
    const bad = { ...release, assets: [{ ...release.assets[0], ...changes }, release.assets[1]] };
    assert.throws(() => publicUpdateInfo(bad, '0.1.0', 'darwin'), /무결성/);
  }
});

test('GitHub metadata only comes from the pinned API path with redirects disabled', async () => {
  const result = await latestPublicRelease((url, options) => {
    assert.equal(url, 'https://api.github.com/repos/oshs-sc/rental-setup/releases/latest');
    assert.equal(options.redirect, 'error');
    return new Response(JSON.stringify(release));
  });
  assert.deepEqual(result, release);
  assert.equal(await latestPublicRelease(() => new Response(null, { status: 404 })), null);
});

test('the download is committed only after size and SHA-256 verification and checked before installation', async t => {
  const directory = temp(t);
  const destination = path.join(directory, 'update.zip');
  const [asset] = publicUpdateInfo(release, '0.1.0', 'darwin').files;
  const accepted = [];
  await streamAsset(asset, destination, value => accepted.push(value.percent), () => new Response(payload));
  await verifyDownloadedFile({ ...asset, path: destination });
  assert.equal(accepted.at(-1), 100);
  await assert.rejects(streamAsset(asset, destination, () => {}, () => new Response(Buffer.alloc(payload.length))), /검증/);
  assert.deepEqual(fs.readdirSync(directory), ['update.zip']);
  fs.writeFileSync(destination, Buffer.alloc(payload.length));
  await assert.rejects(verifyDownloadedFile({ ...asset, path: destination }), /변경/);
});

test('public update mode must be selected during packaging', t => {
  const directory = temp(t);
  const file = path.join(directory, 'update-trust.json');
  fs.writeFileSync(file, '{"manifestPublicKey":null}');
  assert.equal(readTrust(directory, 'darwin'), null);
  fs.writeFileSync(file, '{"publicGitHubRelease":true}');
  assert.deepEqual(readTrust(directory, 'darwin'), { publicGitHubRelease: true });
});

test('Mac update archive entries stay inside their bundle', () => {
  assert(safeArchiveList('Example.app/\nExample.app/Contents/Info.plist\n'));
  assert.equal(safeArchiveList('OtherFile.txt\n'), false);
  assert.equal(safeArchiveList('Example.app/../OtherFile.txt\n'), false);
});

test('Mac bundle replacement restores the previous app when launch fails', t => {
  const directory = temp(t);
  const installed = path.join(directory, '설치 앱.app');
  const staging = path.join(directory, '.ohsung-update-fixture');
  fs.mkdirSync(installed);
  fs.mkdirSync(path.join(staging, 'next.app'), { recursive: true });
  fs.writeFileSync(path.join(installed, 'version'), 'old');
  fs.writeFileSync(path.join(staging, 'next.app', 'version'), 'new');
  const launches = [];
  assert.throws(() => installBundle(installed, staging, app => {
    const version = fs.readFileSync(path.join(app, 'version'), 'utf8');
    launches.push(version);
    if (version === 'new') throw new Error('Launch declined');
  }), /Launch declined/);
  assert.deepEqual(launches, ['new', 'old']);
  assert.equal(fs.existsSync(staging), false);
  assert.equal(fs.readFileSync(path.join(installed, 'version'), 'utf8'), 'old');
});
