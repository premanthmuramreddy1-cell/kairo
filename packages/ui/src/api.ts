import type { KairoAPI } from '@kairo/core';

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

const httpApi: KairoAPI = {
  listKeys: () => call('/api/keys'),
  setKey: (provider, key) => call('/api/keys', { provider, key }),
};

export const api: KairoAPI = window.kairo ?? httpApi;
webToken();
