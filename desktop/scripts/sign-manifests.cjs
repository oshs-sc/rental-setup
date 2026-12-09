'use strict';

const { createHash, createPrivateKey, createPublicKey, sign, verify } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const desktopRoot = path.resolve(__dirname, '..');
const artifactsRoot = path.resolve(process.env.DESKTOP_ARTIFACTS_DIR || path.join(desktopRoot, 'release-assets'));
const version = JSON.parse(fs.readFileSync(path.join(desktopRoot, 'package.json'), 'utf8')).version;
const privateKeyBase64 = process.env.DESKTOP_UPDATE_SIGNING_KEY_B64;
const publicKeyPem = process.env.DESKTOP_UPDATE_PUBLIC_KEY;
const accepted = new Set([
  `Ohsung-Rental-${version}-win-x64.exe`,
  `Ohsung-Rental-${version}-win-x64.exe.blockmap`,
  `Ohsung-Rental-${version}-mac-arm64.dmg`,
  `Ohsung-Rental-${version}-mac-arm64.dmg.blockmap`,
  `Ohsung-Rental-${version}-mac-arm64.zip`,
  `Ohsung-Rental-${version}-mac-arm64.zip.blockmap`,
]);

function sha512(file) { return createHash('sha512').update(fs.readFileSync(file)).digest('base64'); }
function yamlString(value) { return JSON.stringify(value); }

function makeManifest(asset) {
  const filePath = path.join(artifactsRoot, asset);
  const stat = fs.lstatSync(filePath);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size < 1) throw new Error(`Release asset is not a non-empty regular file: ${asset}`);
  const hash = sha512(filePath);
  return Buffer.from([
    `version: ${yamlString(version)}`,
    'files:',
    `  - url: ${yamlString(asset)}`,
    `    sha512: ${yamlString(hash)}`,
    `    size: ${stat.size}`,
    `path: ${yamlString(asset)}`,
    `sha512: ${yamlString(hash)}`,
    '',
  ].join('\n'), 'utf8');
}

function main() {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('Desktop release version must be a stable x.y.z version.');
  if (!privateKeyBase64 || !publicKeyPem) throw new Error('Release manifest signing key and pinned public key are required.');
  const privateKey = createPrivateKey(Buffer.from(privateKeyBase64, 'base64').toString('utf8'));
  const publicKey = createPublicKey(publicKeyPem);
  if (privateKey.asymmetricKeyType !== 'ed25519' || publicKey.asymmetricKeyType !== 'ed25519') throw new Error('Release manifest keys must use Ed25519.');
  const derived = createPublicKey(privateKey).export({ type: 'spki', format: 'der' });
  if (!derived.equals(publicKey.export({ type: 'spki', format: 'der' }))) throw new Error('Release manifest key pair does not match.');

  const files = fs.readdirSync(artifactsRoot);
  if (files.some(name => !accepted.has(name))) throw new Error('Unexpected release asset name; only the fixed ASCII release artifacts are accepted.');
  for (const asset of accepted) if (!files.includes(asset)) throw new Error(`Missing release asset: ${asset}`);

  for (const [platform, asset] of [
    ['latest.yml', `Ohsung-Rental-${version}-win-x64.exe`],
    ['latest-mac.yml', `Ohsung-Rental-${version}-mac-arm64.zip`],
  ]) {
    const manifest = makeManifest(asset);
    const signature = sign(null, manifest, privateKey);
    if (!verify(null, manifest, publicKey, signature)) throw new Error(`Could not verify generated ${platform} signature.`);
    const manifestPath = path.join(artifactsRoot, platform);
    const signaturePath = `${manifestPath}.sig`;
    fs.writeFileSync(manifestPath, manifest, { flag: 'wx', mode: 0o644 });
    fs.writeFileSync(signaturePath, `${signature.toString('base64')}\n`, { flag: 'wx', mode: 0o644 });
    process.stdout.write(`Generated and verified ${platform} and raw-byte Ed25519 signature.\n`);
  }
}

try { main(); } catch (error) {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
}
