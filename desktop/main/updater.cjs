'use strict';

const { createHash, createPublicKey, verify } = require('node:crypto');
const { execFile } = require('node:child_process');
const { createReadStream, lstatSync, readFileSync } = require('node:fs');
const { isAbsolute, join } = require('node:path');
const { promisify } = require('node:util');
const semver = require('semver');
const { parse } = require('yaml');

const releases = 'https://github.com/oshs-sc/rental-setup/releases/';
const feed = new URL('latest/download/', releases);
const assetHosts = new Set(['github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com']);
const updatePeriod = 6 * 60 * 60 * 1000;
const manifestNames = { darwin: 'latest-mac.yml', win32: 'latest.yml' };

function readTrust(resourcesPath, platform) {
  try {
    const config = JSON.parse(readFileSync(join(resourcesPath, 'update-trust.json'), 'utf8'));
    if (config.publicGitHubRelease === true && !config.manifestPublicKey) return { publicGitHubRelease: true };
    const key = createPublicKey(config.manifestPublicKey);
    if (key.asymmetricKeyType !== 'ed25519') return null;
    if (platform === 'win32') {
      if (typeof config.windowsPublisher !== 'string' || !config.windowsPublisher.trim()) return null;
      const settings = parse(readFileSync(join(resourcesPath, 'app-update.yml'), 'utf8'), { maxAliasCount: 0 });
      const publishers = Array.isArray(settings?.publisherName) ? settings.publisherName : [settings?.publisherName];
      if (publishers.length !== 1 || publishers[0] !== config.windowsPublisher) return null;
    }
    return { key, windowsPublisher: config.windowsPublisher };
  } catch {
    return null;
  }
}

async function getReleaseBytes(url, maximum, fetchFile = fetch) {
  const signal = AbortSignal.timeout(12000);
  let address = new URL(url);
  for (let redirects = 0; redirects < 5; redirects++) {
    if (address.protocol !== 'https:' || !assetHosts.has(address.hostname) ||
        address.username || address.password || address.port) throw new Error('허용된 업데이트 주소가 아닙니다.');
    const response = await fetchFile(address, { redirect: 'manual', signal, cache: 'no-store' });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location');
      await response.body?.cancel();
      if (!location) break;
      address = new URL(location, address);
      continue;
    }
    if (!response.ok || !response.body || Number(response.headers.get('content-length')) > maximum) {
      await response.body?.cancel();
      throw new Error('업데이트 정보를 가져오지 못했습니다.');
    }
    const chunks = [];
    let length = 0;
    for await (const chunk of response.body) {
      length += chunk.byteLength;
      if (length > maximum) throw new Error('업데이트 정보의 크기가 올바르지 않습니다.');
      chunks.push(chunk);
    }
    return Buffer.concat(chunks, length);
  }
  throw new Error('업데이트 주소가 올바르지 않습니다.');
}

function verifiedManifest(bytes, signatureBytes, key, platform) {
  const signature = signatureBytes.toString('ascii').trim();
  if (!/^[A-Za-z0-9+/]{86}==$/.test(signature) || !verify(null, bytes, key, Buffer.from(signature, 'base64'))) {
    throw new Error('업데이트 매니페스트 서명을 확인하지 못했습니다.');
  }
  const info = parse(bytes.toString('utf8'), { maxAliasCount: 0 });
  const requiredExtension = platform === 'win32' ? '.exe' : '.zip';
  const permitted = platform === 'win32' ? /\.exe$/ : /\.(zip|dmg)$/;
  if (!info || typeof info.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(info.version) ||
      semver.valid(info.version) !== info.version || !Array.isArray(info.files) ||
      info.files.length < 1 || info.files.length > 4) {
    throw new Error('정식 업데이트 매니페스트의 형식이 올바르지 않습니다.');
  }
  const names = new Set();
  const files = info.files.map(file => {
    if (!file || typeof file.url !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{1,150}$/.test(file.url) ||
        !permitted.test(file.url) || names.has(file.url) || typeof file.sha512 !== 'string' ||
        !/^[A-Za-z0-9+/]{86}==$/.test(file.sha512) ||
        !Number.isSafeInteger(file.size) || file.size < 1 || file.size > 1024 ** 3) {
      throw new Error('업데이트 파일의 이름이나 무결성 정보가 올바르지 않습니다.');
    }
    names.add(file.url);
    return { url: file.url, sha512: file.sha512, size: file.size };
  });
  if (files.filter(file => file.url.endsWith(requiredExtension)).length !== 1) {
    throw new Error('이 운영체제에 맞는 업데이트 파일이 없습니다.');
  }
  const minimumSystemVersion = typeof info.minimumSystemVersion === 'string' && semver.valid(info.minimumSystemVersion);
  return { version: info.version, files, ...(minimumSystemVersion ? { minimumSystemVersion } : {}) };
}

function resolveVersionedAssets(info) {
  const base = new URL('download/v' + info.version + '/', releases);
  return info.files.map(file => ({ url: new URL(file.url, base), info: file }));
}

function configureSignedFeed(updater, trust, platform) {
  const { GenericProvider } = require('electron-updater/out/providers/GenericProvider.js');
  const name = manifestNames[platform];
  class SignedReleaseProvider extends GenericProvider {
    async getLatestVersion() {
      const [bytes, signature] = await Promise.all([
        getReleaseBytes(new URL(name, feed), 65536),
        getReleaseBytes(new URL(name + '.sig', feed), 256),
      ]);
      return verifiedManifest(bytes, signature, trust.key, platform);
    }
    resolveFiles(info) {
      return resolveVersionedAssets(info);
    }
  }
  updater.setFeedURL({ provider: 'custom', url: feed.href, updateProvider: SignedReleaseProvider });
}

async function verifyDownloadedFile(downloaded) {
  if (!downloaded?.path || !isAbsolute(downloaded.path)) throw new Error('업데이트 파일을 찾지 못했습니다.');
  const stat = lstatSync(downloaded.path);
  if (!stat.isFile() || stat.size !== downloaded.size) throw new Error('업데이트 파일이 변경되었습니다.');
  const expected = downloaded.sha256 ?? downloaded.sha512;
  const hash = createHash(downloaded.sha256 ? 'sha256' : 'sha512');
  for await (const chunk of createReadStream(downloaded.path)) hash.update(chunk);
  if (hash.digest(downloaded.sha256 ? 'hex' : 'base64') !== expected) throw new Error('업데이트 파일이 변경되었습니다.');
}

async function verifyWindowsPublisher(filename, publisher, execute = promisify(execFile)) {
  const powershell = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const literalPath = filename.replaceAll("'", "''");
  const command = [
    "$ErrorActionPreference = 'Stop'",
    '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)',
    `$signature = Get-AuthenticodeSignature -LiteralPath '${literalPath}'`,
    "if ($signature.Status -ne 'Valid') { exit 1 }",
    '$signature.SignerCertificate.Subject',
  ].join('\n');
  const encoded = Buffer.from(command, 'utf16le').toString('base64');
  const { stdout } = await execute(powershell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
    { timeout: 30000, windowsHide: true, encoding: 'utf8' });
  if (stdout.trim() !== publisher) throw new Error('업데이트 설치 파일의 발행자가 일치하지 않습니다.');
}

function createUpdateController({
  updater, isPackaged, platform, arch, trust, isBusy, notify, configure = configureSignedFeed,
  verifyFile = verifyDownloadedFile, verifyPublisher = verifyWindowsPublisher, installTimeout = 30000,
}) {
  const target = (platform === 'darwin' && arch === 'arm64') || (platform === 'win32' && arch === 'x64');
  const enabled = Boolean(updater && isPackaged && target && trust);
  let state = enabled ? { status: 'idle' } : { status: 'disabled', message: '공식 배포본에서 자동 업데이트를 사용할 수 있습니다.' };
  let checkInProgress;
  let installRequested = false;
  let installTimer;
  let expectedFile;
  let downloaded;

  function publish(next) {
    state = next;
    notify({ type: 'update', ...state });
    return state;
  }

  function reportError(error) {
    clearTimeout(installTimer);
    const message = installRequested ? '업데이트가 시작되지 않았습니다. 앱을 닫고 다시 열어 주세요.' :
      (error?.message?.startsWith('업데이트') || error?.message?.startsWith('정식 업데이트')
        ? error.message
        : '업데이트를 확인하거나 다운로드하지 못했습니다. 잠시 후 다시 확인해 주세요.');
    if (state.status !== 'error') publish({ status: 'error', message });
  }

  if (enabled) {
    updater.logger = null;
    updater.autoDownload = false;
    updater.autoInstallOnAppQuit = false;
    updater.autoRunAppAfterInstall = true;
    updater.allowPrerelease = false;
    updater.allowDowngrade = false;
    updater.disableDifferentialDownload = true;
    updater.disableWebInstaller = true;
    if (!trust.publicGitHubRelease) configure(updater, trust, platform);
    updater.on('error', reportError);
    updater.on('download-progress', progress => {
      if (state.status === 'downloading' && Number.isFinite(progress.percent)) {
        publish({ ...state, progress: Math.trunc(Math.max(0, Math.min(100, progress.percent))) });
      }
    });
    updater.on('update-downloaded', info => {
      if (state.status === 'downloading' && info.version === state.version && expectedFile) {
        downloaded = { ...expectedFile, path: info.downloadedFile };
        publish({ status: 'ready', version: info.version, progress: 100 });
      }
    });
  }

  function check() {
    if (!enabled || installRequested || state.status === 'ready') return Promise.resolve(state);
    if (checkInProgress) return checkInProgress;
    publish({ status: 'checking' });
    checkInProgress = Promise.resolve().then(async () => {
      const result = await updater.checkForUpdates();
      if (!result) throw new Error('업데이트 확인을 시작하지 못했습니다.');
      if (!result.isUpdateAvailable) {
        publish({ status: 'current' });
      } else {
        const extension = platform === 'win32' ? '.exe' : '.zip';
        expectedFile = result.updateInfo.files.find(file => file.url.endsWith(extension));
        if (!expectedFile) throw new Error('업데이트 파일을 찾지 못했습니다.');
        publish({ status: 'downloading', version: result.updateInfo.version, progress: 0 });
        await updater.downloadUpdate(result.cancellationToken);
        if (state.status === 'downloading') throw new Error('업데이트 파일 준비를 확인하지 못했습니다.');
      }
    }).catch(reportError).finally(() => { checkInProgress = undefined; }).then(() => state);
    return checkInProgress;
  }

  async function install() {
    if (!enabled || installRequested || state.status !== 'ready') throw new Error('설치할 업데이트가 준비되지 않았습니다.');
    if (isBusy()) throw new Error('진행 중인 작업을 마친 뒤 업데이트를 설치하세요.');
    installRequested = true;
    publish({ status: 'installing', version: state.version });
    try {
      await verifyFile(downloaded);
      if (platform === 'win32' && !trust.publicGitHubRelease) await verifyPublisher(downloaded.path, trust.windowsPublisher);
      await updater.quitAndInstall();
      installTimer = setTimeout(() => reportError(), installTimeout);
      installTimer.unref();
    } catch (error) {
      if (trust.publicGitHubRelease) installRequested = false;
      reportError(error);
    }
  }

  function start() {
    if (!enabled) return;
    setTimeout(check, 1000).unref();
    setInterval(check, updatePeriod).unref();
  }

  return { check, install, start, getState: () => state, isInstalling: () => installRequested };
}

module.exports = { createUpdateController, readTrust, getReleaseBytes, verifiedManifest, resolveVersionedAssets, verifyDownloadedFile, verifyWindowsPublisher };
