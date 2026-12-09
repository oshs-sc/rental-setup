'use strict';

const path = require('node:path');
const { createRequire } = require('node:module');
const cliRoot = path.resolve(__dirname, '../../..');
const cli = createRequire(path.join(cliRoot, 'package.json'))('./bin/rental-setup.cjs');

process.on('message', request => {
  try {
    cli.enableDesktopInputDigests({ [request.file]: request.sha256 });
    const rows = cli.readRoster(request.file);
    process.send({ type: 'result', rows });
  } catch (error) {
    process.send({ type: 'result', error: String(error.message) });
  } finally {
    process.disconnect();
  }
});

process.send({ type: 'ready' });
