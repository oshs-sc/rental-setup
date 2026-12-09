'use strict';

const assert = require('node:assert/strict');
const { createHash, generateKeyPairSync, sign } = require('node:crypto');
const { EventEmitter } = require('node:events');
const { mkdtempSync, rmSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { test } = require('node:test');
const { verifiedManifest, getReleaseBytes, resolveVersionedAssets, createUpdateController, verifyDownloadedFile, verifyWindowsPublisher, readTrust } = require('../main/updater.cjs');

const testKeys = generateKeyPairSync('ed25519');
const digest = createHash('sha512').update('synthetic installer').digest('base64');
const manifest = (version, file) => Buffer.from(
  'version: ' + version + '\nfiles:\n  - url: ' + file + '\n    sha512: ' + digest + '\n    size: 19\n',
);
const signFixture = (data, key = testKeys.privateKey) => Buffer.from(sign(null, data, key).toString('base64') + '\n');

test('Windows installer verification requires PowerShell success and the exact publisher', async () => {
  const publisher = 'CN=Test Publisher, O=Test Organization';
  const file = "C:\\Example user's folder\\app.exe";
  const execute = async (_command, args, options) => {
    const script = Buffer.from(args.at(-1), 'base64').toString('utf16le');
    assert.match(script, /signature.Status -ne 'Valid'/);
    assert.ok(script.includes(file.replaceAll("'", "''")));
    assert.equal(options.shell, undefined);
    return { stdout: publisher + '\r\n' };
  };
  await verifyWindowsPublisher(file, publisher, execute);
  await assert.rejects(verifyWindowsPublisher(file, 'CN=Other', execute), /발행자/);
  await assert.rejects(verifyWindowsPublisher(file, publisher, async () => { throw new Error('PowerShell failed'); }));
});

test('valid release manifests direct download to the immutable version path on both platforms', () => {
  for (const [platform, extension] of [['win32', 'exe'], ['darwin', 'zip']]) {
    const filename = 'rental-setup-0.1.1.' + extension;
    const bytes = manifest('0.1.1', filename);
    const info = verifiedManifest(bytes, signFixture(bytes), testKeys.publicKey, platform);
    const [file] = resolveVersionedAssets(info);
    assert.equal(file.url.href, 'https://github.com/oshs-sc/rental-setup/releases/download/v0.1.1/' + filename);
    assert.equal(file.info.sha512, digest);
  }
});

test('signed feed rejects a tampered version, an unrelated signature, a bad URL and a prerelease', () => {
  const bytes = manifest('0.1.1', 'app.exe');
  const other = generateKeyPairSync('ed25519');
  const verifyOnWindows = (body, signature) => verifiedManifest(body, signature, testKeys.publicKey, 'win32');
  assert.throws(() => verifyOnWindows(manifest('0.1.2', 'app.exe'), signFixture(bytes)), /서명/);
  assert.throws(() => verifyOnWindows(bytes, signFixture(bytes, other.privateKey)), /서명/);
  assert.throws(() => verifyOnWindows(bytes, Buffer.alloc(0)), /서명/);
  for (const bad of [manifest('0.1.1', '../app.exe'), manifest('0.1.1-beta.1', 'app.exe'), manifest('0.1.1', 'app.zip')]) {
    assert.throws(() => verifyOnWindows(bad, signFixture(bad)));
  }
});

test('release fetch limits bodies and refuses an unexpected redirect before another request', async () => {
  const requests = [];
  await assert.rejects(getReleaseBytes('https://github.com/file', 3, async url => {
    requests.push(url.href);
    return new Response(null, { status: 302, headers: { location: 'https://example.test/file' } });
  }), /허용된/);
  assert.deepEqual(requests, ['https://github.com/file']);
  await assert.rejects(getReleaseBytes('https://github.com/file', 3, async () => new Response('too long')), /크기/);
});

function makeUpdater() {
  let downloads = 0;
  let installs = 0;
  const updater = new EventEmitter();
  updater.checkForUpdates = async () => ({
    isUpdateAvailable: true, updateInfo: { version: '0.1.1', files: [{ url: 'app.zip', size: 19, sha512: digest }] },
  });
  updater.downloadUpdate = async () => {
    downloads++;
    updater.emit('download-progress', { percent: 49.5 });
    updater.emit('update-downloaded', { version: '0.1.1' });
  };
  updater.quitAndInstall = () => { installs++; };
  return { updater, downloads: () => downloads, installs: () => installs };
}

function fixture(updater, options = {}) {
  const events = [];
  const controller = createUpdateController({
    updater, isPackaged: true, platform: 'darwin', arch: 'arm64',
    trust: { key: testKeys.publicKey },
    isBusy: () => false,
    notify: event => events.push(event),
    configure() {},
    verifyFile: async () => {},
    ...options,
  });
  return { controller, events };
}

test('development or unsigned installs never check a production feed', async () => {
  const { updater, downloads } = makeUpdater();
  for (const options of [{ isPackaged: false }, { trust: null }, { arch: 'x64' }]) {
    const { controller } = fixture(updater, options);
    assert.equal((await controller.check()).status, 'disabled');
    await assert.rejects(controller.install());
  }
  assert.equal(downloads(), 0);
});

test('Windows enables the feed only with the pinned Authenticode publisher in its packaged updater settings', t => {
  const root = mkdtempSync(join(tmpdir(), 'rental-update-trust-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const windowsPublisher = 'CN=Test Publisher, O=Test Organization';
  writeFileSync(join(root, 'update-trust.json'), JSON.stringify({
    manifestPublicKey: testKeys.publicKey.export({ type: 'spki', format: 'pem' }),
    windowsPublisher,
  }));
  assert.equal(readTrust(root, 'win32'), null);
  const settings = join(root, 'app-update.yml');
  writeFileSync(settings, 'publisherName: [Other Publisher]\n');
  assert.equal(readTrust(root, 'win32'), null);
  writeFileSync(settings, JSON.stringify({ publisherName: [windowsPublisher] }));
  assert.equal(readTrust(root, 'win32').windowsPublisher, windowsPublisher);
});

test('an update downloads once and requires a deliberate idle installation', async () => {
  const { updater, downloads, installs } = makeUpdater();
  let busy = true;
  const { controller, events } = fixture(updater, { isBusy: () => busy });
  await Promise.all([controller.check(), controller.check()]);
  assert.equal(downloads(), 1);
  assert(events.some(event => event.status === 'downloading' && event.progress === 49));
  assert.equal(controller.getState().status, 'ready');
  assert.equal(updater.autoInstallOnAppQuit, false);
  assert.equal(updater.allowDowngrade, false);
  assert.equal(updater.allowPrerelease, false);
  await assert.rejects(controller.install(), /작업/);
  assert.equal(installs(), 0);
  busy = false;
  await controller.install();
  assert.equal(controller.isInstalling(), true);
  assert.equal(installs(), 1);
  await assert.rejects(controller.install());
});

test('download failure leaves the existing app usable and allows a later successful check', async () => {
  const { updater, installs } = makeUpdater();
  const { controller } = fixture(updater);
  const successfulDownload = updater.downloadUpdate;
  updater.downloadUpdate = async () => { throw new Error('network lost'); };
  assert.equal((await controller.check()).status, 'error');
  assert.equal(installs(), 0);
  updater.downloadUpdate = successfulDownload;
  assert.equal((await controller.check()).status, 'ready');
});

test('install failure stays visible and is not retried within the current session', async () => {
  const { updater } = makeUpdater();
  updater.quitAndInstall = () => { throw new Error('installer failed'); };
  const { controller } = fixture(updater);
  await controller.check();
  await controller.install();
  assert.equal(controller.getState().status, 'error');
  assert.equal(controller.isInstalling(), true);
  await assert.rejects(controller.install());
});

test('the staged file is checked again right before installing', async t => {
  const root = mkdtempSync(join(tmpdir(), 'rental-update-fixture-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, 'app.zip');
  const contents = Buffer.from('synthetic installer');
  const staged = { path, size: contents.length, sha512: digest };
  writeFileSync(path, contents);
  await verifyDownloadedFile(staged);
  writeFileSync(path, Buffer.alloc(contents.length));
  await assert.rejects(verifyDownloadedFile(staged), /변경/);
});
