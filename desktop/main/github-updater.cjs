'use strict';

const { createHash, randomBytes } = require('node:crypto');
const { spawn } = require('node:child_process');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const { pipeline } = require('node:stream/promises');
const { Transform, Readable } = require('node:stream');
const semver = require('semver');
const { prepareMacUpdate } = require('./mac-update.cjs');
const { verifyDownloadedFile } = require('./updater.cjs');

const repository = 'oshs-sc/rental-setup';
const metadataUrl = `https://api.github.com/repos/${repository}/releases/latest`;
const assetBase = `https://github.com/${repository}/releases/download/`;
const assetHosts = new Set(['github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com']);
const latestReleaseLimit = 256 * 1024;

function publicUpdateInfo(release, current, platform) {
  if (!release || release.draft !== false || release.prerelease !== false ||
      !/^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/.test(release.tag_name)) {
    throw new Error('정식 업데이트 버전을 확인하지 못했습니다.');
  }
  const version = release.tag_name.slice(1);
  if (!semver.gt(version, current)) return null;
  const suffix = platform === 'darwin' ? 'mac-arm64.zip' : 'win-x64.exe';
  const name = `Ohsung-Rental-${version}-${suffix}`;
  const downloadUrl = assetBase + release.tag_name + '/' + name;
  const matches = Array.isArray(release.assets) ? release.assets.filter(asset => asset?.name === name) : [];
  const [asset] = matches;
  if (matches.length !== 1 || asset.state !== 'uploaded' || asset.browser_download_url !== downloadUrl ||
      !Number.isSafeInteger(asset.size) || asset.size < 1 || asset.size > 1024 ** 3 ||
      !/^sha256:[a-f0-9]{64}$/.test(asset.digest)) {
    throw new Error('업데이트 파일의 무결성 정보를 확인하지 못했습니다.');
  }
  return { version, files: [{ url: name, downloadUrl, size: asset.size, sha256: asset.digest.slice(7) }] };
}

async function latestPublicRelease(fetchFile = fetch) {
  const response = await fetchFile(metadataUrl, {
    redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(12000),
    headers: { Accept: 'application/vnd.github+json' },
  });
  if (response.status === 404) {
    await response.body?.cancel();
    return null;
  }
  if (!response.ok || !response.body) throw new Error('업데이트 정보를 가져오지 못했습니다.');
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > latestReleaseLimit) throw new Error('업데이트 정보가 너무 큽니다.');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

async function downloadResponse(url, fetchFile, signal) {
  let address = new URL(url);
  for (let redirects = 0; redirects < 5; redirects++) {
    if (address.protocol !== 'https:' || !assetHosts.has(address.hostname) ||
        address.username || address.password || address.port) throw new Error('업데이트 주소가 올바르지 않습니다.');
    const response = await fetchFile(address, { redirect: 'manual', signal });
    const location = response.headers.get('location');
    if ([301, 302, 303, 307, 308].includes(response.status) && location) {
      await response.body?.cancel();
      address = new URL(location, address);
      continue;
    }
    if (response.ok && response.body) return response;
    await response.body?.cancel();
    break;
  }
  throw new Error('업데이트 파일을 다운로드하지 못했습니다.');
}

async function streamAsset(asset, destination, progress, fetchFile = fetch) {
  const signal = AbortSignal.timeout(10 * 60 * 1000);
  const response = await downloadResponse(asset.downloadUrl, fetchFile, signal);
  const partial = destination + '.' + randomBytes(8).toString('hex') + '.part';
  let size = 0;
  let previousProgress = -1;
  const hash = createHash('sha256');
  const check = new Transform({
    transform(chunk, _encoding, callback) {
      size += chunk.length;
      if (size > asset.size) return callback(new Error('업데이트 파일 크기가 올바르지 않습니다.'));
      hash.update(chunk);
      const percent = Math.floor(size * 100 / asset.size);
      if (percent !== previousProgress) {
        progress({ percent });
        previousProgress = percent;
      }
      callback(null, chunk);
    },
  });
  try {
    await pipeline(Readable.fromWeb(response.body), check, fs.createWriteStream(partial, { flags: 'wx', mode: 0o700 }), { signal });
    if (size !== asset.size || hash.digest('hex') !== asset.sha256) throw new Error('업데이트 파일 검증에 실패했습니다.');
    await fs.promises.rename(partial, destination);
  } finally {
    await fs.promises.rm(partial, { force: true });
  }
}

function launchDetached(executable, args, cwd, env = process.env) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { cwd, env, detached: true, stdio: 'ignore', windowsHide: true });
    child.once('error', reject);
    child.once('spawn', () => { child.unref(); resolve(); });
  });
}

function createGitHubUpdater({ app, platform, executable, resources, fetchFile = fetch }) {
  const updater = new EventEmitter();
  const cache = path.join(app.getPath('userData'), 'release-updates');
  let info;
  let file;

  updater.checkForUpdates = async () => {
    const current = app.getVersion();
    const entries = await fs.promises.readdir(cache, { withFileTypes: true }).catch(() => []);
    await Promise.all(entries.map(async entry => {
      const version = /^Ohsung-Rental-(\d+\.\d+\.\d+)-(?:mac-arm64\.zip|win-x64\.exe)$/.exec(entry.name)?.[1];
      if (entry.isFile() && version && semver.valid(version) && semver.lte(version, current)) {
        await fs.promises.rm(path.join(cache, entry.name), { force: true }).catch(() => {});
      }
    }));
    const latest = await latestPublicRelease(fetchFile);
    info = latest && publicUpdateInfo(latest, current, platform);
    return { isUpdateAvailable: Boolean(info), updateInfo: info };
  };
  updater.downloadUpdate = async () => {
    const [asset] = info.files;
    await fs.promises.mkdir(cache, { mode: 0o700, recursive: true });
    const destination = path.join(cache, asset.url);
    try {
      await verifyDownloadedFile({ ...asset, path: destination });
    } catch {
      await streamAsset(asset, destination, value => updater.emit('download-progress', value), fetchFile);
    }
    file = destination;
    updater.emit('update-downloaded', { version: info.version, downloadedFile: file });
  };
  updater.quitAndInstall = async () => {
    if (platform === 'darwin') {
      const update = await prepareMacUpdate(file, executable, info.version);
      const helper = path.join(resources, 'app.asar.unpacked', 'main', 'mac-update-install.cjs');
      try {
        await launchDetached(executable, [
          helper, update.installPath, update.staging, String(process.pid), app.getPath('userData'),
        ], path.dirname(update.installPath), { ...process.env, ELECTRON_RUN_AS_NODE: '1' });
      } catch (error) {
        await fs.promises.rm(update.staging, { recursive: true, force: true });
        throw error;
      }
    } else {
      await launchDetached(file, ['--updated', '/S', '--force-run'], cache);
    }
    app.quit();
  };
  return updater;
}

module.exports = { createGitHubUpdater, publicUpdateInfo, latestPublicRelease, streamAsset };
