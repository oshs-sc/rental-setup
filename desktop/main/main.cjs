'use strict';

const { app, BrowserWindow, dialog, ipcMain, Menu, net, protocol, shell } = require('electron');
const { join, resolve } = require('node:path');
const { pathToFileURL } = require('node:url');
const { createCliBridge } = require('./cli-bridge.cjs');
const { catalog, fields } = require('./commands.cjs');
const { createUpdateController, readTrust } = require('./updater.cjs');

const appUrl = 'rental-app://desktop/';
const rendererRoot = join(__dirname, '..', 'dist', 'renderer');
const defaultProject = 'ohsung-rental';
const windowIcon = app.isPackaged ? join(process.resourcesPath, 'icon.png') : join(__dirname, '..', 'build', 'icon.png');
const smokeTest = process.argv.includes('--desktop-smoke-test');
const fileKinds = new Set(['roster', 'journal', 'file']);
const official = Object.freeze({
  site: 'https://sc.oshs.kr/rental/',
  admin: 'https://sc.oshs.kr/rental/#/admin',
  firebase: 'https://console.firebase.google.com/',
  pages: 'https://github.com/oshs-sc/rental/actions/workflows/pages.yml',
  manual: 'https://app.notion.com/p/42f287a0a5ef8072a68ce727987cf939',
  releases: 'https://github.com/oshs-sc/rental-setup/releases',
  developer: 'https://github.com/oshs-sc/rental-setup/blob/main/docs/commands.md#firebase-설정-동기화',
});

protocol.registerSchemesAsPrivileged([
  { scheme: 'rental-app', privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

const selectedFiles = new Map();
let window;
let loginWindow;
let bridge;
let updates;
let operationReserved = false;

function notify(event) {
  if (event.type === 'login-waiting') {
    try {
      showLoginWindow();
    } catch {
      bridge.cancel();
    }
    return;
  }
  if (window && !window.isDestroyed()) window.webContents.send('rental:event', event);
}

function showLoginWindow() {
  if (!window || window.isDestroyed() || loginWindow) return;
  const sessionWindow = new BrowserWindow({
    parent: window,
    width: 365,
    height: 125,
    title: 'Google 로그인',
    icon: windowIcon,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    autoHideMenuBar: true,
    show: false,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false },
  });
  loginWindow = sessionWindow;
  sessionWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  sessionWindow.webContents.on('will-navigate', event => event.preventDefault());
  sessionWindow.once('ready-to-show', () => {
    if (!sessionWindow.isDestroyed()) sessionWindow.showInactive();
  });
  sessionWindow.once('closed', () => {
    if (loginWindow !== sessionWindow) return;
    loginWindow = undefined;
    bridge.cancel();
  });
  const page = `<!doctype html><html lang="ko"><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
    <style>body{margin:24px;font:14px system-ui;color:#23364c;background:#fff}</style>
    <p>브라우저에서 Google 로그인을 완료하세요.</p></html>`;
  sessionWindow.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(page)).catch(() => {
    if (!sessionWindow.isDestroyed()) sessionWindow.close();
  });
}

function closeLoginWindow() {
  const sessionWindow = loginWindow;
  loginWindow = undefined;
  if (sessionWindow && !sessionWindow.isDestroyed()) sessionWindow.destroy();
}

function isBusy() {
  return operationReserved || bridge?.isBusy() === true;
}

async function exclusiveOperation(callback) {
  if (updates.isInstalling()) throw new Error('업데이트 설치 중에는 작업을 시작할 수 없습니다.');
  if (isBusy()) throw new Error('다른 작업이 진행 중입니다.');
  operationReserved = true;
  try {
    return await callback();
  } finally {
    operationReserved = false;
  }
}

function registerHandler(channel, callback) {
  ipcMain.handle('rental:' + channel, (event, input) => {
    const frame = event.senderFrame;
    if (!window || event.sender !== window.webContents || !frame ||
        frame !== window.webContents.mainFrame || frame.url !== appUrl) {
      throw new Error('허용되지 않은 요청입니다.');
    }
    return callback(input);
  });
}

function registerIpc() {
  registerHandler('info', () => ({
    version: app.getVersion(),
    platform: process.platform,
    project: defaultProject,
    catalog: { fields, commands: catalog },
    updater: updates.getState(),
    busy: isBusy(),
  }));
  registerHandler('run', request => exclusiveOperation(() => {
    if (!request || typeof request !== 'object' || !request.values || typeof request.values !== 'object') {
      throw new Error('명령 정보가 올바르지 않습니다.');
    }
    for (const key of fileKinds) {
      const file = request.values[key];
      if (file !== undefined && file !== '' && (typeof file !== 'string' || selectedFiles.get(key) !== file)) {
        throw new Error('파일 선택 버튼으로 입력 파일을 선택하세요.');
      }
    }
    return bridge.run(request);
  }));
  registerHandler('confirm', input => bridge.confirm(input));
  registerHandler('cancel', () => bridge.cancel());
  registerHandler('login', input => exclusiveOperation(async () => {
    try {
      return await bridge.login(input);
    } finally {
      closeLoginWindow();
    }
  }));
  registerHandler('choose-file', async kind => {
    if (!fileKinds.has(kind)) throw new Error('지원하는 파일 형식이 아닙니다.');
    if (isBusy() || updates.isInstalling()) throw new Error('진행 중인 작업을 먼저 마쳐 주세요.');
    const selection = await dialog.showOpenDialog(window, {
      title: 'JSON 파일 선택',
      properties: ['openFile'],
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    const filename = selection.filePaths[0];
    if (selection.canceled || !filename) return null;
    selectedFiles.set(kind, filename);
    return filename;
  });
  registerHandler('open-official', key => {
    if (typeof key !== 'string' || !Object.hasOwn(official, key)) throw new Error('허용되지 않은 링크입니다.');
    return shell.openExternal(official[key]);
  });
  registerHandler('check-update', () => updates.check());
  registerHandler('install-update', () => updates.install());
}

function registerProtocol() {
  const policy = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
  protocol.handle('rental-app', async request => {
    const url = new URL(request.url);
    const entry = url.pathname === '/' || url.pathname === '/index.html';
    const asset = /^\/assets\/[a-zA-Z0-9._-]+$/.test(url.pathname);
    if (url.host !== 'desktop' || request.method !== 'GET' || (!entry && !asset)) {
      return new Response(null, { status: 404 });
    }
    try {
      const file = join(rendererRoot, entry ? 'index.html' : url.pathname.slice(1));
      const response = await net.fetch(pathToFileURL(file).href);
      const headers = new Headers(response.headers);
      headers.set('Content-Security-Policy', policy);
      headers.set('X-Content-Type-Options', 'nosniff');
      return new Response(response.body, { status: response.status, headers });
    } catch {
      return new Response(null, { status: 404 });
    }
  });
}

function createWindow() {
  window = new BrowserWindow({
    width: 1200,
    height: 820,
    minWidth: 720,
    minHeight: 620,
    title: '빌리러 오성 관리자',
    icon: windowIcon,
    backgroundColor: '#f5f6f7',
    show: !smokeTest,
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webviewTag: false,
      webSecurity: true,
      devTools: !app.isPackaged,
    },
  });
  const contents = window.webContents;
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-attach-webview', event => event.preventDefault());
  contents.on('will-frame-navigate', event => event.preventDefault());
  contents.session.setPermissionRequestHandler((sender, permission, respond, details) => {
    respond(sender === contents && details.isMainFrame && permission === 'clipboard-sanitized-write');
  });
  contents.session.setPermissionCheckHandler((sender, permission, origin) =>
    sender === contents && origin === 'rental-app://desktop' && permission === 'clipboard-sanitized-write',
  );
  contents.session.on('will-download', event => event.preventDefault());
  window.on('close', event => {
    if (bridge?.isLoginPending()) {
      bridge.cancel();
      closeLoginWindow();
    } else if (isBusy()) {
      event.preventDefault();
      notify({ type: 'output', text: '진행 중인 작업을 마치거나 취소한 뒤 앱을 닫아 주세요.\n' });
    }
  });
  window.on('closed', () => { window = undefined; });
  return window.loadURL(appUrl);
}

function cliPaths() {
  if (app.isPackaged) {
    const resources = process.resourcesPath;
    return {
      cliRoot: join(resources, 'rental-cli'),
      nodePath: join(resources, 'node', process.platform === 'win32' ? 'node.exe' : 'node'),
      workerPath: join(resources, 'app.asar.unpacked', 'main', 'cli-worker.cjs'),
    };
  }
  return {
    cliRoot: resolve(__dirname, '..', '..'),
    nodePath: process.env.RENTAL_DESKTOP_NODE || process.env.npm_node_execpath,
    workerPath: join(__dirname, 'cli-worker.cjs'),
  };
}

async function verifyApplication() {
  const contents = window.webContents;
  const rendered = await contents.executeJavaScript(`new Promise(resolve => {
    let checks = 0;
    const check = () => {
      if (window.rental && document.getElementById('root')?.childElementCount) resolve(true);
      else if (checks++ > 80) resolve(false);
      else setTimeout(check, 50);
    };
    check();
  })`);
  if (!rendered) throw new Error('관리자 화면을 렌더링하지 못했습니다.');
  const result = await bridge.run({ project: 'test-rental-desktop', command: 'help', values: {} });
  if (result.code !== 0) throw new Error('동봉한 CLI의 도움말을 실행하지 못했습니다.');
  console.log('Desktop renderer and bundled CLI help passed.');
  app.exit(0);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!window) return;
    if (window.isMinimized()) window.restore();
    window.focus();
  });
  app.on('before-quit', event => {
    if (bridge?.isLoginPending()) {
      bridge.cancel();
      closeLoginWindow();
    } else if (isBusy()) event.preventDefault();
  });
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
  app.on('activate', () => {
    if (!window && updates && !updates.isInstalling()) createWindow().catch(() => app.exit(1));
  });
  app.whenReady().then(async () => {
    if (process.platform === 'win32') app.setAppUserModelId('kr.oshs.rental.admin');
    bridge = createCliBridge({ ...cliPaths(), emit: notify });
    const trust = app.isPackaged && readTrust(process.resourcesPath, process.platform);
    let updater = null;
    if (!smokeTest && trust) {
      updater = trust.publicGitHubRelease
        ? require('./github-updater.cjs').createGitHubUpdater({
          app, platform: process.platform, executable: process.execPath, resources: process.resourcesPath,
        })
        : require('electron-updater').autoUpdater;
    }
    updates = createUpdateController({
      updater,
      trust,
      isPackaged: app.isPackaged,
      platform: process.platform,
      arch: process.arch,
      isBusy,
      notify,
    });
    registerProtocol();
    registerIpc();
    const menu = [{ label: '편집', submenu: [{ role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] }];
    if (process.platform === 'darwin') menu.unshift({ role: 'appMenu' });
    Menu.setApplicationMenu(Menu.buildFromTemplate(menu));
    await createWindow();
    if (smokeTest) await verifyApplication();
    else updates.start();
  }).catch(error => {
    if (smokeTest) console.error(error.message);
    else dialog.showErrorBox('빌리러 오성 관리자', '앱을 시작하지 못했습니다. 설치본과 실행 환경을 확인해 주세요.');
    app.exit(1);
  });
}
