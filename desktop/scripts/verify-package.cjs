'use strict';

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { parse } = require('yaml');

const desktopRoot = path.resolve(__dirname, '..');
const version = JSON.parse(fs.readFileSync(path.join(desktopRoot, 'package.json'), 'utf8')).version;
const target = process.argv[2];
const release = process.env.DESKTOP_RELEASE_BUILD === '1';
const publicRelease = process.env.DESKTOP_PUBLIC_RELEASE_BUILD === '1';
const prunedFirebaseCliPackages = [
  '@electric-sql/pglite',
  '@electric-sql/pglite-tools',
  '@google-cloud/cloud-sql-connector',
  '@google-cloud/pubsub',
  'pglite-2',
  'pg',
  'pg-gateway',
  're2',
];
if (release && publicRelease) throw new Error('Choose either a signed release or an unsigned public release build.');
if (!['darwin-arm64', 'win-x64'].includes(target)) throw new Error('Choose darwin-arm64 or win-x64.');

function run(command, args, cwd) {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8', timeout: 30000, windowsHide: true });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} validation failed: ${result.stderr || result.status}`);
  return result.stdout;
}

function findAppBundle(root) {
  return fs.readdirSync(root, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && entry.name.endsWith('.app'))
    .map(entry => path.join(root, entry.name));
}

function verifyCommon(resourcesPath, runtimeName) {
  for (const required of [
    path.join(resourcesPath, 'rental-cli', 'bin', 'rental-setup.cjs'),
    path.join(resourcesPath, 'rental-cli', 'bin', 'platform.cjs'),
    path.join(resourcesPath, 'rental-cli', 'node_modules', 'firebase-admin', 'package.json'),
    path.join(resourcesPath, 'rental-cli', 'node_modules', 'firebase-tools', 'package.json'),
    path.join(resourcesPath, 'node', runtimeName),
    path.join(resourcesPath, 'app.asar.unpacked', 'main', 'cli-worker.cjs'),
    path.join(resourcesPath, 'app.asar.unpacked', 'main', 'commands.cjs'),
    path.join(resourcesPath, 'app.asar.unpacked', 'main', 'mac-update-install.cjs'),
    path.join(resourcesPath, 'update-trust.json'),
    path.join(resourcesPath, 'app-update.yml'),
  ]) {
    if (!fs.existsSync(required) || !fs.statSync(required).isFile()) throw new Error(`Packaged runtime resource is missing: ${path.relative(resourcesPath, required)}`);
  }
  const cliModules = path.join(resourcesPath, 'rental-cli', 'node_modules');
  for (const packageName of prunedFirebaseCliPackages) {
    if (fs.existsSync(path.resolve(cliModules, ...packageName.split('/')))) {
      throw new Error(`Unused Firebase CLI package was included in the installer: ${packageName}`);
    }
  }
  const node = path.join(resourcesPath, 'node', runtimeName);
  const expected = fs.readFileSync(path.join(desktopRoot, '..', '.node-version'), 'utf8').trim();
  if (run(node, ['--version']).trim() !== `v${expected}`) throw new Error('Bundled Node version does not match .node-version.');
  const runtimeCheck = [
    "const assert = require('node:assert/strict');",
    "const adminApp = require('firebase-admin/app');",
    "const adminAuth = require('firebase-admin/auth');",
    "const adminFirestore = require('firebase-admin/firestore');",
    "require('firebase-admin/security-rules');",
    "assert.equal(typeof adminApp.initializeApp, 'function');",
    "assert.equal(typeof adminAuth.getAuth, 'function');",
    "assert.equal(typeof adminFirestore.getFirestore, 'function');",
    "const auth = require('./node_modules/firebase-tools/lib/auth.js');",
    "const api = require('./node_modules/firebase-tools/lib/api.js');",
    "assert.equal(typeof auth.getGlobalDefaultAccount, 'function');",
    "assert.equal(typeof api.clientId, 'function');",
    "assert.equal(typeof api.clientSecret, 'function');",
  ].join('\n');
  run(node, ['-e', runtimeCheck], path.join(resourcesPath, 'rental-cli'));
  const trust = JSON.parse(fs.readFileSync(path.join(resourcesPath, 'update-trust.json'), 'utf8'));
  if (publicRelease && (trust.publicGitHubRelease !== true || trust.manifestPublicKey !== null || trust.windowsPublisher !== null)) {
    throw new Error('Public packages must carry the certificate-free GitHub release trust marker.');
  }
  if (release && typeof trust.manifestPublicKey !== 'string') throw new Error('Release package does not pin its update manifest public key.');
  return trust;
}

function verifyMac() {
  const output = path.join(desktopRoot, 'release', 'mac-arm64');
  const apps = findAppBundle(output);
  if (apps.length !== 1) throw new Error('Expected one Apple Silicon application bundle.');
  const app = apps[0];
  const resources = path.join(app, 'Contents', 'Resources');
  const trust = verifyCommon(resources, 'node');
  for (const required of [
    path.join(app, 'Contents', 'MacOS', 'ohsung-rental-admin'),
    path.join(resources, 'app.asar'),
  ]) {
    if (!fs.existsSync(required) || !fs.statSync(required).isFile()) throw new Error(`Packaged macOS app resource is missing: ${path.relative(app, required)}`);
  }
  // Public macOS builds are ad-hoc signed so Gatekeeper can launch them after
  // the user approves Open Anyway. Verify integrity without requiring a
  // Developer ID certificate or notarization.
  run('codesign', ['--verify', '--deep', '--strict', '--verbose=2', app]);
  run('codesign', ['--verify', '--strict', '--verbose=2', path.join(resources, 'node', 'node')]);
  const expected = `Ohsung-Rental-${version}-mac-arm64`;
  for (const ext of ['.dmg', '.zip', '.dmg.blockmap', '.zip.blockmap']) {
    if (!fs.existsSync(path.join(desktopRoot, 'release', `${expected}${ext}`))) throw new Error(`Missing macOS ${ext} installer.`);
  }
  if (release) {
    const dmg = path.join(desktopRoot, 'release', `${expected}.dmg`);
    if (!publicRelease) {
      run('codesign', ['--verify', '--strict', dmg]);
      run('xcrun', ['stapler', 'validate', app]);
    }
  }
  const buildType = publicRelease ? 'public ad-hoc-signed release app' : release ? 'Developer ID installer with notarized app' : 'ad-hoc-signed development app';
  process.stdout.write(`Verified macOS arm64 app resources and ${buildType}.\n`);
  return trust;
}

function verifyWindows() {
  const output = path.join(desktopRoot, 'release', 'win-unpacked');
  const resources = path.join(output, 'resources');
  const trust = verifyCommon(resources, 'node.exe');
  const config = parse(fs.readFileSync(path.join(resources, 'app-update.yml'), 'utf8'));
  if (release && !publicRelease && JSON.stringify(config.publisherName) !== JSON.stringify([trust.windowsPublisher])) {
    throw new Error('Windows app-update.yml publisherName must exactly match the pinned signer distinguished name.');
  }
  const installer = path.join(desktopRoot, 'release', `Ohsung-Rental-${version}-win-x64.exe`);
  if (!fs.existsSync(installer) || fs.statSync(installer).size < 1) throw new Error('Missing Windows NSIS installer.');
  if (release && !publicRelease) {
    const signature = run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `$s = Get-AuthenticodeSignature -LiteralPath '${installer.replace(/'/g, "''")}'; [pscustomobject]@{ Status = [string]$s.Status; Subject = [string]$s.SignerCertificate.Subject } | ConvertTo-Json -Compress`]);
    const info = JSON.parse(signature);
    if (info.Status !== 'Valid' || info.Subject !== trust.windowsPublisher) throw new Error('Windows installer Authenticode signature does not match the pinned publisher.');
  }
  const buildType = publicRelease ? 'unsigned public release' : release ? 'Authenticode-signed' : 'unsigned development';
  process.stdout.write(`Verified Windows x64 app resources and ${buildType} installer.\n`);
  return trust;
}

try {
  if (target === 'darwin-arm64') verifyMac();
  else verifyWindows();
} catch (error) {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
}
