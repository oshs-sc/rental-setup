'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const crypto = require('node:crypto');
const os = require('node:os');
const path = require('node:path');
const { fork } = require('node:child_process');
const { test } = require('node:test');
const { createCliBridge, OUTPUT_LIMIT } = require('../main/cli-bridge.cjs');
const { outputFilter } = require('../main/cli-bridge.cjs');
const cliRootPath = path.resolve(__dirname, '../..');

function makeCliRoot({ loginModule = '', runnerSource } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rental-desktop-cli-'));
  fs.mkdirSync(path.join(root, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(root, 'bin', 'rental-setup.cjs'), runnerSource ?? `
let confirm;
exports.enableDesktopInputDigests = () => {};
exports.enableDesktopConfirmationHandler = handler => { confirm = handler; };
exports.runDesktopCommand = async args => {
  console.log(JSON.stringify(args));
  if (!args.includes('--apply')) return 0;
  return await confirm('PRODUCTS-ADD ohsung-rental') ? 0 : 0;
};
`);
  if (loginModule) {
    const authDir = path.join(root, 'node_modules', 'firebase-tools', 'lib');
    fs.mkdirSync(path.join(authDir, 'bin'), { recursive: true });
    fs.writeFileSync(path.join(root, 'node_modules', 'firebase-tools', 'package.json'), JSON.stringify({ version: '15.37.0' }));
    fs.writeFileSync(path.join(authDir, 'auth.js'), loginModule);
  }
  return root;
}

function waitForEvent(events, type, timeoutMs = 5000) {
  const existing = events.find(event => event.type === type);
  if (existing) return Promise.resolve(existing);
  return new Promise((resolve, reject) => {
    const until = Date.now() + timeoutMs;
    const timer = setInterval(() => {
      const event = events.find(item => item.type === type);
      if (event) { clearInterval(timer); resolve(event); }
      else if (Date.now() >= until) { clearInterval(timer); reject(new Error(`Timed out waiting for ${type}`)); }
    }, 10);
  });
}

test('apply requires a matching dry-run and human-entered CLI confirmation', async t => {
  const cliRoot = makeCliRoot();
  t.after(() => fs.rmSync(cliRoot, { recursive: true, force: true }));
  const events = [];
  const bridge = createCliBridge({ cliRoot, nodePath: process.execPath, emit: event => events.push(event) });
  const request = { project: 'ohsung-rental', command: 'products-add', values: { category: '가상', name: '테스트', number: '1' } };

  const refused = await bridge.run({ ...request, apply: true });
  assert.equal(refused.code, 1);
  assert.match(refused.error, /사전 검사/);

  const preview = await bridge.run(request);
  assert.equal(preview.code, 0);
  assert.equal(bridge.isBusy(), false);

  const challengePromise = waitForEvent(events, 'confirmation');
  const applying = bridge.run({ ...request, apply: true });
  const challenge = await challengePromise;
  assert.equal(bridge.confirm({ challengeId: challenge.challengeId, text: '틀린 문구' }), false);
  assert.equal(bridge.isBusy(), true);
  assert.equal(bridge.confirm({ challengeId: challenge.challengeId, text: challenge.phrase }), true);
  assert.equal((await applying).code, 0);
  assert.equal(bridge.isBusy(), false);
  assert(events.some(event => event.type === 'busy' && event.busy === true));
  assert(events.some(event => event.type === 'busy' && event.busy === false));
});

test('file edits after preview invalidate apply before starting the worker', async t => {
  const cliRoot = makeCliRoot();
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'rental-desktop-input-'));
  t.after(() => fs.rmSync(cliRoot, { recursive: true, force: true }));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'products.json');
  fs.writeFileSync(file, '[{"category":"가상","name":"우산","displayNo":1}]\n');
  const events = [];
  const bridge = createCliBridge({ cliRoot, nodePath: process.execPath, emit: event => events.push(event) });
  const request = { project: 'ohsung-rental', command: 'products-import', values: { file } };
  assert.equal((await bridge.run(request)).code, 0);
  fs.writeFileSync(file, '[{"category":"가상","name":"우산","displayNo":2}]\n');
  const result = await bridge.run({ ...request, apply: true });
  assert.equal(result.code, 1);
  assert.match(result.error, /사전 검사/);
  assert.equal(events.filter(event => event.type === 'confirmation').length, 0);
});

test('preview cancellation uses worker IPC and runs process exit cleanup', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'rental-desktop-cancel-'));
  const marker = path.join(directory, 'cleaned.txt');
  const cliRoot = makeCliRoot({ runnerSource: `
const fs = require('node:fs');
let confirm;
exports.enableDesktopInputDigests = () => {};
exports.enableDesktopConfirmationHandler = handler => { confirm = handler; };
exports.runDesktopCommand = async () => {
  process.on('exit', () => fs.writeFileSync(${JSON.stringify(marker)}, 'cleaned'));
  console.log('preview is waiting');
  return await new Promise(() => {});
};
` });
  t.after(() => fs.rmSync(cliRoot, { recursive: true, force: true }));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const events = [];
  const bridge = createCliBridge({ cliRoot, nodePath: process.execPath, emit: event => events.push(event) });
  const running = bridge.run({ project: 'ohsung-rental', command: 'help', values: {} });
  await waitForEvent(events, 'output');
  assert.equal(bridge.cancel(), true);
  const result = await running;
  assert.equal(result.cancelled, true);
  assert.equal(fs.readFileSync(marker, 'utf8'), 'cleaned');
});

test('register accepts a journal only from the CLI private folder', async t => {
  const cliRoot = makeCliRoot();
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'rental-desktop-home-'));
  const homeKey = process.platform === 'win32' ? 'USERPROFILE' : 'HOME';
  const previousHome = process.env[homeKey];
  const previousLocalAppData = process.env.LOCALAPPDATA;
  process.env[homeKey] = directory;
  if (process.platform === 'win32') process.env.LOCALAPPDATA = directory;
  const privateDirectory = process.platform === 'win32'
    ? path.join(directory, 'OhsungRental-private')
    : path.join(directory, '.ohsung-rental-private');
  fs.mkdirSync(privateDirectory, { recursive: true, mode: 0o700 });
  const roster = path.join(directory, 'roster.json');
  const journal = path.join(privateDirectory, 'roster-credentials.json');
  fs.writeFileSync(roster, '[{"studentId":"2600001","name":"가상 학생"}]\n');
  fs.writeFileSync(journal, '{"synthetic":true}\n', { mode: 0o600 });
  t.after(() => {
    if (previousHome === undefined) delete process.env[homeKey]; else process.env[homeKey] = previousHome;
    if (previousLocalAppData === undefined) delete process.env.LOCALAPPDATA; else process.env.LOCALAPPDATA = previousLocalAppData;
    fs.rmSync(cliRoot, { recursive: true, force: true });
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const bridge = createCliBridge({ cliRoot, nodePath: process.execPath });
  const base = { project: 'ohsung-rental', command: 'register', values: { roster, journal } };
  assert.equal((await bridge.run(base)).code, 0);
  const rejected = await bridge.run({ ...base, values: { ...base.values, journal: roster } });
  assert.equal(rejected.code, 1);
  assert.match(rejected.error, /개인 폴더/);
});

test('CLI parses only the exact file bytes whose digest the bridge approved', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'rental-desktop-digest-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'roster.json');
  const approved = Buffer.from('[{"studentId":"2600001","name":"가상 학생"}]\n');
  fs.writeFileSync(file, approved);
  const digest = crypto.createHash('sha256').update(approved).digest('hex');
  fs.writeFileSync(file, '[{"studentId":"2600002","name":"바뀐 학생"}]\n');
  const child = fork(path.join(__dirname, 'fixtures', 'input-digest-worker.cjs'), [], {
    execPath: process.execPath,
    execArgv: [],
    env: { ...process.env, OHSUNG_DESKTOP_IPC: '1', OHSUNG_PROJECT: 'ohsung-rental' },
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    serialization: 'json',
  });
  const result = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { child.kill(); reject(new Error('Timed out waiting for digest worker.')); }, 5000);
    child.on('message', message => {
      if (message.type === 'ready') child.send({ file, sha256: digest });
      if (message.type === 'result') { clearTimeout(timer); resolve(message); }
    });
    child.on('error', error => { clearTimeout(timer); reject(error); });
  });
  assert.match(result.error, /사전 검사 후 변경/);
});

test('real CLI register preview checks the same roster and private journal snapshots without Firebase', { skip: process.platform === 'win32' }, async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'rental-desktop-real-cli-'));
  const previousHome = process.env.HOME;
  process.env.HOME = directory;
  const privateDirectory = path.join(directory, '.ohsung-rental-private');
  fs.mkdirSync(privateDirectory, { mode: 0o700 });
  const roster = path.join(directory, 'virtual-roster.json');
  const journal = path.join(privateDirectory, 'virtual-roster-credentials.json');
  const rows = [{ studentId: '2600001', name: '가상 학생' }];
  fs.writeFileSync(roster, `${JSON.stringify(rows)}\n`);
  const bulk = require('../../bin/bulk-register.cjs');
  fs.writeFileSync(journal, `${JSON.stringify(bulk.makeJournal('ohsung-rental', rows))}\n`, { mode: 0o600 });
  t.after(() => {
    if (previousHome === undefined) delete process.env.HOME; else process.env.HOME = previousHome;
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const events = [];
  const bridge = createCliBridge({ cliRoot: cliRootPath, nodePath: process.execPath, emit: event => events.push(event) });
  const result = await bridge.run({ project: 'ohsung-rental', command: 'register', values: { roster, journal } });
  assert.equal(result.code, 0);
  assert.equal(result.cancelled, false);
  assert(events.some(event => event.type === 'output' && /명단 형식 검사 완료/.test(event.text)));
  assert.equal(events.some(event => event.type === 'output' && event.text.includes('password')), false);
});

test('output is bounded and masks the entered password', () => {
  const events = [];
  const write = outputFilter(event => events.push(event), ['sensitive-passphrase']);
  write(`password=sensitive-passphrase\n${'x'.repeat(OUTPUT_LIMIT + 50)}`);
  const text = events.map(event => event.text).join('');
  assert.equal(text.includes('sensitive-passphrase'), false);
  assert.match(text, /\[숨김\]/);
  assert.match(text, /나머지를 생략했습니다/);
  assert(Buffer.byteLength(text, 'utf8') <= OUTPUT_LIMIT + 100);
});

test('login uses the pinned Firebase auth library and records credentials only after browser auth completes', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'rental-desktop-auth-'));
  const root = path.join(directory, 'cli');
  const logFile = path.join(directory, 'auth-call.json');
  const savedFile = path.join(directory, 'auth-saved.json');
  const auth = `
const fs = require('node:fs');
const callFile = ${JSON.stringify(logFile)};
const savedFile = ${JSON.stringify(savedFile)};
exports.getGlobalDefaultAccount = () => ({ user: { email: 'old@example.test' }, tokens: { refresh_token: 'prior-token' } });
exports.loginGoogle = async (localhost, userHint) => {
  fs.writeFileSync(callFile, JSON.stringify({ localhost, userHint }));
  return { user: { email: 'admin@example.test' }, tokens: { refresh_token: 'fresh-token' }, scopes: ['scope'] };
};
exports.recordCredentials = credentials => fs.writeFileSync(savedFile, JSON.stringify(credentials));
`;
  fs.mkdirSync(path.dirname(path.join(root, 'bin', 'rental-setup.cjs')), { recursive: true });
  fs.writeFileSync(path.join(root, 'bin', 'rental-setup.cjs'), '// fixture\n');
  fs.mkdirSync(path.join(root, 'node_modules', 'firebase-tools', 'lib', 'bin'), { recursive: true });
  fs.writeFileSync(path.join(root, 'node_modules', 'firebase-tools', 'package.json'), JSON.stringify({ version: '15.37.0' }));
  fs.writeFileSync(path.join(root, 'node_modules', 'firebase-tools', 'lib', 'auth.js'), auth);
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));

  const bridge = createCliBridge({ cliRoot: root, nodePath: process.execPath });
  const result = await bridge.login({ reauth: true });
  assert.equal(result.code, 0);
  assert.equal(result.accountEmail, 'admin@example.test');
  assert.deepEqual(JSON.parse(fs.readFileSync(logFile, 'utf8')), { localhost: true, userHint: 'old@example.test' });
  assert.equal(JSON.parse(fs.readFileSync(savedFile, 'utf8')).tokens.refresh_token, 'fresh-token');
});

const stalledAuth = `
exports.getGlobalDefaultAccount = () => undefined;
exports.loginGoogle = () => new Promise(() => {});
exports.recordCredentials = () => { throw new Error('Unexpected write in a pending login'); };
`;

test('cancelling a pending browser login releases the app for other work', { timeout: 5000 }, async t => {
  const cliRoot = makeCliRoot({ loginModule: stalledAuth });
  t.after(() => fs.rmSync(cliRoot, { recursive: true, force: true }));
  let waiting;
  const started = new Promise(resolve => { waiting = resolve; });
  const bridge = createCliBridge({
    cliRoot,
    nodePath: process.execPath,
    emit: event => {
      if (event.type === 'login-waiting') waiting();
    },
  });
  const login = bridge.login();
  await started;
  assert.equal(bridge.isBusy(), true);
  assert.equal(bridge.cancel(), true);
  assert.equal((await login).cancelled, true);
  assert.equal(bridge.isBusy(), false);
  assert.equal((await bridge.run({ project: 'test-rental-desktop', command: 'help', values: {} })).code, 0);
});

test('a browser callback that never arrives times out and releases the app', { timeout: 5000 }, async t => {
  const cliRoot = makeCliRoot({ loginModule: stalledAuth });
  t.after(() => fs.rmSync(cliRoot, { recursive: true, force: true }));
  const bridge = createCliBridge({ cliRoot, nodePath: process.execPath, loginTimeoutMs: 350 });
  const result = await bridge.login();
  assert.equal(result.code, 1);
  assert.equal(result.cancelled, false);
  assert.match(result.error, /로그인 시간이 초과/);
  assert.equal(bridge.isBusy(), false);
});
