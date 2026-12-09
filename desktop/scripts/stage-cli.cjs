'use strict';

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const desktopRoot = path.resolve(__dirname, '..');
const repoRoot = path.resolve(desktopRoot, '..');
const stagingRoot = path.join(desktopRoot, 'staging', 'rental-cli');
const sourceFiles = [
  'package.json',
  'package-lock.json',
];
const sourceDirectories = ['bin', 'config', 'lib', 'scripts'];
// The desktop app uses Firebase CLI only to read the existing login through
// lib/auth.js. These packages serve Firebase CLI emulator/hosting features and
// are not used by rental-setup's own commands or Firebase Admin SDK.
const unusedFirebaseCliPackages = [
  '@electric-sql/pglite',
  '@electric-sql/pglite-tools',
  '@google-cloud/cloud-sql-connector',
  '@google-cloud/pubsub',
  'pglite-2',
  'pg',
  'pg-gateway',
  're2',
];

function copyTree(from, to) {
  const stat = fs.lstatSync(from);
  if (stat.isSymbolicLink()) throw new Error(`CLI staging refuses symlinks: ${from}`);
  if (stat.isDirectory()) {
    fs.mkdirSync(to, { recursive: true });
    for (const name of fs.readdirSync(from)) copyTree(path.join(from, name), path.join(to, name));
    return;
  }
  if (!stat.isFile()) throw new Error(`CLI staging refuses non-regular files: ${from}`);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL);
  fs.chmodSync(to, stat.mode & 0o777);
}

function pruneUnusedFirebaseCliPackages(nodeModules) {
  const firebaseToolsPackage = path.join(nodeModules, 'firebase-tools', 'package.json');
  const firebaseTools = JSON.parse(fs.readFileSync(firebaseToolsPackage, 'utf8'));
  if (firebaseTools.version !== '15.37.0') {
    throw new Error('Review Firebase CLI runtime pruning before changing its pinned version.');
  }

  for (const packageName of unusedFirebaseCliPackages) {
    const packagePath = path.resolve(nodeModules, ...packageName.split('/'));
    if (!packagePath.startsWith(`${path.resolve(nodeModules)}${path.sep}`)) {
      throw new Error(`Invalid Firebase CLI package pruning path: ${packageName}`);
    }
    fs.rmSync(packagePath, { recursive: true, force: true });
  }
}

function pruneDevelopmentArtifacts(directory) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const filename = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      pruneDevelopmentArtifacts(filename);
    } else if (entry.isFile() && /(?:\.[cm]?[jt]s\.map|\.d\.[cm]?ts|\.tsbuildinfo)$/i.test(entry.name)) {
      fs.unlinkSync(filename);
    }
  }
}

function verifyRuntimeModules(stagingRoot) {
  const source = [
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
  const result = spawnSync(process.execPath, ['-e', source], {
    cwd: stagingRoot,
    encoding: 'utf8',
    timeout: 30000,
    windowsHide: true,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`Staged Firebase runtime module check failed: ${result.stderr || result.status}`);
  }
}

function main() {
  fs.rmSync(stagingRoot, { recursive: true, force: true });
  fs.mkdirSync(stagingRoot, { recursive: true });
  for (const name of sourceFiles) copyTree(path.join(repoRoot, name), path.join(stagingRoot, name));
  for (const name of sourceDirectories) copyTree(path.join(repoRoot, name), path.join(stagingRoot, name));

  const packageJson = JSON.parse(fs.readFileSync(path.join(stagingRoot, 'package.json'), 'utf8'));
  if (packageJson.version !== '3.0.1' || !packageJson.dependencies?.['firebase-admin'] || !packageJson.dependencies?.['firebase-tools']) {
    throw new Error('Staged CLI package metadata does not match the reviewed rental-setup CLI.');
  }

  const npmCli = process.env.npm_execpath;
  if (!npmCli || !path.isAbsolute(npmCli)) throw new Error('Run this command through `npm run stage:cli` so the pinned npm CLI can be used.');
  const result = spawnSync(process.execPath, [npmCli, 'ci', '--omit=dev', '--no-audit', '--no-fund'], {
    cwd: stagingRoot,
    env: { ...process.env, NODE_ENV: 'production' },
    stdio: 'inherit',
    windowsHide: true,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`Production CLI dependency installation failed (${result.status ?? 'signal'}).`);

  // The CLI uses package APIs directly and never launches npm scripts via PATH.
  // npm's per-package command shims are unnecessary in the installed app.
  const nodeModules = path.join(stagingRoot, 'node_modules');
  fs.rmSync(path.join(nodeModules, '.bin'), { recursive: true, force: true });
  pruneUnusedFirebaseCliPackages(nodeModules);
  // The desktop worker consumes compiled JavaScript, not declarations or source maps.
  // Keep executable files, package metadata, data, and third-party notices.
  pruneDevelopmentArtifacts(nodeModules);
  verifyRuntimeModules(stagingRoot);

  const entry = path.join(stagingRoot, 'bin', 'rental-setup.cjs');
  if (!fs.statSync(entry).isFile()) throw new Error('CLI entry point is missing from staged files.');
  process.stdout.write(`Staged CLI with production dependencies at ${stagingRoot}\n`);
}

if (require.main === module) {
  try { main(); } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}

module.exports = { pruneUnusedFirebaseCliPackages, verifyRuntimeModules };
