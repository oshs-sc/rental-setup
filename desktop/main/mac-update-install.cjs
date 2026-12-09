'use strict';

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

async function waitForExit(pid) {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    try {
      process.kill(pid, 0);
    } catch (error) {
      if (error.code === 'ESRCH') return;
      throw error;
    }
    await delay(100);
  }
  throw new Error('The previous app did not exit.');
}

function installBundle(installPath, staging, openApp) {
  const next = path.join(staging, 'next.app');
  const previous = path.join(staging, 'previous.app');
  fs.renameSync(installPath, previous);
  try {
    fs.renameSync(next, installPath);
    openApp(installPath);
  } catch (error) {
    if (fs.existsSync(installPath)) fs.renameSync(installPath, next);
    fs.renameSync(previous, installPath);
    openApp(installPath);
    throw error;
  } finally {
    if (fs.existsSync(installPath) && !fs.existsSync(previous)) fs.rmSync(staging, { recursive: true, force: true });
  }
  fs.rmSync(staging, { recursive: true, force: true });
}

async function main(installPath, staging, pid, profile) {
  const parent = Number(pid);
  if (!Number.isSafeInteger(parent) || parent < 2 ||
      !path.isAbsolute(installPath) || path.extname(installPath) !== '.app' ||
      !path.isAbsolute(staging) || path.dirname(staging) !== path.dirname(installPath) ||
      !path.basename(staging).startsWith('.ohsung-update-') ||
      !path.isAbsolute(profile)) throw new Error('Invalid update path.');
  await waitForExit(parent);
  installBundle(installPath, staging, bundle => {
    execFileSync('/usr/bin/open', ['-n', bundle, '--args', `--user-data-dir=${profile}`], { timeout: 15000, stdio: 'ignore' });
  });
}

if (require.main === module) {
  // Relaunch the replacement as an app when this helper runs under Electron Node.
  delete process.env.ELECTRON_RUN_AS_NODE;
  main(...process.argv.slice(2)).catch(() => { process.exitCode = 1; });
}

module.exports = { installBundle };
