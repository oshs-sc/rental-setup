'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { buildArgs } = require('./commands.cjs');

if (typeof process.send !== 'function' || process.env.OHSUNG_DESKTOP_IPC !== '1') {
  throw new Error('This worker is available only through the desktop IPC bridge.');
}

let started = false;
let currentConfirmation = null;
let cancelBeforeConfirmation = false;
let cancelledByUser = false;
let sequence = 0;
let applying = false;
let operation = 'run';
let loginCommitted = false;

function send(message) {
  if (process.connected) process.send(message);
}

function sendResult(message) {
  if (!process.connected) return;
  process.send(message, () => {
    if (process.connected) process.disconnect();
  });
}

function resolveCliRoot(cliRoot) {
  if (typeof cliRoot !== 'string' || !path.isAbsolute(cliRoot)) throw new Error('CLI 설치 경로가 올바르지 않습니다.');
  const cliEntry = path.join(cliRoot, 'bin', 'rental-setup.cjs');
  if (!fs.existsSync(cliEntry)) throw new Error('CLI 구성 파일을 찾지 못했습니다.');
  return { cliRoot, cliEntry };
}

function validateStart(message) {
  if (!message || typeof message !== 'object' || Array.isArray(message)) throw new Error('잘못된 작업 요청입니다.');
  const { cliRoot, project, command, values, apply } = message;
  const { cliEntry } = resolveCliRoot(cliRoot);
  if (typeof project !== 'string' || !/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(project) || project.startsWith('demo-')) throw new Error('Firebase 프로젝트 ID가 올바르지 않습니다.');
  if (typeof command !== 'string' || !Object.hasOwn(require('./commands.cjs').catalog, command)) throw new Error('지원하지 않는 명령입니다.');
  if (typeof apply !== 'boolean') throw new Error('실행 모드가 올바르지 않습니다.');
  const fullArgs = buildArgs({ project, command, values, apply });
  const expectedFileDigests = message.expectedFileDigests ?? {};
  if (!expectedFileDigests || typeof expectedFileDigests !== 'object' || Array.isArray(expectedFileDigests)) throw new Error('입력 파일 스냅샷이 올바르지 않습니다.');
  for (const [file, digest] of Object.entries(expectedFileDigests)) {
    if (!path.isAbsolute(file) || digest !== null && (typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest))) throw new Error('입력 파일 스냅샷이 올바르지 않습니다.');
  }
  return { cliEntry, project, args: fullArgs.slice(2), apply, expectedFileDigests };
}

function askForConfirmation(phrase) {
  if (cancelBeforeConfirmation) {
    cancelledByUser = true;
    return Promise.resolve(false);
  }
  const challengeId = `${++sequence}-${randomBytes(18).toString('base64url')}`;
  return new Promise(resolve => {
    currentConfirmation = { challengeId, phrase, resolve };
    send({ type: 'confirmation', challengeId, phrase });
  });
}

async function start(message) {
  if (started) throw new Error('이 작업 프로세스는 이미 사용되었습니다.');
  started = true;
  const request = validateStart(message);
  process.env.OHSUNG_PROJECT = request.project;

  // Load the trusted CLI only after the project ID is validated. It remains the
  // sole owner of Firebase authorization, validation, locking, journals, and writes.
  const cli = require(request.cliEntry);
  applying = request.apply;
  cli.enableDesktopInputDigests(request.expectedFileDigests);
  cli.enableDesktopConfirmationHandler(phrase => askForConfirmation(phrase));
  send({ type: 'started', command: message.command, apply: request.apply });
  try {
    const code = await cli.runDesktopCommand(request.args);
    sendResult({ type: 'result', code: Number.isInteger(code) ? code : 1, cancelled: cancelledByUser });
  } catch (error) {
    const messageText = error?.code ?? error?.message ?? '실행 중 오류가 발생했습니다.';
    console.error('실행 실패:', messageText);
    sendResult({ type: 'result', code: 1, cancelled: cancelledByUser, error: String(messageText) });
  }
}

async function login(message) {
  if (started) throw new Error('이 작업 프로세스는 이미 사용되었습니다.');
  started = true;
  operation = 'login';
  if (!message || typeof message !== 'object' || typeof message.reauth !== 'boolean') throw new Error('로그인 요청이 올바르지 않습니다.');
  const { cliRoot } = resolveCliRoot(message.cliRoot);
  const packageFile = path.join(cliRoot, 'node_modules', 'firebase-tools', 'package.json');
  if (!fs.existsSync(packageFile) || require(packageFile).version !== '15.37.0') throw new Error('Firebase CLI 인증 라이브러리 버전을 확인하세요.');
  const auth = require(path.join(cliRoot, 'node_modules', 'firebase-tools', 'lib', 'auth.js'));
  const current = auth.getGlobalDefaultAccount();
  if (!message.reauth && current?.tokens?.refresh_token && typeof current?.user?.email === 'string') {
    sendResult({ type: 'result', code: 0, cancelled: false, accountEmail: current.user.email, alreadySignedIn: true });
    return;
  }
  send({ type: 'login-waiting' });
  const credentials = await auth.loginGoogle(true, current?.user?.email);
  if (!credentials || !credentials.user || typeof credentials.user.email !== 'string' || typeof credentials.tokens?.refresh_token !== 'string') {
    throw new Error('Firebase가 유효한 로그인 정보를 반환하지 않았습니다.');
  }
  auth.recordCredentials(credentials);
  loginCommitted = true;
  sendResult({ type: 'result', code: 0, cancelled: false, accountEmail: credentials.user.email });
}

process.on('message', message => {
  if (!message || typeof message !== 'object' || Array.isArray(message)) return;
  if (message.type === 'start') {
    start(message).catch(error => {
      console.error('실행 실패:', error?.message ?? '작업을 시작하지 못했습니다.');
      sendResult({ type: 'result', code: 1, cancelled: false, error: String(error?.message ?? '작업을 시작하지 못했습니다.') });
    });
    return;
  }
  if (message.type === 'login') {
    login(message).catch(error => {
      console.error('Firebase 로그인 실패:', error?.message ?? '로그인하지 못했습니다.');
      sendResult({ type: 'result', code: 1, cancelled: cancelledByUser, error: String(error?.message ?? '로그인하지 못했습니다.') });
    });
    return;
  }
  if (message.type === 'confirm') {
    const pending = currentConfirmation;
    if (!pending || message.challengeId !== pending.challengeId) return;
    const approved = message.approved === true && message.text === pending.phrase;
    if (!approved) cancelledByUser = true;
    currentConfirmation = null;
    pending.resolve(approved);
    return;
  }
  if (message.type === 'cancel') {
    if (!applying) {
      cancelledByUser = true;
      if (operation === 'login') {
        if (!loginCommitted) process.exit(130);
        return;
      }
      if (process.listenerCount('SIGINT') > 0) {
        process.emit('SIGINT');
        const fallback = setTimeout(() => process.exit(130), 5000);
        fallback.unref();
      } else {
        process.exit(130);
      }
      return;
    }
    if (currentConfirmation) {
      cancelledByUser = true;
      const pending = currentConfirmation;
      currentConfirmation = null;
      pending.resolve(false);
      return;
    }
    // An apply command may have acquired the CLI's lock and be reading its
    // preflight state. Defer cancellation until its required human confirmation
    // rather than killing it and leaving a stale lock or partial journal.
    cancelledByUser = true;
    cancelBeforeConfirmation = true;
  }
});

process.on('disconnect', () => {
  if (operation === 'login' && !loginCommitted) process.exit(130);
});

send({ type: 'ready' });
