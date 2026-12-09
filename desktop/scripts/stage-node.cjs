'use strict';

const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const desktopRoot = path.resolve(__dirname, '..');
const repoRoot = path.resolve(desktopRoot, '..');
const version = fs.readFileSync(path.join(repoRoot, '.node-version'), 'utf8').trim();
if (!/^24\.22\.3$/.test(version)) throw new Error('Bundled CLI Node version must match the reviewed .node-version (24.22.3).');

function defaultTarget() {
  if (process.platform === 'darwin' && process.arch === 'arm64') return 'darwin-arm64';
  if (process.platform === 'win32' && process.arch === 'x64') return 'win-x64';
  throw new Error(`Unsupported build host ${process.platform}-${process.arch}; use Apple Silicon macOS or Windows x64.`);
}

function assertNativeTarget(target) {
  const compatible = (target === 'darwin-arm64' && process.platform === 'darwin' && process.arch === 'arm64') ||
    (target === 'win-x64' && process.platform === 'win32' && process.arch === 'x64');
  if (!compatible) throw new Error(`Node runtime ${target} must be staged on a matching native build runner; current host is ${process.platform}-${process.arch}.`);
}

function digest(bytes) { return createHash('sha256').update(bytes).digest('hex'); }

async function get(url, limit) {
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(30000) });
  if (!response.ok) throw new Error(`Download failed for ${url}: HTTP ${response.status}`);
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > limit) throw new Error(`Download exceeds the permitted size: ${url}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length > limit) throw new Error(`Download exceeds the permitted size: ${url}`);
  return bytes;
}

async function main() {
  const target = process.argv[2] ?? defaultTarget();
  assertNativeTarget(target);
  const files = {
    'darwin-arm64': `node-v${version}-darwin-arm64.tar.xz`,
    'win-x64': `node-v${version}-win-x64.zip`,
  };
  const archiveName = files[target];
  if (!archiveName) throw new Error('Supported Node targets are darwin-arm64 and win-x64.');
  const base = `https://nodejs.org/dist/v${version}/`;
  const sums = (await get(`${base}SHASUMS256.txt`, 1024 * 1024)).toString('utf8');
  const expected = sums.split(/\r?\n/).find(line => line.endsWith(`  ${archiveName}`))?.slice(0, 64);
  if (!expected || !/^[a-f0-9]{64}$/i.test(expected)) throw new Error(`Official Node checksum is missing for ${archiveName}.`);

  const archive = await get(`${base}${archiveName}`, 100 * 1024 * 1024);
  const actual = digest(archive);
  if (actual.toLowerCase() !== expected.toLowerCase()) throw new Error(`Node archive SHA-256 verification failed for ${archiveName}.`);

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ohsung-node-'));
  try {
    const archivePath = path.join(tempRoot, archiveName);
    const extractRoot = path.join(tempRoot, 'extract');
    fs.mkdirSync(extractRoot);
    fs.writeFileSync(archivePath, archive, { flag: 'wx', mode: 0o600 });
    // Windows includes bsdtar with ZIP support. Git Bash can put GNU tar first
    // on PATH, where drive-letter paths are interpreted as remote archives.
    const extractor = process.platform === 'win32'
      ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe')
      : '/usr/bin/tar';
    const extracted = spawnSync(extractor, ['-xf', archiveName, '-C', 'extract'], {
      cwd: tempRoot,
      encoding: 'utf8',
      windowsHide: true,
    });
    if (extracted.error) throw extracted.error;
    if (extracted.status !== 0) throw new Error(`Could not unpack the verified Node archive: ${extracted.stderr || extracted.status}`);

    const binaryName = target === 'win-x64' ? 'node.exe' : 'node';
    const packageRoot = path.join(extractRoot, `node-v${version}-${target}`);
    const sourceBinary = target === 'win-x64' ? path.join(packageRoot, binaryName) : path.join(packageRoot, 'bin', binaryName);
    if (!fs.existsSync(sourceBinary) || !fs.statSync(sourceBinary).isFile()) throw new Error('Expected Node executable is missing after extraction.');
    const output = path.join(desktopRoot, 'staging', 'node');
    fs.rmSync(output, { recursive: true, force: true });
    fs.mkdirSync(output, { recursive: true });
    const outputBinary = path.join(output, binaryName);
    fs.copyFileSync(sourceBinary, outputBinary, fs.constants.COPYFILE_EXCL);
    fs.chmodSync(outputBinary, 0o755);

    const probe = spawnSync(outputBinary, ['--version'], { encoding: 'utf8', timeout: 10000, windowsHide: true });
    if (probe.error) throw probe.error;
    if (probe.status !== 0 || probe.stdout.trim() !== `v${version}`) throw new Error('Staged Node executable failed its version check.');
    process.stdout.write(`Verified Node ${version} (${target}, SHA-256 ${actual})\n`);
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

main().catch(error => {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
});
