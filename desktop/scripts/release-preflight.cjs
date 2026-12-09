'use strict';

const { createPublicKey } = require('node:crypto');

try {
  const target = process.argv[2] || process.env.DESKTOP_RELEASE_TARGET;
  if (!['darwin-arm64', 'win-x64'].includes(target)) throw new Error('Choose a release target: darwin-arm64 or win-x64.');
  if (process.env.DESKTOP_RELEASE_BUILD === '1' && process.env.DESKTOP_PUBLIC_RELEASE_BUILD === '1') {
    throw new Error('Choose either a signed release or a public GitHub release.');
  }
  if (process.env.DESKTOP_PUBLIC_RELEASE_BUILD === '1') {
    process.stdout.write(`Certificate-free public release build selected for ${target}.\n`);
  } else {
    const required = [
      'DESKTOP_UPDATE_PUBLIC_KEY',
      'DESKTOP_WINDOWS_PUBLISHER',
      'CSC_LINK',
      'CSC_KEY_PASSWORD',
    ];
    if (target === 'darwin-arm64') required.push('CSC_NAME', 'APPLE_API_KEY', 'APPLE_API_KEY_ID', 'APPLE_API_ISSUER');
    for (const key of required) if (!process.env[key]?.trim()) throw new Error(`Required release setting is missing: ${key}`);
    const publicKey = createPublicKey(process.env.DESKTOP_UPDATE_PUBLIC_KEY);
    if (publicKey.asymmetricKeyType !== 'ed25519') throw new Error('Update manifest verification key must use Ed25519.');
    if (!process.env.DESKTOP_WINDOWS_PUBLISHER.includes('CN=')) throw new Error('DESKTOP_WINDOWS_PUBLISHER must be the full Authenticode publisher distinguished name (including CN=).');
    process.stdout.write(`Release signing settings are present for ${target}.\n`);
  }
} catch (error) {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
}
