'use strict';

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { version } = require('../package.json');
const { verifyRelease } = require('../scripts/verify-github-release.cjs');

const tag = `v${version}`;
const draftTag = 'untagged-485037a76a3a84750773';
const releaseUrl = 'https://github.com/oshs-sc/rental-setup/releases';
const assetNames = [
  `Ohsung-Rental-${version}-win-x64.exe`,
  `Ohsung-Rental-${version}-win-x64.exe.blockmap`,
  `Ohsung-Rental-${version}-mac-arm64.dmg`,
  `Ohsung-Rental-${version}-mac-arm64.dmg.blockmap`,
  `Ohsung-Rental-${version}-mac-arm64.zip`,
  `Ohsung-Rental-${version}-mac-arm64.zip.blockmap`,
];

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'rental-public-release-test-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const assets = assetNames.map(name => {
    const bytes = Buffer.from(`synthetic package ${name}`);
    fs.writeFileSync(path.join(directory, name), bytes);
    return {
      name,
      size: bytes.length,
      digest: `sha256:${createHash('sha256').update(bytes).digest('hex')}`,
      browser_download_url: `${releaseUrl}/download/${draftTag}/${name}`,
    };
  });
  const release = { tag_name: tag, html_url: `${releaseUrl}/tag/${draftTag}`, draft: true, prerelease: false, assets };
  return { directory, release };
}

test('public release requires exact version, six assets, and local SHA-256 matches', async t => {
  const { directory, release } = fixture(t);
  await assert.doesNotReject(() => verifyRelease(release, 'draft', tag, directory));
  const noDigest = structuredClone(release);
  delete noDigest.assets[0].digest;
  await assert.rejects(() => verifyRelease(noDigest, 'draft', tag, directory), /lacks its SHA-256 digest/);
  fs.appendFileSync(path.join(directory, assetNames[0]), 'tampered');
  await assert.rejects(() => verifyRelease(release, 'draft', tag, directory), /size does not match the local build/);
});

test('public release selects the exact draft from release pages and rejects unsafe metadata', async t => {
  const { directory, release } = fixture(t);
  await assert.doesNotReject(() => verifyRelease([[{ tag_name: 'v0.1.0' }, release]], 'draft', tag, directory));
  await assert.rejects(() => verifyRelease(release, 'published', tag, directory), /draft state/);
  await assert.rejects(() => verifyRelease(release, 'draft', 'v99.0.0', directory), /Release tag must/);
  const wrongUrl = structuredClone(release);
  wrongUrl.assets[0].browser_download_url = `https://attacker.example/${wrongUrl.assets[0].name}`;
  await assert.rejects(() => verifyRelease(wrongUrl, 'draft', tag, directory), /URL is invalid/);
  const wrongDraft = structuredClone(release);
  wrongDraft.assets[0].browser_download_url = `${releaseUrl}/download/untagged-deadbeef/${wrongDraft.assets[0].name}`;
  await assert.rejects(() => verifyRelease(wrongDraft, 'draft', tag, directory), /URL is not the expected/);
  const extraAsset = structuredClone(release);
  extraAsset.assets.push({ ...extraAsset.assets[0], name: 'other.exe' });
  await assert.rejects(() => verifyRelease(extraAsset, 'draft', tag, directory), /do not match/);
});

test('published releases require versioned download URLs', async t => {
  const { directory, release } = fixture(t);
  release.draft = false;
  release.html_url = `${releaseUrl}/tag/${tag}`;
  await assert.rejects(() => verifyRelease(release, 'published', tag, directory), /URL is not the expected/);
  for (const asset of release.assets) {
    asset.browser_download_url = `${releaseUrl}/download/${tag}/${asset.name}`;
  }
  await assert.doesNotReject(() => verifyRelease(release, 'published', tag, directory));
});
