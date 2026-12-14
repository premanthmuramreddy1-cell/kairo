import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import {
  app,
  BrowserWindow,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  Notification,
  safeStorage,
  shell,
  systemPreferences,
  Tray,
} from 'electron';
import { copyFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { APP_NAME, createKairo, pickDownload } from '@kairo/core';

const here = fileURLToPath(new URL('.', import.meta.url));

// Runs a freshly built page in a hidden, sandboxed window with the network off, presses the start keys and
// returns whatever errors it raised.
async function testPage(indexFile) {
  const win = new BrowserWindow({
    show: false,
    width: 960,
    height: 540,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, partition: 'kairo-test' },
  });
  const errors = [];
  const pause = (ms) => new Promise((r) => setTimeout(r, ms));
  try {
    win.webContents.session.webRequest.onBeforeRequest((d, done) => done({ cancel: /^(https?|wss?):/.test(d.url) }));
    win.webContents.on('console-message', (event, level, message) => {
      const text = String(event.message ?? message);
      // Pictures from the web are blocked here on purpose.
      if ((event.level ?? level) === 'error' || level === 3) if (!/Failed to load resource|ERR_BLOCKED/.test(text)) errors.push(text.slice(0, 300));
    });
    await Promise.race([win.loadFile(indexFile), pause(5000)]);
    await pause(400);
    // A game is played by its engine's own check; any other page has its buttons pressed once.
    const fault = await Promise.race([
      win.webContents.executeJavaScript(
        "window.__kairoTest ? window.__kairoTest() : (document.querySelectorAll('button').forEach((b) => b.click()), '')",
        true,
      ),
      pause(5000).then(() => 'the page froze (an endless loop?)'),
    ]).catch((e) => String(e.message).slice(0, 300));
    await pause(500);
    return [...new Set([...(fault ? [fault] : []), ...errors])];
  } finally {
    win.destroy();
  }
}

// PDFs are laid out as HTML and printed by the app's own engine, in a hidden window that runs no scripts.
async function printPdf(html) {
  const dir = await mkdtemp(join(os.tmpdir(), 'kairo-pdf-'));
  const win = new BrowserWindow({ show: false, webPreferences: { javascript: false, sandbox: true, contextIsolation: true } });
  try {
    const file = join(dir, 'page.html');
    await writeFile(file, html);
    await win.loadFile(file);
    return await win.webContents.printToPDF({
      printBackground: true,
      preferCSSPageSize: true,
      displayHeaderFooter: true,
      headerTemplate: '<span></span>',
      footerTemplate: '<div style="width:100%;text-align:right;font-size:8px;color:#888;padding-right:16mm"><span class="pageNumber"></span> / <span class="totalPages"></span></div>',
    });
  } finally {
    win.destroy();
    await rm(dir, { recursive: true, force: true });
  }
}

// Desktop side of KairoAPI: data encrypted with the OS keychain via safeStorage, calls over IPC.
async function setupKairo(win) {
  if (!(await safeStorage.isAsyncEncryptionAvailable()))
    throw new Error('OS encryption is not available');
  const kairo = createKairo({
    version: app.getVersion(),
    dataDir: app.getPath('userData'),
    outRoot: join(app.getPath('documents'), APP_NAME),
    printPdf,
    testPage,
    systemAccess: true, // open apps, files and links on this Mac or PC when asked
    // The owner's control server (allow, restrict, ban), only when an address is set.
    control: { url: process.env.KAIRO_CONTROL_URL || undefined, name: os.hostname().split('.')[0] },
    cipher: {
      encrypt: (plain) => safeStorage.encryptStringAsync(plain),
      decrypt: async (data) => (await safeStorage.decryptStringAsync(data)).result,
    },
  });
  const handle = (name, fn) => ipcMain.handle(`kairo:${name}`, (_e, ...args) => fn(...args));
  handle('listKeys', () => kairo.listKeys());
  // Updates: the newest release on Kairo's own page. The screen only learns the version; the address
  // opened is the one read here, and only if it is on that page.
  const RELEASES = 'premanthmuramreddy1-cell/kairo';
  let updateUrl = '';
  handle('checkUpdate', async () => {
    try {
      const res = await fetch(`https://api.github.com/repos/${RELEASES}/releases/latest`, {
        headers: { accept: 'application/vnd.github+json', 'user-agent': 'Kairo' },
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) return null;
      const release = await res.json();
      const latest = String(release.tag_name ?? '').replace(/^v/, '');
      const parts = (v) => String(v).split('.').map((n) => Number.parseInt(n, 10) || 0);
      const [a, b] = [parts(latest), parts(app.getVersion())];
      const at = [0, 1, 2].find((i) => (a[i] ?? 0) !== (b[i] ?? 0));
      if (at === undefined || (a[at] ?? 0) < (b[at] ?? 0)) return null;
      const url = pickDownload(release.assets ?? [], process.platform, process.arch)?.browser_download_url ?? release.html_url;
      if (!String(url).startsWith(`https://github.com/${RELEASES}/`)) return null;
      updateUrl = url;
      return { version: latest };
    } catch {
      return null; // offline: ask again later
    }
  });
  handle('openUpdate', () => (updateUrl ? shell.openExternal(updateUrl) : undefined));
  handle('checkKeys', () => kairo.checkKeys());
  handle('getUsage', () => kairo.getUsage());
  handle('prime', (text) => kairo.prime(text));
  handle('setKey', (provider, key) => kairo.setKey(provider, key));
  handle('listThreads', () => kairo.listThreads());
  handle('getThread', (id) => kairo.getThread(id));
  handle('deleteChat', (threadId) => kairo.deleteChat(threadId));
  handle('restoreChat', (threadId) => kairo.restoreChat(threadId));
  handle('renameChat', (threadId, title) => kairo.renameChat(threadId, title));
  handle('setChatPinned', (threadId, pinned) => kairo.setChatPinned(threadId, pinned === true));
  handle('exportChat', (threadId) => kairo.exportChat(threadId));
  handle('regenerate', (threadId) => kairo.regenerate(threadId));
  handle('editLast', (threadId, text) => kairo.editLast(threadId, text));
  handle('setFeedback', (threadId, at, rating, comment) =>
    kairo.setFeedback(threadId, at, rating, comment),
  );
  handle('problemReport', () => kairo.problemReport());
  handle('send', (threadId, text, secondOpinion, attachments) =>
    kairo.send(threadId, text, secondOpinion, attachments),
  );
  handle('addAttachment', (name, base64) => kairo.addAttachment(name, base64));
  handle('stop', (runId) => kairo.stop(runId));
  handle('openFile', async (path) => {
    const error = await shell.openPath(kairo.resolveFile(path));
    if (error) throw new Error(`Could not open the file: ${error}`);
  });
  handle('showInFolder', (path) => shell.showItemInFolder(kairo.resolveFile(path)));
  // The save dialog is the user's approval for copying a file out of Kairo's folder.
  handle('exportFile', async (path) => {
    const from = await kairo.exportPath(path); // project folders arrive as a .zip
    try {
      const { canceled, filePath } = await dialog.showSaveDialog(win, {
        defaultPath: join(app.getPath('downloads'), basename(from)),
      });
      if (!canceled && filePath) copyFileSync(from, filePath);
    } finally {
      await kairo.releaseExport(from); // the temporary zip is not kept
    }
  });
  handle('previewUrl', (path) => kairo.previewUrl(path));
  handle('dataSummary', () => kairo.dataSummary());
  handle('exportData', async () => {
    const bytes = await kairo.exportEverything();
    const { canceled, filePath } = await dialog.showSaveDialog(win, {
      defaultPath: join(
        app.getPath('downloads'),
        `Kairo export ${new Date().toISOString().slice(0, 10)}.zip`,
      ),
    });
    if (canceled || !filePath) return false;
    writeFileSync(filePath, bytes);
    return true;
  });
  handle('deleteEverything', (alsoKeys) => kairo.deleteEverything(alsoKeys === true));
  handle('applyEdit', (id) => kairo.applyEdit(id));
  handle('discardEdit', (id) => kairo.discardEdit(id));
  handle('listVersions', (threadId, path) => kairo.listVersions(threadId, path));
  handle('restoreVersion', (threadId, path, versionId) =>
    kairo.restoreVersion(threadId, path, versionId),
  );
  // A final form submit needs the hold-to-confirm in the UI and then Touch ID where the Mac has it.
  handle('answerWait', async (id, answer) => {
    const kind = kairo.waitKind(id);
    if (
      answer === 'approved' &&
      (kind === 'submit' || kind === 'approve') &&
      process.platform === 'darwin' &&
      systemPreferences.canPromptTouchID()
    ) {
      try {
        await systemPreferences.promptTouchID(
          kind === 'submit' ? 'approve submitting this form' : 'approve this action',
        );
      } catch {
        throw new Error(
          `Touch ID was not confirmed, so nothing was ${kind === 'submit' ? 'submitted' : 'done'}. Hold again to retry.`,
        );
      }
    }
    return kairo.answerWait(id, answer);
  });
  // The privacy lock: Touch ID where the Mac has it. 'unavailable' tells the UI to use hold-to-unlock.
  handle('unlock', async () => {
    if (process.platform !== 'darwin' || !systemPreferences.canPromptTouchID())
      return 'unavailable';
    await systemPreferences.promptTouchID('unlock Kairo'); // throws if not confirmed
    return 'unlocked';
  });
  handle('getProfile', () => kairo.getProfile());
  handle('setProfile', (profile) => kairo.setProfile(profile));
  handle('getLocalModel', () => kairo.getLocalModel());
  handle('setLocalModel', (name) => kairo.setLocalModel(String(name ?? '')));
  handle('listApplications', () => kairo.listApplications());
  handle('snapshot', () => kairo.snapshot());
  handle('listRadar', () => kairo.listRadar());
  handle('removeRadar', (id) => kairo.removeRadar(id));
  handle('listSkills', () => kairo.listSkills());
  handle('removeSkill', (id) => kairo.removeSkill(id));
  handle('listMemories', () => kairo.listMemories());
  handle('removeMemory', (id) => kairo.removeMemory(id));
  handle('listRoutines', () => kairo.listRoutines());
  handle('setRoutinePaused', (id, paused) => kairo.setRoutinePaused(id, paused));
  handle('integrationStatus', () => kairo.integrationStatus());
  handle('googleConnect', (id, secret) => kairo.googleConnect(id, secret));
  handle('googleSignIn', () => kairo.googleSignIn());
  handle('whatsappStatus', () => kairo.whatsappStatus());
  handle('whatsappLink', () => kairo.whatsappLink());
  handle('whatsappUnlink', () => kairo.whatsappUnlink());
  handle('whatsappInbox', () => kairo.whatsappInbox());
  handle('deadlines', () => kairo.deadlines());
  handle('access', () => kairo.access());
  handle('openrouterSignIn', () => kairo.openrouterSignIn());
  handle('googleDisconnect', () => kairo.googleDisconnect());
  handle('githubConnect', (token) => kairo.githubConnect(token));
  handle('githubDeviceStart', () => kairo.githubDeviceStart());
  handle('githubDisconnect', () => kairo.githubDisconnect());
  handle('listActivity', () => kairo.listActivity());
  handle('stopActivity', (id) => kairo.stopActivity(id));
  handle('stopAll', () => kairo.stopAll());
  handle('resumeBackground', () => kairo.resumeBackground());
  handle('activityPaused', () => kairo.activityPaused());
  handle('transcribe', (audio, mime) => kairo.transcribe(new Uint8Array(audio), mime));
  app.on('before-quit', () => void kairo.close());
  // Returns true only after the window took the event, so an alert with no live window stays pending.
  // Reminders and watch alerts that arrive before the page loaded, or while Kairo sits in the tray, become OS notifications.
  let loaded = false;
  win.webContents.on('did-finish-load', () => (loaded = true));
  win.webContents.on('did-start-loading', () => (loaded = false));
  kairo.onEvent((e) => {
    const live =
      !win.isDestroyed() && !win.webContents.isDestroyed() && !win.webContents.isCrashed();
    if (e.type === 'alert' && !(live && loaded && win.isVisible())) {
      if (!Notification.isSupported()) return false;
      new Notification({ title: e.title, body: e.body }).show();
      if (live) win.webContents.send('kairo:event', { ...e, notified: true }); // in-app toast only; the OS one is shown
      return true;
    }
    if (!live) return false;
    win.webContents.send('kairo:event', e);
    return true;
  });
  return kairo;
}

app.setName(APP_NAME);
// One Kairo at a time: a second copy would fight over the same data and the form browser's profile.
if (!app.requestSingleInstanceLock()) {
  console.log('Kairo is already open, so this copy closed. Quit the open Kairo first to start it with new settings.');
  app.exit(0);
}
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
  const kairo = await setupKairo(win);
  win.loadFile(join(here, '../../packages/ui/dist/index.html'));

  // Closing the window keeps Kairo in the tray, so reminders and site watchers keep running.
  let quitting = false;
  app.on('before-quit', () => (quitting = true));
  win.on('close', (e) => {
    if (!quitting) (e.preventDefault(), win.hide());
  });
  const show = () => (win.show(), win.focus());
  app.on('activate', show); // macOS Dock click
  app.on('second-instance', show); // launching Kairo again brings this window forward
  tray = new Tray(join(here, 'trayTemplate.png')); // kept in a module variable so it is not garbage-collected
  tray.setToolTip(APP_NAME);
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: `Open ${APP_NAME}`, click: show },
      { label: 'Stop all Kairo activity', click: () => void kairo.stopAll().catch(() => {}) },
      { type: 'separator' },
      { label: `Quit ${APP_NAME}`, click: () => app.quit() },
    ]),
  );
  tray.on('click', show);
  // Cmd/Ctrl+Shift+Space summons Kairo from anywhere (and hides it again when it is in front).
  if (
    !globalShortcut.register('CommandOrControl+Shift+Space', () =>
      win.isVisible() && win.isFocused() ? win.hide() : show(),
    )
  )
    console.warn(
      '[kairo] Cmd/Ctrl+Shift+Space is taken by another app; the global shortcut is off.',
    );
});
let tray;
app.on('will-quit', () => globalShortcut.unregisterAll());
app.on('window-all-closed', () => app.quit());
// Preview pages may open links: send them to the real browser, never a new Electron window.
app.on('web-contents-created', (_e, contents) =>
  contents.setWindowOpenHandler(
    ({ url }) => (url.startsWith('http') && shell.openExternal(url), { action: 'deny' }),
  ),
);
