import { app, BrowserWindow, dialog, ipcMain, safeStorage, shell } from 'electron';
import { copyFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { APP_NAME, createKairo } from '@kairo/core';

const here = fileURLToPath(new URL('.', import.meta.url));

// Desktop side of KairoAPI: data encrypted with the OS keychain via safeStorage, calls over IPC.
async function setupKairo(win) {
  if (!(await safeStorage.isAsyncEncryptionAvailable()))
    throw new Error('OS encryption is not available');
  const kairo = createKairo({
    dataDir: app.getPath('userData'),
    outRoot: join(app.getPath('documents'), APP_NAME),
    cipher: {
      encrypt: (plain) => safeStorage.encryptStringAsync(plain),
      decrypt: async (data) => (await safeStorage.decryptStringAsync(data)).result,
    },
  });
  const handle = (name, fn) => ipcMain.handle(`kairo:${name}`, (_e, ...args) => fn(...args));
  handle('listKeys', () => kairo.listKeys());
  handle('setKey', (provider, key) => kairo.setKey(provider, key));
  handle('listThreads', () => kairo.listThreads());
  handle('getThread', (id) => kairo.getThread(id));
  handle('send', (threadId, text) => kairo.send(threadId, text));
  handle('stop', (runId) => kairo.stop(runId));
  handle('openFile', async (path) => {
    const error = await shell.openPath(kairo.resolveFile(path));
    if (error) throw new Error(`Could not open the file: ${error}`);
  });
  handle('showInFolder', (path) => shell.showItemInFolder(kairo.resolveFile(path)));
  // The save dialog is the user's approval for copying a file out of Kairo's folder.
  handle('exportFile', async (path) => {
    const from = await kairo.exportPath(path); // project folders arrive as a .zip
    const { canceled, filePath } = await dialog.showSaveDialog(win, { defaultPath: join(app.getPath('downloads'), basename(from)) });
    if (!canceled && filePath) copyFileSync(from, filePath);
  });
  handle('previewUrl', (path) => kairo.previewUrl(path));
  handle('applyEdit', (id) => kairo.applyEdit(id));
  handle('discardEdit', (id) => kairo.discardEdit(id));
  kairo.onEvent((e) => !win.isDestroyed() && win.webContents.send('kairo:event', e));
}

app.setName(APP_NAME);
app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 900,
    minHeight: 600,
    title: APP_NAME,
    backgroundColor: '#0B0B10',
    webPreferences: { preload: join(here, 'preload.cjs'), contextIsolation: true, sandbox: true },
  });
  await setupKairo(win);
  win.loadFile(join(here, '../../packages/ui/dist/index.html'));
});
app.on('window-all-closed', () => app.quit());
// Preview pages may open links: send them to the real browser, never a new Electron window.
app.on('web-contents-created', (_e, contents) => contents.setWindowOpenHandler(({ url }) => (url.startsWith('http') && shell.openExternal(url), { action: 'deny' })));
