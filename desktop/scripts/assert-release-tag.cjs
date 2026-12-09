'use strict';

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

try {
  const tag = process.argv[2];
  if (typeof tag !== 'string' || !/^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/.test(tag)) {
    throw new Error('Select an existing stable vX.Y.Z tag; prerelease and build suffixes are not accepted.');
  }
  const desktopRoot = path.resolve(__dirname, '..');
  const version = JSON.parse(fs.readFileSync(path.join(desktopRoot, 'package.json'), 'utf8')).version;
  if (tag !== `v${version}`) throw new Error(`Release tag ${tag} does not match desktop/package.json version ${version}.`);
  const checkedOutTag = execFileSync('git', ['describe', '--tags', '--exact-match', 'HEAD'], { encoding: 'utf8' }).trim();
  if (checkedOutTag !== tag) throw new Error(`Checkout is ${checkedOutTag}, not the requested stable tag.`);
  process.stdout.write(`Stable tag ${tag} matches the checked out desktop version.\n`);
} catch (error) {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
}
