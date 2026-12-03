import type { Provider } from './config.js';

export interface KeyStatus {
  provider: Provider;
  set: boolean;
}

// The one interface the UI talks to. Electron implements it over IPC, the web shell over HTTP.
export interface KairoAPI {
  listKeys(): Promise<KeyStatus[]>;
  setKey(provider: Provider, key: string): Promise<KeyStatus[]>;
}
