'use strict';

const release = process.env.DESKTOP_RELEASE_BUILD === '1';
const publicRelease = process.env.DESKTOP_PUBLIC_RELEASE_BUILD === '1';
const releaseTarget = process.env.DESKTOP_RELEASE_TARGET;
const macIdentity = release ? process.env.CSC_NAME : '-';
const windowsPublisher = process.env.DESKTOP_WINDOWS_PUBLISHER?.trim();

if (release && publicRelease) {
  throw new Error('Choose either a signed release or a public GitHub release.');
}
if (release && releaseTarget === 'darwin-arm64' && !macIdentity) {
  throw new Error('릴리스 빌드에는 CSC_NAME(Developer ID Application)이 필요합니다.');
}
if (release && releaseTarget === 'win-x64' && !windowsPublisher) {
  throw new Error('릴리스 빌드에는 Authenticode DESKTOP_WINDOWS_PUBLISHER가 필요합니다.');
}

module.exports = {
  appId: 'kr.oshs.rental.admin',
  productName: 'Ohsung Rental Admin',
  executableName: 'ohsung-rental-admin',
  npmRebuild: false,
  forceCodeSigning: release,
  directories: {
    output: 'release',
    buildResources: 'build',
  },
  files: [
    'main/**/*',
    'dist/renderer/**/*',
    'package.json',
    '!**/*.map',
    '!**/*.tsbuildinfo',
  ],
  asar: true,
  asarUnpack: [
    'main/cli-worker.cjs',
    'main/commands.cjs',
    'main/mac-update-install.cjs',
  ],
  extraResources: [
    { from: 'build/icon.png', to: 'icon.png' },
    {
      from: 'staging/rental-cli',
      to: 'rental-cli',
      filter: ['**/*'],
    },
    {
      from: 'staging/node',
      to: 'node',
      filter: ['node', 'node.exe'],
    },
    {
      from: 'staging/update-trust.json',
      to: 'update-trust.json',
    },
  ],
  mac: {
    icon: 'build/icon.icns',
    target: [
      { target: 'dmg', arch: ['arm64'] },
      { target: 'zip', arch: ['arm64'] },
    ],
    artifactName: 'Ohsung-Rental-${version}-mac-arm64.${ext}',
    category: 'public.app-category.productivity',
    hardenedRuntime: true,
    gatekeeperAssess: false,
    entitlements: 'build/entitlements.mac.plist',
    entitlementsInherit: 'build/entitlements.mac.plist',
    identity: macIdentity,
    notarize: release,
  },
  dmg: { sign: release },
  win: {
    icon: 'build/icon.ico',
    target: [{ target: 'nsis', arch: ['x64'] }],
    artifactName: 'Ohsung-Rental-${version}-win-x64.${ext}',
    verifyUpdateCodeSignature: !publicRelease,
    ...(windowsPublisher ? { signtoolOptions: { publisherName: [windowsPublisher] } } : {}),
  },
  nsis: {
    installerIcon: 'build/icon.ico',
    uninstallerIcon: 'build/icon.ico',
    oneClick: false,
    perMachine: false,
    allowToChangeInstallationDirectory: true,
    createDesktopShortcut: true,
    createStartMenuShortcut: true,
    deleteAppDataOnUninstall: false,
    differentialPackage: true,
  },
  publish: [
    {
      provider: 'github',
      owner: 'oshs-sc',
      repo: 'rental-setup',
      releaseType: 'release',
    },
  ],
  afterPack: './scripts/after-pack.cjs',
};
