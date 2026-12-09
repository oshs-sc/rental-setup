'use strict';

const { createHash } = require('node:crypto');
const fs = require('node:fs');
const { createReadStream } = require('node:fs');
const path = require('node:path');

const version = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8')).version;
const expectedTag = `v${version}`;
const releasePath = '/oshs-sc/rental-setup/releases';
const expectedAssets = [
  `Ohsung-Rental-${version}-win-x64.exe`,
  `Ohsung-Rental-${version}-win-x64.exe.blockmap`,
  `Ohsung-Rental-${version}-mac-arm64.dmg`,
  `Ohsung-Rental-${version}-mac-arm64.dmg.blockmap`,
  `Ohsung-Rental-${version}-mac-arm64.zip`,
  `Ohsung-Rental-${version}-mac-arm64.zip.blockmap`,
];

function selectRelease(raw, tag) {
  const candidates = (Array.isArray(raw) ? raw.flat(Infinity) : [raw])
    .filter(item => item && typeof item === 'object' && item.tag_name === tag);
  if (candidates.length !== 1) throw new Error(`Expected exactly one GitHub release for ${tag}; found ${candidates.length}.`);
  return candidates[0];
}

async function sha256File(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

function githubReleaseUrl(value) {
  const url = new URL(value);
  if (url.origin !== 'https://github.com' || url.username || url.password || url.search || url.hash) {
    throw new Error('GitHub release URL is invalid.');
  }
  return url;
}

async function verifyRelease(raw, state, tag, assetsDirectory = path.join(__dirname, '..', 'release-assets')) {
  if (!['draft', 'published'].includes(state)) throw new Error('Choose expected release state: draft or published.');
  if (tag !== expectedTag) throw new Error(`Release tag must be ${expectedTag}.`);
  const info = selectRelease(raw, tag);
  const draft = info.draft ?? info.isDraft;
  if (draft !== (state === 'draft')) throw new Error(`Release draft state is ${draft}; expected ${state === 'draft'}.`);
  if (info.prerelease === true) throw new Error('Prerelease releases cannot be offered as stable updates.');
  if (!Array.isArray(info.assets)) throw new Error('GitHub release assets are missing.');
  let downloadTag = expectedTag;
  if (draft) {
    const draftPath = githubReleaseUrl(info.html_url).pathname;
    const tagPrefix = `${releasePath}/tag/`;
    const draftTag = draftPath.slice(tagPrefix.length);
    if (!draftPath.startsWith(tagPrefix) || !/^untagged-[a-f0-9]+$/.test(draftTag)) {
      throw new Error('GitHub release does not have the expected draft URL.');
    }
    downloadTag = draftTag;
  }

  const releaseAssets = new Map();
  for (const asset of info.assets) {
    if (!asset || typeof asset.name !== 'string' || releaseAssets.has(asset.name)) throw new Error('GitHub release contains an invalid or duplicate asset name.');
    releaseAssets.set(asset.name, asset);
  }
  const names = [...releaseAssets.keys()].sort();
  const expected = [...expectedAssets].sort();
  if (JSON.stringify(names) !== JSON.stringify(expected)) {
    const missing = expected.filter(name => !releaseAssets.has(name));
    const unexpected = names.filter(name => !expected.includes(name));
    throw new Error(`Release assets do not match this desktop version (missing: ${missing.join(', ') || 'none'}; unexpected: ${unexpected.join(', ') || 'none'}).`);
  }

  const root = path.resolve(assetsDirectory);
  const rootStat = fs.lstatSync(root);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) throw new Error('Local release asset folder is missing or invalid.');
  for (const name of expectedAssets) {
    const asset = releaseAssets.get(name);
    if (!Number.isSafeInteger(asset.size) || asset.size < 1) throw new Error(`GitHub release asset has invalid size: ${name}.`);
    if (typeof asset.digest !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(asset.digest)) {
      throw new Error(`GitHub release asset lacks its SHA-256 digest: ${name}.`);
    }
    const url = githubReleaseUrl(asset.browser_download_url);
    const expectedPath = `${releasePath}/download/${downloadTag}/${name}`;
    if (url.pathname !== expectedPath) {
      throw new Error(`GitHub release asset URL is not the expected download: ${name}.`);
    }

    const file = path.join(root, name);
    const localStat = fs.lstatSync(file);
    if (!localStat.isFile() || localStat.isSymbolicLink() || localStat.size !== asset.size) {
      throw new Error(`GitHub release asset size does not match the local build: ${name}.`);
    }
    if (`sha256:${await sha256File(file)}` !== asset.digest) throw new Error(`GitHub release asset digest does not match local build: ${name}.`);
  }
}

if (require.main === module) {
  (async () => {
    const file = process.argv[2];
    const state = process.argv[3];
    const tag = process.argv[4];
    const assetsDirectory = process.argv[5];
    if (!file) throw new Error('Provide the GitHub Release API response JSON path.');
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    await verifyRelease(raw, state, tag, assetsDirectory);
    process.stdout.write(`GitHub release ${tag} has all six expected assets with SHA-256 digests matching the local builds, and is ${state}.\n`);
  })().catch(error => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  });
}

module.exports = { verifyRelease, selectRelease };
