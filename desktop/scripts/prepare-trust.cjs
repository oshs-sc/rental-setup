'use strict';

const { createPublicKey } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const desktopRoot = path.resolve(__dirname, '..');
const output = path.join(desktopRoot, 'staging', 'update-trust.json');
const release = process.env.DESKTOP_RELEASE_BUILD === '1' || process.argv.includes('--release');
const publicGitHubRelease = process.env.DESKTOP_PUBLIC_RELEASE_BUILD === '1';

function main() {
  if (release && publicGitHubRelease) throw new Error('Choose either a signed release or a public GitHub release.');
  fs.mkdirSync(path.dirname(output), { recursive: true });
  const rawPublicKey = process.env.DESKTOP_UPDATE_PUBLIC_KEY?.replace(/\\n/g, '\n').trim();
  const windowsPublisher = process.env.DESKTOP_WINDOWS_PUBLISHER?.trim();
  let manifestPublicKey = null;

  if (release) {
    if (!rawPublicKey || !windowsPublisher) throw new Error('릴리스에는 DESKTOP_UPDATE_PUBLIC_KEY와 DESKTOP_WINDOWS_PUBLISHER가 필요합니다.');
    const publicKey = createPublicKey(rawPublicKey);
    if (publicKey.asymmetricKeyType !== 'ed25519') throw new Error('업데이트 공개키는 Ed25519여야 합니다.');
    manifestPublicKey = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  }

  const config = {
    manifestPublicKey,
    windowsPublisher: windowsPublisher || null,
    ...(publicGitHubRelease ? { publicGitHubRelease: true } : {}),
  };
  fs.writeFileSync(output, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  process.stdout.write(release
    ? `Release updater trust configuration prepared at ${output}\n`
    : publicGitHubRelease
      ? `Public GitHub release trust configuration prepared at ${output}.\n`
    : `Development updater trust configuration prepared at ${output}; automatic updates are disabled.\n`);
}

try { main(); } catch (error) {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
}
