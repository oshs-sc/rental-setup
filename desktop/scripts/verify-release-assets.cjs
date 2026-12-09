'use strict';

const { createHash, createPublicKey, verify } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { parse } = require('yaml');

const desktopRoot = path.resolve(__dirname, '..');
const root = path.resolve(process.env.DESKTOP_ARTIFACTS_DIR || path.join(desktopRoot, 'release-assets'));
const version = JSON.parse(fs.readFileSync(path.join(desktopRoot, 'package.json'), 'utf8')).version;
const keyValue = process.env.DESKTOP_UPDATE_PUBLIC_KEY;
const trustedPublicKey = keyValue ? createPublicKey(keyValue) : null;

function sha512(file) { return createHash('sha512').update(fs.readFileSync(file)).digest('base64'); }
function assertFile(filename) {
  const file = path.join(root, filename);
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size < 1) throw new Error(`Invalid release file ${filename}.`);
  return { file, stat };
}

function verifyManifest(filename, assetName) {
  const { file: manifestPath } = assertFile(filename);
  const { file: signaturePath } = assertFile(`${filename}.sig`);
  const manifestBytes = fs.readFileSync(manifestPath);
  const signatureText = fs.readFileSync(signaturePath, 'ascii').trim();
  if (!trustedPublicKey || trustedPublicKey.asymmetricKeyType !== 'ed25519' || !/^[A-Za-z0-9+/]{86}==$/.test(signatureText)) {
    throw new Error(`Invalid pinned update key or signature format in ${filename}.`);
  }
  const signature = Buffer.from(signatureText, 'base64');
  if (!verify(null, manifestBytes, trustedPublicKey, signature)) throw new Error(`Signature is invalid for ${filename}.`);
  const manifest = parse(manifestBytes.toString('utf8'), { maxAliasCount: 0 });
  if (manifest.version !== version || !Array.isArray(manifest.files) || manifest.files.length !== 1) throw new Error(`${filename} has unexpected version or file count.`);
  const item = manifest.files[0];
  const { stat } = assertFile(assetName);
  if (item.url !== assetName || item.size !== stat.size || item.sha512 !== sha512(path.join(root, assetName)) || manifest.path !== assetName || manifest.sha512 !== item.sha512) {
    throw new Error(`${filename} does not match the corresponding release asset.`);
  }
}

try {
  if (!trustedPublicKey || trustedPublicKey.asymmetricKeyType !== 'ed25519') throw new Error('DESKTOP_UPDATE_PUBLIC_KEY is required to verify release manifests.');
  const expected = [
    `Ohsung-Rental-${version}-win-x64.exe`,
    `Ohsung-Rental-${version}-win-x64.exe.blockmap`,
    `Ohsung-Rental-${version}-mac-arm64.dmg`,
    `Ohsung-Rental-${version}-mac-arm64.dmg.blockmap`,
    `Ohsung-Rental-${version}-mac-arm64.zip`,
    `Ohsung-Rental-${version}-mac-arm64.zip.blockmap`,
    'latest.yml',
    'latest.yml.sig',
    'latest-mac.yml',
    'latest-mac.yml.sig',
  ].sort();
  const actual = fs.readdirSync(root).sort();
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error('Release asset folder contains missing or unexpected files.');
  verifyManifest('latest.yml', `Ohsung-Rental-${version}-win-x64.exe`);
  verifyManifest('latest-mac.yml', `Ohsung-Rental-${version}-mac-arm64.zip`);
  process.stdout.write('All release assets and raw-byte Ed25519 update manifest signatures verified.\n');
} catch (error) {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
}
