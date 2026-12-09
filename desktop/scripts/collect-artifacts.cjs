'use strict';

const fs = require('node:fs');
const path = require('node:path');

const desktopRoot = path.resolve(__dirname, '..');
const releaseRoot = path.join(desktopRoot, 'release');
const target = process.argv[2];
const version = JSON.parse(fs.readFileSync(path.join(desktopRoot, 'package.json'), 'utf8')).version;
const expected = target === 'darwin-arm64'
  ? ['dmg', 'dmg.blockmap', 'zip', 'zip.blockmap'].map(extension => `Ohsung-Rental-${version}-mac-arm64.${extension}`)
  : target === 'win-x64'
    ? [`Ohsung-Rental-${version}-win-x64.exe`, `Ohsung-Rental-${version}-win-x64.exe.blockmap`]
    : null;

try {
  if (!expected) throw new Error('Choose darwin-arm64 or win-x64.');
  if (!fs.existsSync(releaseRoot)) throw new Error('Build output folder is missing.');
  fs.rmSync(path.join(desktopRoot, 'release-assets'), { recursive: true, force: true });
  const destination = path.join(desktopRoot, 'release-assets');
  fs.mkdirSync(destination, { recursive: true });
  for (const name of expected) {
    const source = path.join(releaseRoot, name);
    const stat = fs.lstatSync(source);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size < 1) throw new Error(`Built artifact is empty, linked or invalid: ${name}`);
    fs.copyFileSync(source, path.join(destination, name), fs.constants.COPYFILE_EXCL);
    process.stdout.write(`Collected ${name} (${stat.size} bytes).\n`);
  }
} catch (error) {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
}
