const { app, BrowserWindow, Tray, Menu, ipcMain, nativeImage, Notification, screen, dialog, shell } = require('electron');
const path = require('path');
const { decideExternalNavigation } = require('./navigation');

const isDev = !app.isPackaged;

// Module-scope refs declared once. Without this, any path that skips
// assignment (e.g. remote-server mode never spawns) leaves the identifier
// undeclared and readers like stopServer() throw ReferenceError on quit.
let mainWindow = null;
let splashWindow = null;
let bellWindow = null;
let tray = null;
let serverProcess = null;

if (isDev) {
  // BUG-063: GPU-off flags are a dev-machine workaround (restricted /
  // virtualized environments crash on GPU). Production must ship with
  // hardware acceleration enabled for POS smoothness.
  app.disableHardwareAcceleration();
  app.commandLine.appendSwitch('disable-gpu');
  app.commandLine.appendSwitch('disable-software-rasterizer');
  app.commandLine.appendSwitch('no-sandbox');
  app.commandLine.appendSwitch('disable-gpu-sandbox');
} else if (process.platform === 'win32') {
  // Windows 11 26xxx + Electron 42: the sandboxed GPU process CHECK-fails
  // (exit 0x80000003) six times, then Chromium aborts with
  // "FATAL: GPU process isn't usable" — the dashboard flashes a blank
  // splash and exits. With only the GPU sandbox disabled the renderers
  // still never paint. Renderer sandbox off is the only working mode;
  // hardware acceleration stays on (BUG-063).
  app.commandLine.appendSwitch('no-sandbox');
}

// Disable autoplay policy globally in Chromium to allow audio without user interaction
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
const { spawn } = require('child_process');
const http = require('http');
const https = require('https');
const fs = require('fs');
const dotenv = require('dotenv');
const { getValidatedServerUrl, isServerReadyStatusCode } = require('./config');

// SEC-7/C1: never ship .env in the installer. Dev reads the project .env;
// packaged builds read an owner-supplied env.json from the per-user data dir
// (written post-install, same pattern as print-config.json).
function loadEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return {};
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    console.error(`[env] ignoring malformed ${filePath}`);
    return {};
  }
}

if (isDev) {
  const devEnv = path.join(__dirname, '..', '.env');
  if (fs.existsSync(devEnv)) {
    dotenv.config({ path: devEnv });
  }
} else {
  const userEnvPath = path.join(app.getPath('userData'), 'env.json');
  Object.assign(process.env, loadEnvFile(userEnvPath));
}

function createSplashWindow() {
  splashWindow = new BrowserWindow({
    width: 360,
    height: 280,
    frame: false,
    resizable: false,
    center: true,
    alwaysOnTop: true,
    show: true,
    backgroundColor: '#1C1C1C',
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
  });

  splashWindow.loadFile(path.join(__dirname, 'splash.html'));
}

function createMainWindow() {
  const serverUrl = getValidatedServerUrl(process.env.ELECTRON_SERVER_URL, isDev);

  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 1024,
    minHeight: 700,
    show: false,
    backgroundColor: '#F8F9FA',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      autoplayPolicy: 'no-user-gesture-required',
      backgroundThrottling: false,
    },
    title: `${process.env.NEXT_PUBLIC_RESTO_NAME || 'Restaurant'} — Owner Dashboard`,
    icon: path.join(__dirname, 'assets', 'icon.png'),
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    const decision = decideExternalNavigation(url, serverUrl);
    if (decision === 'external') {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  mainWindow.once('ready-to-show', () => {
    if (splashWindow && !splashWindow.isDestroyed()) {
      splashWindow.destroy();
      splashWindow = null;
    }
    mainWindow.show();
  });

  mainWindow.loadURL(`${serverUrl}/admin/orders`);

  if (isDev) {
    mainWindow.webContents.openDevTools({ mode: 'detach' });
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
    app.quit();
  });
}

function createBellWindow() {
  bellWindow = new BrowserWindow({
    width: 400,
    height: 300,
    alwaysOnTop: true,
    frame: false,
    resizable: false,
    skipTaskbar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      autoplayPolicy: 'no-user-gesture-required',
    },
  });

  bellWindow.loadFile(path.join(__dirname, 'bell.html'));

  if (isDev) {
    bellWindow.webContents.openDevTools({ mode: 'detach' });
  }

  // Prevent null reference — just hide instead of destroying
  bellWindow.on('close', (e) => {
    e.preventDefault();
    bellWindow.hide();
  });
}

function createTray() {
  const icon = nativeImage.createFromPath(path.join(__dirname, 'assets', 'tray-icon.png'));
  tray = new Tray(icon.resize({ width: 16, height: 16 }));

  const contextMenu = Menu.buildFromTemplate([
    { label: 'Show Dashboard', click: () => mainWindow?.show() },
    { label: 'Quit', click: () => app.quit() },
  ]);

  tray.setToolTip(`${process.env.NEXT_PUBLIC_RESTO_NAME || 'Restaurant'} Owner Dashboard`);
  tray.setContextMenu(contextMenu);

  tray.on('click', () => {
    mainWindow?.show();
  });
}

function startServer() {
  return new Promise((resolve, reject) => {
    const serverUrl = getValidatedServerUrl(process.env.ELECTRON_SERVER_URL, isDev);

    // When using a remote server (Vercel), skip spawning a local server
    if (serverUrl.startsWith('http://') || serverUrl.startsWith('https://')) {
      const isRemote = !serverUrl.includes('localhost') && !serverUrl.includes('127.0.0.1');

      if (isRemote) {
        console.log(`Server URL set to ${serverUrl} — skipping local server start`);
        waitForReady(serverUrl).then(resolve).catch(reject);
        return;
      }
    }

    if (isDev) {
      waitForReady("http://localhost:3000").then(resolve).catch(reject);
      return;
    }

    // Prod with local server: resolve paths based on packaged mode
    const basePath = path.join(path.dirname(app.getAppPath()), 'app.asar.unpacked', 'electron');
    const standaloneDir = path.join(basePath, '.next', 'standalone');
    const serverScript = path.join(standaloneDir, 'server.js');

    // SEC-7/C1: secrets come from the owner-supplied env.json, never a
    // bundled .env.
    const envVars = loadEnvFile(path.join(app.getPath('userData'), 'env.json'));

    serverProcess = spawn(process.execPath, [serverScript], {
      cwd: standaloneDir,
      env: {
        ...process.env,
        ...envVars,
        ELECTRON_RUN_AS_NODE: '1',
        PORT: '3000',
        HOSTNAME: '127.0.0.1',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    serverProcess.stdout.on('data', (d) => console.log(`[next] ${d.toString().trim()}`));
    serverProcess.stderr.on('data', (d) => console.error(`[next] ${d.toString().trim()}`));
    serverProcess.on('error', (err) => reject(new Error(`Server start failed: ${err.message}`)));
    serverProcess.on('exit', (code) => {
      if (code !== 0 && code !== null) {
        reject(new Error(`Server exited with code ${code}`));
      }
    });

    waitForReady("http://127.0.0.1:3000").then(resolve).catch(reject);
  });
}

function waitForReady(targetUrl, timeout) {
  const isLocal = targetUrl.includes('127.0.0.1') || targetUrl.includes('localhost');
  const effectiveTimeout = timeout || (isLocal ? 15000 : 30000);
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const client = targetUrl.startsWith('https') ? https : http;
    const check = () => {
      const req = client.get(targetUrl, (res) => {
        res.resume();
        if (isServerReadyStatusCode(res.statusCode)) resolve();
        else retry();
      });

      req.on('error', retry);
      req.setTimeout(1000, () => { req.destroy(); retry(); });
    };
    const retry = () => {
      if (Date.now() - start > effectiveTimeout) {
        reject(new Error(`Server at ${targetUrl} did not start within ${effectiveTimeout / 1000}s`));
      } else {
        setTimeout(check, 200);
      }
    };
    check();
  });
}

function stopServer() {
  if (serverProcess) {
    serverProcess.removeAllListeners('exit');
    serverProcess.kill();
    serverProcess = null;
  }
}

// IPC handlers
ipcMain.handle('get-app-version', () => app.getVersion());

ipcMain.on('show-bell-window', (event, orderData) => {
  if (!bellWindow) createBellWindow();

  const primaryDisplay = screen.getPrimaryDisplay();
  const { width, height } = primaryDisplay.workAreaSize;
  bellWindow.setPosition(width - 420, height - 320);
  bellWindow.show();
  bellWindow.focus();

  if (bellWindow.webContents.isLoading()) {
    bellWindow.webContents.once('did-finish-load', () => {
      bellWindow.webContents.send('new-order', orderData);
    });
  } else {
    bellWindow.webContents.send('new-order', orderData);
  }
});

ipcMain.on('hide-bell-window', () => {
  if (bellWindow) {
    bellWindow.webContents.send('stop-ringing-bell');
    bellWindow.hide();
  }
});

ipcMain.on('dismiss-order', (event, orderData) => {
  mainWindow?.webContents.send('dismiss-order-from-bell', orderData);
});

ipcMain.on('update-tray-badge', (event, count) => {
  const restoName = process.env.NEXT_PUBLIC_RESTO_NAME || 'Restaurant';
  if (tray) {
    tray.setToolTip(count > 0 ? `${restoName} — ${count} pending orders` : `${restoName} Owner Dashboard`);
  }
});

ipcMain.on('play-notification-sound', () => {
  if (Notification.isSupported()) {
    new Notification({
      title: 'New Order!',
      body: 'A new order has arrived. Accept within 5 minutes.',
      urgency: 'critical',
    }).show();
  }
});

ipcMain.on('accept-order', (event, orderData) => {
  // Forward accept to main window's web content
  mainWindow?.webContents.send('accept-order-from-bell', orderData);
});

// Round-trip: the main window reports back whether acceptOrder actually
// succeeded server-side, so the bell popup can show real state instead of
// a fixed-timer "Accepted!" regardless of outcome.
ipcMain.on('accept-order-result', (event, result) => {
  bellWindow?.webContents.send('accept-order-result-from-main', result);
});

// S1-04: Reject is a bell action. Forward it (with its reason) to the dashboard,
// which calls ownerRejectOrder, and round-trip the real result back.
ipcMain.on('reject-order', (event, orderData) => {
  mainWindow?.webContents.send('reject-order-from-bell', orderData);
});

ipcMain.on('reject-order-result', (event, result) => {
  bellWindow?.webContents.send('reject-order-result-from-main', result);
});

const printerService = require('./printer/printReceipt');

ipcMain.handle('print-receipt', async (_event, kind, dto) => {
  if (kind !== 'kot' && kind !== 'bill') return { ok: false, error: 'Unknown print kind' };
  return printerService.printReceipt(kind, dto);
});

ipcMain.handle('test-print', (_event, config) => printerService.testPrint(config));

ipcMain.handle('get-print-config', () => printerService.loadPrintConfig());

ipcMain.handle('set-print-config', (_event, config) => {
  try {
    return { success: true, data: printerService.savePrintConfig(config) };
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : String(err) };
  }
});

// App lifecycle
app.whenReady().then(async () => {
  createSplashWindow();
  try {
    await startServer();
  } catch (err) {
    if (splashWindow && !splashWindow.isDestroyed()) {
      splashWindow.destroy();
      splashWindow = null;
    }
    console.error('Failed to start server:', err);
    dialog.showErrorBox('Startup Error', `Failed to start backend server:\n${err.message}`);
    app.quit();
    return;
  }

  createMainWindow();
  createBellWindow();
  createTray();

  // Opt-in audio/UI check only. This fabricates a fake order with no id (so
  // nothing can dismiss it) and rings the bell for a full 5 minutes. When it
  // ran unconditionally in dev, owners saw the bell "randomly" ringing with no
  // real order ~5s after launch. Set ELECTRON_BELL_TEST=1 to enable.
  if (isDev && process.env.ELECTRON_BELL_TEST === '1') {
    setTimeout(() => {
      console.log('Dev Trigger: Simulating incoming order for audio/UI test...');
      const testOrder = {
        customer_name: 'Direct Audio Test',
        items_summary: '2x Double Cheese Margherita, 1x Stuffed Garlic Bread, 1x Choco Lava Cake',
        total_amount: 580
      };
      
      const primaryDisplay = screen.getPrimaryDisplay();
      const { width, height } = primaryDisplay.workAreaSize;
      bellWindow.setPosition(width - 420, height - 320);
      bellWindow.show();
      bellWindow.focus();

      if (bellWindow.webContents.isLoading()) {
        bellWindow.webContents.once('did-finish-load', () => {
          bellWindow.webContents.send('new-order', testOrder);
        });
      } else {
        bellWindow.webContents.send('new-order', testOrder);
      }
    }, 5000);
  }


  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
  });
});

app.on('window-all-closed', () => {
  stopServer();
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  stopServer();
});
