/**
 * Ratel desktop: the same local server and interface as `ratel ui`, in a native window.
 *
 * The server runs inside this process on 127.0.0.1 with a random free port; the window only ever
 * shows that origin. Nothing leaves the machine: external links open in the system browser.
 */
import { app, BrowserWindow, dialog, Menu, nativeTheme, screen, shell, type MenuItemConstructorOptions } from 'electron';
import { promises as fs, existsSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startUiServer, type UiServer } from '@ratel-dev/server';
import { stringsFor, type Strings } from './strings.js';

const APP_NAME = 'Ratel';
const configDir = process.env.RATEL_CONFIG_DIR ?? path.join(os.homedir(), '.ratel');
const windowStateFile = path.join(configDir, 'desktop-window.json');

let server: UiServer | undefined;
let win: BrowserWindow | undefined;
let quitting = false;
/** Set once the app is ready: the system language is known only then. */
let S: Strings = stringsFor('en');

app.setName(APP_NAME);

// One window per machine: a second launch focuses the first (and opens the folder it was given).
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_event, argv) => {
    const folder = folderFromArgs(argv.slice(1));
    if (folder) void openProject(folder);
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });
  void app.whenReady().then(start);
}

/** A project folder passed on the command line: `ratel-desktop /path/to/repo` or `npm run desktop -- /path`. */
function folderFromArgs(args: string[]): string | undefined {
  for (const a of args) {
    if (a.startsWith('-') || a === '.' || a.endsWith('.js')) continue;
    const abs = path.resolve(process.env.INIT_CWD ?? process.cwd(), a);
    try {
      if (statSync(abs).isDirectory() && abs !== app.getAppPath()) return abs;
    } catch {
      // not a folder
    }
  }
  return undefined;
}

async function pickFolder(): Promise<string | null> {
  const options = {
    title: S.openProjectTitle,
    message: S.openProjectMessage,
    buttonLabel: 'Open',
    properties: ['openDirectory', 'createDirectory'] as Array<'openDirectory' | 'createDirectory'>,
  };
  const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
  return result.canceled ? null : (result.filePaths[0] ?? null);
}

async function openProject(folder: string): Promise<void> {
  if (!server) return;
  try {
    await server.openProject(folder);
  } catch (e) {
    dialog.showErrorBox(S.openProjectError, e instanceof Error ? e.message : String(e));
  }
}

async function start(): Promise<void> {
  S = stringsFor(app.getPreferredSystemLanguages()[0] ?? app.getLocale());
  // macOS ignores BrowserWindow's icon. A packaged app gets its Dock icon from the bundle,
  // but `npm run desktop` runs inside Electron.app, which would show Electron's own icon.
  const dockIcon = path.join(app.getAppPath(), 'build', 'icon.png');
  if (process.platform === 'darwin' && !app.isPackaged && existsSync(dockIcon)) app.dock?.setIcon(dockIcon);

  const folder = folderFromArgs(process.argv.slice(app.isPackaged ? 1 : 2));
  try {
    server = await startUiServer({ port: 0, pickFolder, ...(folder ? { root: folder } : { restoreLast: true }) });
  } catch (e) {
    // e.g. the folder is not a git repository: start empty and let the interface ask.
    server = await startUiServer({ port: 0, pickFolder });
    if (folder) dialog.showErrorBox(S.openProjectError, e instanceof Error ? e.message : String(e));
  }
  buildMenu();
  await createWindow();
  app.on('activate', () => {
    if (!BrowserWindow.getAllWindows().length) void createWindow();
  });
}

/* ───────── window ───────── */

interface WindowState {
  x?: number;
  y?: number;
  width: number;
  height: number;
  maximized?: boolean;
}

async function readWindowState(): Promise<WindowState> {
  const fallback = { width: 1480, height: 940 };
  try {
    const s = JSON.parse(await fs.readFile(windowStateFile, 'utf8')) as WindowState;
    // Only restore a position that is still on a connected display.
    const visible =
      s.x === undefined ||
      s.y === undefined ||
      screen.getAllDisplays().some(({ workArea: a }) => s.x! >= a.x - 40 && s.y! >= a.y - 40 && s.x! < a.x + a.width - 80 && s.y! < a.y + a.height - 80);
    return visible && s.width > 400 && s.height > 300 ? s : fallback;
  } catch {
    return fallback;
  }
}

async function saveWindowState(w: BrowserWindow): Promise<void> {
  const b = w.getNormalBounds();
  try {
    await fs.mkdir(configDir, { recursive: true });
    await fs.writeFile(windowStateFile, JSON.stringify({ ...b, maximized: w.isMaximized() }));
  } catch {
    // window position is a convenience
  }
}

async function createWindow(): Promise<void> {
  if (!server) return;
  const url = `http://127.0.0.1:${server.port}/`;
  const origin = new URL(url).origin;
  const state = await readWindowState();
  const icon = path.join(app.getAppPath(), 'build', 'icon.png');

  win = new BrowserWindow({
    ...state,
    minWidth: 980,
    minHeight: 640,
    show: false,
    title: APP_NAME,
    // Same graphite as the interface's dark theme, so there is no white flash while it loads.
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#0e0f12' : '#fbfbfc',
    ...(existsSync(icon) ? { icon } : {}),
    webPreferences: {
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      spellcheck: false,
    },
  });
  if (state.maximized) win.maximize();

  // The window only ever shows the local Ratel server. Anything else goes to the system browser.
  const isLocal = (url: string) => {
    try {
      return new URL(url).origin === origin;
    } catch {
      return false;
    }
  };
  const openOutside = (url: string) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url);
  };
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (!isLocal(url)) openOutside(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (isLocal(url)) return;
    event.preventDefault();
    openOutside(url);
  });
  win.webContents.session.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));

  win.once('ready-to-show', () => win?.show());
  win.on('close', () => win && void saveWindowState(win));
  win.on('closed', () => (win = undefined));

  await win.loadURL(url);
}

/* ───────── menu ───────── */

function buildMenu(): void {
  const isMac = process.platform === 'darwin';
  const template: MenuItemConstructorOptions[] = [
    ...(isMac ? [{ role: 'appMenu' as const }] : []),
    {
      label: S.file,
      submenu: [
        {
          label: S.openProject,
          accelerator: 'CmdOrCtrl+O',
          click: async () => {
            const folder = await pickFolder();
            if (folder) await openProject(folder);
          },
        },
        {
          label: S.openInBrowser,
          accelerator: 'CmdOrCtrl+Shift+B',
          click: () => server && void shell.openExternal(server.url),
        },
        { type: 'separator' },
        isMac ? { role: 'close', label: S.closeWindow } : { role: 'quit', label: S.quit },
      ],
    },
    { role: 'editMenu', label: S.edit },
    {
      label: S.view,
      submenu: [
        { role: 'reload', label: S.reload },
        { role: 'forceReload', label: S.forceReload },
        { role: 'toggleDevTools', label: S.devTools },
        { type: 'separator' },
        { role: 'resetZoom', label: S.actualSize },
        { role: 'zoomIn', label: S.zoomIn },
        { role: 'zoomOut', label: S.zoomOut },
        { type: 'separator' },
        { role: 'togglefullscreen', label: S.fullScreen },
      ],
    },
    { role: 'windowMenu', label: S.window },
    {
      role: 'help',
      label: S.help,
      submenu: [
        {
          label: S.serverAddress,
          click: () => server && void dialog.showMessageBox({ message: S.localOnly, detail: S.servedAt.replace('{url}', server.url) }),
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

/* ───────── lifecycle ───────── */

app.on('window-all-closed', () => {
  // macOS keeps the app in the Dock; elsewhere closing the window quits.
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', (event) => {
  if (quitting || !server) return;
  event.preventDefault();
  quitting = true;
  void server.close().finally(() => app.quit());
});
