'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const desktopRoot = path.resolve(__dirname, '..');
const target = process.argv[2];
const timeoutMs = 30000;

function findApp(root) {
  return fs.readdirSync(root, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && entry.name.endsWith('.app'))
    .map(entry => path.join(root, entry.name));
}

function executableFor(target) {
  if (target === 'darwin-arm64') {
    const apps = findApp(path.join(desktopRoot, 'release', 'mac-arm64'));
    if (apps.length !== 1) throw new Error('Expected one macOS .app bundle for the smoke test.');
    return path.join(apps[0], 'Contents', 'MacOS', 'ohsung-rental-admin');
  }
  if (target === 'win-x64') return path.join(desktopRoot, 'release', 'win-unpacked', 'ohsung-rental-admin.exe');
  throw new Error('Choose darwin-arm64 or win-x64.');
}

function main() {
  const executable = executableFor(target);
  if (!fs.existsSync(executable)) throw new Error(`Packaged app executable is missing: ${executable}`);
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'rental-desktop-smoke-'));
  const child = spawn(executable, [`--user-data-dir=${profile}`, '--desktop-smoke-test'], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let output = '';
  child.stdout.on('data', chunk => { output += chunk.toString(); });
  child.stderr.on('data', chunk => { output += chunk.toString(); });
  const timer = setTimeout(() => child.kill(), timeoutMs);
  child.on('error', error => {
    clearTimeout(timer);
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  });
  child.on('close', (code, signal) => {
    clearTimeout(timer);
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    if (code !== 0) {
      process.stderr.write(`Packaged app smoke test failed (${signal || code}): ${output.slice(-4000)}\n`);
      process.exitCode = 1;
      return;
    }
    if (!output.includes('Desktop renderer and bundled CLI help passed.')) {
      process.stderr.write(`Packaged app exited without the expected renderer/CLI verification: ${output.slice(-4000)}\n`);
      process.exitCode = 1;
      return;
    }
    process.stdout.write('Packaged app renderer and bundled CLI smoke test passed.\n');
  });
}

try { main(); } catch (error) {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
}
