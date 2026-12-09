'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { StringDecoder } = require('node:string_decoder');
const { fork } = require('node:child_process');
const { catalog, fields, buildArgs } = require('./commands.cjs');

const OUTPUT_LIMIT = 512 * 1024;
const OUTPUT_CHUNK_LIMIT = 12 * 1024;
const FILE_SIZE_LIMIT = 24 * 1024 * 1024;
const PREVIEW_TTL_MS = 5 * 60 * 1000;
const LOGIN_TIMEOUT_MS = 5 * 60 * 1000;
const FILE_FIELDS = new Set(['roster', 'journal', 'file']);
const APP_ENV_KEYS = [
  'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'HOMEDRIVE', 'HOMEPATH',
  'SystemRoot', 'WINDIR', 'PATH', 'TMP', 'TEMP', 'TMPDIR', 'LANG', 'LC_ALL',
  'LC_CTYPE', 'TZ', 'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'SSL_CERT_FILE', 'SSL_CERT_DIR',
];
const ANSI = /\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007]*(?:\u0007|\u001b\\))/g;

function asPlainObject(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError(`${label} must be an object.`);
  return value;
}

function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stable(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function hmacFingerprint(secret, value) {
  return crypto.createHmac('sha256', secret).update(stable(value)).digest('hex');
}

function cloneValues(values) {
  asPlainObject(values, 'values');
  const out = {};
  for (const [key, value] of Object.entries(values)) {
    if (typeof value !== 'string' && typeof value !== 'boolean' && value !== null && value !== undefined) {
      throw new TypeError(`Invalid value for ${key}.`);
    }
    out[key] = value;
  }
  return out;
}

function childEnvironment(project) {
  const env = {};
  for (const key of APP_ENV_KEYS) if (typeof process.env[key] === 'string') env[key] = process.env[key];
  env.NODE_ENV = 'production';
  env.OHSUNG_DESKTOP_IPC = '1';
  env.OHSUNG_PROJECT = project;
  return env;
}

function sanitizeText(raw, secretValues = []) {
  let text = String(raw).replace(ANSI, '').replace(/\r(?!\n)/g, '\n');
  text = text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
  const secrets = [...new Set(secretValues.filter(value => typeof value === 'string' && value.length >= 3))]
    .sort((left, right) => right.length - left.length);
  for (const secret of secrets) text = text.replaceAll(secret, '[비밀번호 숨김]');
  return text.replace(/((?:"?(?:initial[-_ ]?password|password|비밀번호)"?)\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,}]+)/gi, '$1[숨김]');
}

function outputFilter(emit, secretValues = []) {
  let total = 0;
  let truncated = false;

  return raw => {
    const text = sanitizeText(raw, secretValues);
    if (!text || truncated) return;

    const remaining = OUTPUT_LIMIT - total;
    if (remaining <= 0) {
      truncated = true;
      emit({ type: 'output', text: '\n[출력이 너무 길어 나머지를 생략했습니다.]\n' });
      return;
    }
    const bytes = Buffer.from(text, 'utf8');
    const kept = bytes.length > remaining ? bytes.subarray(0, remaining).toString('utf8').replace(/\uFFFD$/, '') : text;
    total += Buffer.byteLength(kept, 'utf8');
    for (let offset = 0; offset < kept.length; offset += OUTPUT_CHUNK_LIMIT) {
      emit({ type: 'output', text: kept.slice(offset, offset + OUTPUT_CHUNK_LIMIT) });
    }
    if (bytes.length > remaining) {
      truncated = true;
      emit({ type: 'output', text: '\n[출력이 너무 길어 나머지를 생략했습니다.]\n' });
    }
  };
}

async function digestFile(file, { allowMissing = false, label = '입력 파일' } = {}) {
  if (!path.isAbsolute(file)) throw new Error(`${label}: 현재 기기에서 선택한 절대 경로를 사용하세요.`);
  if (path.extname(file).toLowerCase() !== '.json') throw new Error(`${label}: JSON 파일을 선택하세요.`);
  let before;
  try { before = await fs.promises.lstat(file); }
  catch (error) {
    if (allowMissing && error?.code === 'ENOENT') return { path: path.resolve(file), sha256: null, bytes: 0 };
    throw new Error(`${label}: 파일을 읽을 수 없습니다.`);
  }
  if (!before.isFile() || before.isSymbolicLink() || before.size > FILE_SIZE_LIMIT) throw new Error(`${label}: 일반 JSON 파일(최대 24MB)만 사용할 수 있습니다.`);
  const handle = await fs.promises.open(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  const hash = crypto.createHash('sha256');
  let bytesRead = 0;
  try {
    const opened = await handle.stat();
    if (!opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino) throw new Error(`${label}: 파일이 선택 후 변경되었습니다.`);
    const stream = handle.createReadStream({ autoClose: false });
    await new Promise((resolve, reject) => {
      stream.on('data', chunk => { bytesRead += chunk.length; hash.update(chunk); });
      stream.on('error', reject);
      stream.on('end', resolve);
    });
    const after = await handle.stat();
    if (bytesRead !== opened.size || opened.size !== after.size || opened.mtimeMs !== after.mtimeMs) throw new Error(`${label}: 파일을 읽는 동안 내용이 바뀌었습니다.`);
    return { path: path.resolve(file), sha256: hash.digest('hex'), bytes: bytesRead };
  } finally {
    await handle.close();
  }
}

function privateDirectory(project) {
  const suffix = project === 'ohsung-rental' ? '' : `-${project}`;
  if (process.platform === 'win32') {
    const root = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    return path.join(root, `OhsungRental-private${suffix}`);
  }
  return path.join(os.homedir(), `.ohsung-rental-private${suffix}`);
}

async function digestSelectedFiles(project, command, values) {
  const digests = {};
  const privateRoot = command === 'register' || command === 'add' ? privateDirectory(project) : null;
  if (command === 'register' && typeof values.journal === 'string' && values.journal) {
    const relative = path.relative(privateRoot, path.dirname(path.resolve(values.journal)));
    if (relative !== '') {
      throw new Error('발급 기록은 CLI 개인 폴더에서 선택하세요.');
    }
  }
  for (const key of FILE_FIELDS) {
    const file = values[key];
    if (typeof file !== 'string' || file === '') continue;
    digests[key] = await digestFile(file, { label: fields[key].label });
  }
  if (command === 'register' || command === 'add') {
    let journal;
    if (command === 'add') journal = path.join(privateRoot, `add-${values.student}-credentials.json`);
    else if (typeof values.journal === 'string' && values.journal) journal = values.journal;
    else {
      const roster = path.resolve(values.roster);
      const filename = path.basename(roster, '.json');
      journal = path.join(privateRoot, `${filename}-credentials.json`);
    }
    if (!Object.values(digests).some(item => item.path === path.resolve(journal))) {
      digests.__journal = await digestFile(journal, { allowMissing: true, label: '개인 발급 기록' });
    }
  }
  return digests;
}

function createCliBridge({ cliRoot, nodePath, emit = () => {}, selectFile, workerPath, electronRuntime = false, loginTimeoutMs = LOGIN_TIMEOUT_MS } = {}) {
  if (typeof cliRoot !== 'string' || !path.isAbsolute(cliRoot)) throw new TypeError('cliRoot must be an absolute path.');
  if (typeof nodePath !== 'string' || !path.isAbsolute(nodePath)) throw new TypeError('nodePath must be an absolute path.');
  const entry = path.join(cliRoot, 'bin', 'rental-setup.cjs');
  const firebasePackage = path.join(cliRoot, 'node_modules', 'firebase-tools', 'package.json');
  const worker = workerPath ?? path.join(__dirname, 'cli-worker.cjs');
  if (!fs.existsSync(entry)) throw new Error('CLI 파일 경로를 확인하세요.');
  if (!fs.existsSync(nodePath)) throw new Error('앱에 포함된 Node 런타임을 찾을 수 없습니다.');
  if (!fs.existsSync(worker)) throw new Error('CLI 작업 모듈을 찾을 수 없습니다.');

  const fingerprintSecret = crypto.randomBytes(32);
  let active = null;
  let lastPreview = null;
  const send = event => {
    try { emit(event); } catch { /* A closed renderer must not interrupt CLI cleanup. */ }
  };
  const busy = value => send({ type: 'busy', busy: value });

  function finish(job) {
    if (active !== job) return;
    active = null;
    busy(false);
  }

  function createOutput(job, extraSecrets = []) {
    const secrets = [...extraSecrets];
    if (job?.values?.['initial-password']) secrets.push(job.values['initial-password']);
    return outputFilter(send, secrets);
  }

  function safeResult(result, job) {
    return {
      code: Number.isInteger(result?.code) ? result.code : 1,
      cancelled: result?.cancelled === true,
      ...(typeof result?.error === 'string' ? { error: sanitizeText(result.error, job?.values?.['initial-password'] ? [job.values['initial-password']] : []).slice(0, 500) } : {}),
      ...(typeof result?.accountEmail === 'string' ? { accountEmail: sanitizeText(result.accountEmail).slice(0, 254) } : {}),
      ...(typeof result?.alreadySignedIn === 'boolean' ? { alreadySignedIn: result.alreadySignedIn } : {}),
    };
  }

  function stopLogin(job) {
    const child = job.child;
    if (!child || job.loginStopTimer) return;
    job.loginStopTimer = setTimeout(() => child.kill(), 2000);
    if (child.connected) child.send({ type: 'cancel' }, error => {
      if (error) child.kill();
    });
  }

  async function run(request) {
    if (active) throw new Error('다른 작업이 진행 중입니다.');
    asPlainObject(request, 'request');
    const { project, command } = request;
    const values = cloneValues(request.values ?? {});
    const apply = request.apply === true;
    if (request.apply !== undefined && typeof request.apply !== 'boolean') throw new Error('실행 모드가 올바르지 않습니다.');
    const args = buildArgs({ project, command, values, apply });
    const commandInfo = catalog[command];
    const job = { kind: 'run', command, project, values, apply, args, confirmed: false, cancelRequested: false };
    active = job;
    busy(true);

    try {
      const files = await digestSelectedFiles(project, command, values);
      if (job.cancelRequested) {
        const final = safeResult({ code: 130, cancelled: true }, job);
        send({ type: 'result', ...final, command, apply });
        return final;
      }
      const fingerprint = hmacFingerprint(fingerprintSecret, { project, command, values, files });
      if (apply) {
        const preview = lastPreview;
        lastPreview = null;
        if (!commandInfo.write || !preview || preview.fingerprint !== fingerprint || Date.now() - preview.at > PREVIEW_TTL_MS) {
          throw new Error('같은 입력으로 최근 사전 검사를 먼저 실행하세요. 사전 검사 후 다른 작업을 했다면 다시 검사해야 합니다.');
        }
      } else {
        // Only the latest unchanged request can be applied. A later preview replaces it.
        lastPreview = null;
      }

      const expectedFileDigests = Object.fromEntries(Object.values(files).map(item => [item.path, item.sha256]));
      const result = await runWorker(job, { type: 'start', cliRoot, project, command, values, apply, expectedFileDigests });
      const final = safeResult(result, job);
      if (commandInfo.write && !apply && final.code === 0 && !final.cancelled) {
        lastPreview = { fingerprint, at: Date.now() };
      }
      send({ type: 'result', ...final, command, apply });
      return final;
    } catch (error) {
      const result = { code: 1, cancelled: job.cancelRequested, error: sanitizeText(error?.message ?? '작업을 시작하지 못했습니다.', values['initial-password'] ? [values['initial-password']] : []).slice(0, 500) };
      send({ type: 'result', ...result, command, apply });
      return result;
    } finally {
      finish(job);
    }
  }

  function runWorker(job, startMessage) {
    return new Promise((resolve, reject) => {
      let child;
      try {
        child = fork(worker, [], {
          cwd: cliRoot,
          execPath: nodePath,
          env: { ...childEnvironment(job.project), ...(electronRuntime && { ELECTRON_RUN_AS_NODE: '1' }) },
          execArgv: [],
          stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
          serialization: 'json',
          windowsHide: true,
        });
      } catch (error) {
        reject(new Error(`CLI 프로세스를 시작하지 못했습니다: ${error.message}`));
        return;
      }
      job.child = child;
      const output = createOutput(job);
      const outDecoder = new StringDecoder('utf8');
      const errDecoder = new StringDecoder('utf8');
      child.stdout?.on('data', chunk => output(outDecoder.write(chunk)));
      child.stderr?.on('data', chunk => output(errDecoder.write(chunk)));

      let ready = false;
      let resultMessage = null;
      let settled = false;
      const readyTimer = setTimeout(() => {
        if (!ready && !settled) {
          child.kill();
          rejectOnce(new Error('CLI 프로세스가 준비되지 않았습니다.'));
        }
      }, 10_000);
      const loginTimer = job.kind === 'login' ? setTimeout(() => {
        job.loginExpired = true;
        stopLogin(job);
      }, loginTimeoutMs) : null;
      const clearTimers = () => {
        clearTimeout(readyTimer);
        clearTimeout(loginTimer);
        clearTimeout(job.loginStopTimer);
      };
      const resolveOnce = value => {
        if (settled) return;
        settled = true;
        clearTimers();
        resolve(value);
      };
      const rejectOnce = error => {
        if (settled) return;
        settled = true;
        clearTimers();
        reject(error);
      };

      child.on('message', message => {
        if (!message || typeof message !== 'object') return;
        if (message.type === 'ready') {
          ready = true;
          clearTimeout(readyTimer);
          try {
            child.send(startMessage);
          } catch (error) {
            rejectOnce(error);
          }
          return;
        }
        if (message.type === 'confirmation') {
          const challengeId = crypto.randomBytes(18).toString('base64url');
          job.confirmation = { challengeId, workerChallengeId: message.challengeId, phrase: String(message.phrase ?? '') };
          if (job.cancelRequested) {
            child.send({ type: 'cancel' });
            return;
          }
          send({ type: 'confirmation', challengeId, phrase: job.confirmation.phrase });
          return;
        }
        if (message.type === 'output' && typeof message.text === 'string') {
          output(message.text);
          return;
        }
        if (message.type === 'login-waiting' && job.kind === 'login' && !job.cancelRequested && !job.loginExpired) {
          send({ type: 'login-waiting' });
          return;
        }
        if (message.type === 'result') resultMessage = safeResult(message, job);
      });

      child.on('error', error => {
        output(`\nCLI 프로세스 오류: ${error.message}\n`);
        if (resultMessage === null) resultMessage = { code: 1, cancelled: job.cancelRequested };
      });
      child.on('close', (code, signal) => {
        output(outDecoder.end());
        output(errDecoder.end());
        const result = resultMessage ?? (job.loginExpired && !job.cancelRequested ? {
          code: 1,
          cancelled: false,
          error: '로그인 시간이 초과되었습니다. 다시 로그인해 주세요.',
        } : {
          code: job.cancelRequested ? 130 : Number.isInteger(code) ? code : 1,
          cancelled: job.cancelRequested,
          ...(signal ? { error: `CLI 프로세스가 ${signal} 신호로 종료되었습니다.` } : {}),
        });
        resolveOnce(result);
      });
    });
  }

  function confirm({ challengeId, text } = {}) {
    if (!active || active.kind !== 'run' || !active.confirmation) return false;
    const pending = active.confirmation;
    if (challengeId !== pending.challengeId || typeof text !== 'string') return false;
    if (text !== pending.phrase) {
      send({ type: 'output', text: '확인 문구가 일치하지 않습니다. 표시된 문구를 그대로 입력하세요.\n' });
      return false;
    }
    active.confirmed = true;
    active.confirmation = null;
    try {
      active.child.send({ type: 'confirm', challengeId: pending.workerChallengeId, approved: true, text });
      return true;
    } catch {
      return false;
    }
  }

  function cancel() {
    if (!active) return false;
    if (active.kind === 'login') {
      active.cancelRequested = true;
      stopLogin(active);
      return true;
    }
    active.cancelRequested = true;
    if (active.apply && active.confirmed) {
      active.cancelRequested = false;
      send({ type: 'output', text: '실제 적용이 시작되어 안전하게 끝날 때까지 기다려야 합니다.\n' });
      return false;
    }
    if (active.confirmation) {
      const pending = active.confirmation;
      active.confirmation = null;
      try { active.child.send({ type: 'confirm', challengeId: pending.workerChallengeId, approved: false, text: '' }); } catch {}
      return true;
    }
    if (active.child && !active.apply) {
      try { active.child.send({ type: 'cancel' }); } catch {}
      return true;
    }
    if (active.child && active.apply) {
      // The CLI may already hold its project lock. The worker defers cancellation
      // until the required confirmation, allowing the CLI's finally block to release it.
      try { active.child.send({ type: 'cancel' }); } catch {}
      send({ type: 'output', text: '사전 검사가 끝나면 적용을 취소합니다. 잠금과 발급 기록을 안전하게 정리할 때까지 기다립니다.\n' });
      return true;
    }
    return true;
  }

  async function login({ reauth = false } = {}) {
    if (active) throw new Error('다른 작업이 진행 중입니다.');
    if (typeof reauth !== 'boolean') throw new Error('재인증 선택이 올바르지 않습니다.');
    if (!fs.existsSync(firebasePackage)) throw new Error('Firebase CLI 로그인 도구를 찾을 수 없습니다.');
    const job = { kind: 'login', project: 'ohsung-rental', values: {}, reauth, cancelRequested: false };
    active = job;
    busy(true);
    try {
      const result = await runWorker(job, { type: 'login', cliRoot, reauth });
      const final = safeResult(result, job);
      send({ type: 'result', ...final, command: 'login', apply: false });
      return final;
    } finally {
      finish(job);
    }
  }

  async function chooseFile(field) {
    if (!FILE_FIELDS.has(field)) throw new Error('지원하지 않는 파일 항목입니다.');
    if (typeof selectFile !== 'function') throw new Error('파일 선택 기능을 사용할 수 없습니다.');
    const selected = await selectFile({ field, label: fields[field].label, extensions: ['json'] });
    if (typeof selected === 'string') return selected;
    if (selected?.canceled === true) return null;
    if (typeof selected?.path === 'string') return selected.path;
    return null;
  }

  return {
    run,
    confirm,
    cancel,
    isBusy: () => active !== null,
    isLoginPending: () => active?.kind === 'login',
    login,
    selectFile: chooseFile,
    catalog,
    fields,
  };
}

module.exports = { createCliBridge, outputFilter, sanitizeText, OUTPUT_LIMIT, PREVIEW_TTL_MS };
