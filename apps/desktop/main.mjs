import { app, BrowserWindow, ipcMain, safeStorage } from 'electron';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { APP_NAME, createKeystore } from '@kairo/core';

const here = fileURLToPath(new URL('.', import.meta.url));

// Desktop side of KairoAPI: keys are encrypted with the OS keychain via safeStorage.
async function setupKeystore() {
  if (!(await safeStorage.isAsyncEncryptionAvailable())) throw new Error('OS encryption is not available');
  const keystore = createKeystore(join(app.getPath('userData'), 'keys.enc'), {
    encrypt: (plain) => safeStorage.encryptStringAsync(plain),
    decrypt: async (data) => (await safeStorage.decryptStringAsync(data)).result,
  });
  ipcMain.handle('kairo:listKeys', () => keystore.listKeys());
  ipcMain.handle('kairo:setKey', (_e, provider, key) => keystore.setKey(provider, key));
}

app.setName(APP_NAME);
app.whenReady().then(async () => {
  await setupKeystore();
  const win = new BrowserWindow({
    width: 1100,
    height: 760,
    minWidth: 900,
    title: APP_NAME,
    backgroundColor: '#0B0B10',
    webPreferences: { preload: join(here, 'preload.cjs'), contextIsolation: true, sandbox: true },
  });
  win.loadFile(join(here, '../../packages/ui/dist/index.html'));
});
app.on('window-all-closed', () => app.quit());
