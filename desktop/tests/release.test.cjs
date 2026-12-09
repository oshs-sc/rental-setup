'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { generateKeyPairSync } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { version } = require('../package.json');

test('release scripts require both platform builds and reject tampered update artifacts', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'rental-release-test-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const env = {
    ...process.env,
    DESKTOP_ARTIFACTS_DIR: directory,
    DESKTOP_UPDATE_PUBLIC_KEY: publicKey.export({ type: 'spki', format: 'pem' }),
    DESKTOP_UPDATE_SIGNING_KEY_B64: Buffer.from(privateKey.export({ type: 'pkcs8', format: 'pem' })).toString('base64'),
  };
  const run = script => spawnSync(process.execPath, [path.join(__dirname, '..', 'scripts', script)], { env, encoding: 'utf8' });
  const windows = `Ohsung-Rental-${version}-win-x64.exe`;
  const mac = `Ohsung-Rental-${version}-mac-arm64`;
  for (const filename of [windows, windows + '.blockmap', mac + '.dmg', mac + '.dmg.blockmap', mac + '.zip']) {
    fs.writeFileSync(path.join(directory, filename), 'synthetic ' + filename);
  }
  assert.match(run('sign-manifests.cjs').stderr, /Missing release asset/);
  fs.writeFileSync(path.join(directory, mac + '.zip.blockmap'), 'synthetic blockmap');
  for (const script of ['sign-manifests.cjs', 'verify-release-assets.cjs']) {
    const result = run(script);
    assert.equal(result.status, 0, result.stderr);
  }
  fs.appendFileSync(path.join(directory, windows), 'modified');
  const tampered = run('verify-release-assets.cjs');
  assert.equal(tampered.status, 1);
  assert.match(tampered.stderr, /does not match/);
});
