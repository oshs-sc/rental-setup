'use strict';

const { createPublicKey } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

function findAppBundle(appOutDir) {
  return fs.readdirSync(appOutDir, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && entry.name.endsWith('.app'))
    .map(entry => path.join(appOutDir, entry.name));
}

module.exports = async function afterPack(context) {
  const release = process.env.DESKTOP_RELEASE_BUILD === '1';
const publicRelease = process.env.DESKTOP_PUBLIC_RELEASE_BUILD === '1';
  const appBundles = context.electronPlatformName === 'darwin' ? findAppBundle(context.appOutDir) : [];
  if (context.electronPlatformName === 'darwin' && appBundles.length !== 1) throw new Error('Expected exactly one packaged macOS app bundle.');
  const resources = context.electronPlatformName === 'darwin'
    ? path.join(appBundles[0], 'Contents', 'Resources')
    : path.join(context.appOutDir, 'resources');
  // electron-builder omits node_modules from extraResources. These are the
  // standalone CLI's locked packages and must land outside the Electron ASAR.
  const dependencies = path.resolve(__dirname, '..', 'staging', 'rental-cli', 'node_modules');
  fs.cpSync(dependencies, path.join(resources, 'rental-cli', 'node_modules'), {
    recursive: true,
    verbatimSymlinks: true,
    filter: filename => path.basename(filename) !== '.bin',
  });
  const trustPath = path.join(resources, 'update-trust.json');
  const trust = JSON.parse(fs.readFileSync(trustPath, 'utf8'));
  if (release) {
    const key = createPublicKey(trust.manifestPublicKey);
    if (key.asymmetricKeyType !== 'ed25519') throw new Error('Packaged updater trust key is not Ed25519.');
    if (context.electronPlatformName === 'win32' && !trust.windowsPublisher) throw new Error('Windows release lacks the Authenticode publisher identity.');
  }
  if (publicRelease && trust.publicGitHubRelease !== true) throw new Error('Public release package lacks its GitHub update trust marker.');

  if (context.electronPlatformName === 'darwin') {
    const nodePath = path.join(resources, 'node', 'node');
    if (!fs.existsSync(nodePath) || (fs.statSync(nodePath).mode & 0o111) === 0) throw new Error('Bundled macOS Node runtime is missing or not executable.');
  }
};
