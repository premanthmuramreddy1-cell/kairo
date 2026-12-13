// Exposes the same KairoAPI the web shell serves over HTTP, here over IPC.
const { contextBridge, ipcRenderer } = require('electron');

// Strip Electron's "Error invoking remote method ..." prefix so the UI shows plain messages.
const call = (name, ...args) =>
  ipcRenderer.invoke(`kairo:${name}`, ...args).catch((e) => {
    throw new Error(String(e.message).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
  });

contextBridge.exposeInMainWorld('kairo', {
  platform: 'desktop',
  listKeys: () => call('listKeys'),
  getUsage: () => call('getUsage'),
  prime: (text) => call('prime', text),
  checkKeys: () => call('checkKeys'),
  setKey: (provider, key) => call('setKey', provider, key),
  listThreads: () => call('listThreads'),
  getThread: (id) => call('getThread', id),
  deleteChat: (threadId) => call('deleteChat', threadId),
  restoreChat: (threadId) => call('restoreChat', threadId),
  renameChat: (threadId, title) => call('renameChat', threadId, title),
  setChatPinned: (threadId, pinned) => call('setChatPinned', threadId, pinned),
  exportChat: (threadId) => call('exportChat', threadId),
  regenerate: (threadId) => call('regenerate', threadId),
  editLast: (threadId, text) => call('editLast', threadId, text),
  setFeedback: (threadId, at, rating, comment) => call('setFeedback', threadId, at, rating, comment),
  problemReport: () => call('problemReport'),
  send: (threadId, text, secondOpinion, attachments) => call('send', threadId, text, secondOpinion, attachments),
  addAttachment: (name, base64) => call('addAttachment', name, base64),
  stop: (runId) => call('stop', runId),
  openFile: (path) => call('openFile', path),
  showInFolder: (path) => call('showInFolder', path),
  exportFile: (path) => call('exportFile', path),
  previewUrl: (path) => call('previewUrl', path),
  applyEdit: (id) => call('applyEdit', id),
  discardEdit: (id) => call('discardEdit', id),
  listVersions: (threadId, path) => call('listVersions', threadId, path),
  restoreVersion: (threadId, path, versionId) => call('restoreVersion', threadId, path, versionId),
  answerWait: (id, answer) => call('answerWait', id, answer),
  unlock: () => call('unlock'),
  getLocalModel: () => call('getLocalModel'),
  setLocalModel: (name) => call('setLocalModel', name),
  getProfile: () => call('getProfile'),
  setProfile: (profile) => call('setProfile', profile),
  listApplications: () => call('listApplications'),
  listActivity: () => call('listActivity'),
  stopActivity: (id) => call('stopActivity', id),
  stopAll: () => call('stopAll'),
  resumeBackground: () => call('resumeBackground'),
  activityPaused: () => call('activityPaused'),
  transcribe: (audio, mime) => call('transcribe', audio, mime),
  listRadar: () => call('listRadar'),
  removeRadar: (id) => call('removeRadar', id),
  listSkills: () => call('listSkills'),
  removeSkill: (id) => call('removeSkill', id),
  listMemories: () => call('listMemories'),
  removeMemory: (id) => call('removeMemory', id),
  listRoutines: () => call('listRoutines'),
  setRoutinePaused: (id, paused) => call('setRoutinePaused', id, paused),
  integrationStatus: () => call('integrationStatus'),
  googleConnect: (id, secret) => call('googleConnect', id, secret),
  googleSignIn: () => call('googleSignIn'),
  whatsappStatus: () => call('whatsappStatus'),
  whatsappLink: () => call('whatsappLink'),
  whatsappUnlink: () => call('whatsappUnlink'),
  whatsappInbox: () => call('whatsappInbox'),
  deadlines: () => call('deadlines'),
  access: () => call('access'),
  openrouterSignIn: () => call('openrouterSignIn'),
  googleDisconnect: () => call('googleDisconnect'),
  githubConnect: (token) => call('githubConnect', token),
  githubDeviceStart: () => call('githubDeviceStart'),
  githubDisconnect: () => call('githubDisconnect'),
  dataSummary: () => call('dataSummary'),
  exportData: () => call('exportData'),
  deleteEverything: (alsoKeys) => call('deleteEverything', alsoKeys),
  onEvent: (listener) => {
    const wrapped = (_e, event) => listener(event);
    ipcRenderer.on('kairo:event', wrapped);
    call('snapshot').then(listener, () => {}); // after subscribing, so nothing falls between
    return () => ipcRenderer.removeListener('kairo:event', wrapped);
  },
});
