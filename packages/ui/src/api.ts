import type { KairoAPI, KairoEvent, VersionInfo } from '@kairo/core';

declare global {
  interface Window {
    kairo?: KairoAPI; // set by the Electron preload
  }
}

// Web mode: the session token arrives once in the URL hash, then lives in sessionStorage only.
function webToken() {
  const fromHash = new URLSearchParams(location.hash.slice(1)).get('token');
  if (fromHash) {
    sessionStorage.setItem('kairo-token', fromHash);
    history.replaceState(null, '', location.pathname);
  }
  return sessionStorage.getItem('kairo-token') ?? '';
}

async function call<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method: body ? 'POST' : 'GET',
    headers: { 'content-type': 'application/json', 'x-kairo-token': webToken() },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error ?? 'Something went wrong');
  return data;
}

// Fetched first, so a moved or missing file shows its error instead of replacing the page with JSON.
const download = async (path: string) => {
  const res = await fetch(`/api/file?token=${webToken()}&path=${encodeURIComponent(path)}`);
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? 'Could not get that file.');
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = url;
  a.download = path.split(/[\\/]/).pop() || 'file';
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
};

const httpApi: KairoAPI = {
  platform: 'web',
  listKeys: () => call('/api/keys'),
  getUsage: () => call('/api/usage'),
  prime: (text) => call('/api/prime', { text }),
  checkKeys: () => call('/api/keys/check', {}),
  setKey: (provider, key) => call('/api/keys', { provider, key }),
  listThreads: () => call('/api/threads'),
  getThread: (id) => call(`/api/threads/${encodeURIComponent(id)}`),
  deleteChat: (threadId) => call(`/api/threads/${encodeURIComponent(threadId)}/delete`, {}).then(() => undefined),
  restoreChat: (threadId) => call(`/api/threads/${encodeURIComponent(threadId)}/restore`, {}).then(() => undefined),
  renameChat: (threadId, title) => call(`/api/threads/${encodeURIComponent(threadId)}/rename`, { title }).then(() => undefined),
  setChatPinned: (threadId, pinned) => call(`/api/threads/${encodeURIComponent(threadId)}/pin`, { pinned }).then(() => undefined),
  exportChat: (threadId) => call<{ path: string }>(`/api/threads/${encodeURIComponent(threadId)}/export`, {}).then((r) => r.path),
  regenerate: (threadId) => call(`/api/threads/${encodeURIComponent(threadId)}/regenerate`, {}),
  editLast: (threadId, text) => call(`/api/threads/${encodeURIComponent(threadId)}/edit-last`, { text }),
  setFeedback: (threadId, at, rating, comment) => call(`/api/threads/${encodeURIComponent(threadId)}/feedback`, { at, rating, comment }).then(() => undefined),
  problemReport: () => call<{ text: string }>('/api/report').then((r) => r.text),
  send: (threadId, text, secondOpinion, attachments) => call('/api/send', { threadId, text, secondOpinion, attachments }),
  addAttachment: (name, base64) => call('/api/attach', { name, data: base64 }),
  stop: (runId) => call('/api/stop', { runId }),
  onEvent(listener) {
    // EventSource reconnects by itself if the local server restarts.
    const es = new EventSource(`/api/events?token=${webToken()}`);
    es.onmessage = (m) => listener(JSON.parse(m.data) as KairoEvent);
    return () => es.close();
  },
  openFile: async (path) => download(path),
  exportFile: async (path) => download(path),
  previewUrl: (path) => call<{ url: string }>(`/api/preview?path=${encodeURIComponent(path)}`).then((r) => r.url),
  applyEdit: (id) => call(`/api/edits/${encodeURIComponent(id)}/apply`, {}),
  discardEdit: (id) => call(`/api/edits/${encodeURIComponent(id)}/discard`, {}),
  listVersions: (threadId, path) =>
    call<{ versions: VersionInfo[] }>(
      `/api/versions?threadId=${encodeURIComponent(threadId)}&path=${encodeURIComponent(path)}`,
    ).then((r) => r.versions),
  restoreVersion: (threadId, path, versionId) =>
    call('/api/versions/restore', { threadId, path, versionId }),
  answerWait: (id, answer) => call(`/api/waits/${encodeURIComponent(id)}`, { answer }),
  getLocalModel: () => call('/api/local-model'),
  setLocalModel: (name: string) => call('/api/local-model', { name }),
  getProfile: () => call('/api/profile'),
  setProfile: (profile) => call('/api/profile', profile),
  listApplications: () => call('/api/applications'),
  listRadar: () => call('/api/radar'),
  removeRadar: (id) => call(`/api/radar/${encodeURIComponent(id)}/remove`, {}),
  listSkills: () => call('/api/skills'),
  removeSkill: (id) => call(`/api/skills/${encodeURIComponent(id)}/remove`, {}),
  listMemories: () => call('/api/memory'),
  removeMemory: (id) => call(`/api/memory/${encodeURIComponent(id)}/remove`, {}),
  listRoutines: () => call('/api/routines'),
  setRoutinePaused: (id, paused) => call(`/api/routines/${encodeURIComponent(id)}/${paused ? 'pause' : 'resume'}`, {}),
  integrationStatus: () => call('/api/integrations'),
  googleConnect: (clientId, clientSecret) => call('/api/integrations/google', { clientId, clientSecret }),
  googleDisconnect: () => call('/api/integrations/google/disconnect', {}),
  googleSignIn: () => call('/api/signin/google', {}),
  whatsappStatus: () => call('/api/whatsapp'),
  whatsappInbox: () => call('/api/whatsapp/inbox'),
  deadlines: () => call('/api/deadlines'),
  access: () => call('/api/access'),
  whatsappLink: () => call('/api/whatsapp/link', {}),
  whatsappUnlink: () => call('/api/whatsapp/unlink', {}),
  openrouterSignIn: () => call('/api/signin/openrouter', {}),
  githubConnect: (token) => call<{ login: string }>('/api/integrations/github', { token }).then((r) => r.login),
  githubDeviceStart: () => call('/api/integrations/github/device', {}),
  githubDisconnect: () => call('/api/integrations/github/disconnect', {}),
  listActivity: () => call('/api/activity'),
  stopActivity: (id) => call('/api/activity/stop', { id }).then(() => undefined),
  stopAll: () => call('/api/activity/stop-all', {}).then(() => undefined),
  resumeBackground: () => call('/api/activity/resume', {}).then(() => undefined),
  activityPaused: () => call<{ paused: boolean }>('/api/activity/paused').then((r) => r.paused),
  async transcribe(audio, mime) {
    const res = await fetch('/api/transcribe', { method: 'POST', headers: { 'content-type': mime, 'x-kairo-token': webToken() }, body: audio });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error ?? 'Voice did not work. Try again, or type instead.');
    return data.text;
  },
  dataSummary: () => call('/api/data'),
  exportData: async () => {
    // Header, not ?token=, so the whole-account token stays out of URLs and history.
    const res = await fetch('/api/data/export', { headers: { 'x-kairo-token': webToken() } });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? 'Export did not work. Try again.');
    const url = URL.createObjectURL(await res.blob());
    const a = document.createElement('a');
    a.href = url;
    a.download = 'Kairo export.zip';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return true;
  },
  deleteEverything: (alsoKeys) => call('/api/data/delete', { alsoKeys }),
  showInFolder: async () => {
    throw new Error('Show in folder works in the desktop app. In the browser, use Export.');
  },
};

export const api: KairoAPI = window.kairo ?? httpApi;
webToken();
