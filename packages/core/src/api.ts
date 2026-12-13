import type { Provider } from './config.js';
import type { KairoEvent } from './events.js';
import type { Profile } from './forms/profile.js';
import type { Application } from './service.js';
import type { Reminder, Watch } from './radar.js';
import type { Skill } from './skills.js';
import type { MemoryNote } from './memory.js';
import type { Routine } from './routines.js';
import type { IntegrationStatus } from './integrations.js';
import type { WaItem, WhatsAppStatus } from './whatsapp.js';
import type { Deadline } from './deadlines.js';
import type { AccessInfo } from './control.js';
export interface DeadlineList {
  items: Deadline[]; // the soonest DEADLINE_SHOWN
  more: number; // how many more fall in the window
  calendar: 'connected' | 'off' | 'failed'; // off: Google is not connected
  whatsapp: boolean; // linked
}
import type { Thread, ThreadSummary } from './store.js';
import type { ProviderUsage } from './router.js';
import type { VersionInfo } from './versions.js';
import type { Attachment } from './attachments.js';

export interface KeyStatus {
  provider: Provider;
  set: boolean;
}

export interface DataSummary {
  chats: number;
  chatsUnreadable: number;
  files: number;
  fileBytes: number;
  profileFields: number;
  skills: number;
  applications: number;
  reminders: number;
  watches: number;
}

export interface Activity {
  id: string; // pass to stopActivity
  kind: 'run' | 'process' | 'browser' | 'preview' | 'radar' | 'routine' | 'whatsapp';
  label: string;
  since: number; // ms
  stoppable: boolean;
}

// The one interface the UI talks to. Electron implements it over IPC, the web shell over HTTP + SSE.
export interface KairoAPI {
  checkKeys(): Promise<import('./keycheck.js').KeyCheck[]>;
  // Called while the user types: gets the connections ready and says what the request looks like.
  prime(text: string): Promise<string | null>;
  platform: 'desktop' | 'web';
  listKeys(): Promise<KeyStatus[]>;
  setKey(provider: Provider, key: string): Promise<KeyStatus[]>;
  getUsage(): Promise<ProviderUsage[]>; // Limits Meter: today's use per provider, for Settings
  listThreads(): Promise<ThreadSummary[]>;
  getThread(id: string): Promise<Thread | null>;
  deleteChat(threadId: string): Promise<void>; // to trash; Undo for 30 days
  restoreChat(threadId: string): Promise<void>; // Undo a delete
  renameChat(threadId: string, title: string): Promise<void>; // title only; the output folder stays put
  setChatPinned(threadId: string, pinned: boolean): Promise<void>;
  exportChat(threadId: string): Promise<string>; // Markdown file path; hand it to exportFile
  regenerate(threadId: string): Promise<{ threadId: string; runId: string }>; // re-runs the last question
  editLast(threadId: string, text: string): Promise<{ threadId: string; runId: string }>; // edits the last question and re-runs it
  setFeedback(threadId: string, at: number, rating: 'up' | 'down', comment?: string): Promise<void>; // thumbs on a reply
  problemReport(): Promise<string>; // redacted text the user previews and copies
  send(
    threadId: string | null,
    text: string,
    secondOpinion?: boolean,
    attachments?: string[],
  ): Promise<{ threadId: string; runId: string }>;
  addAttachment(name: string, base64: string): Promise<Attachment & { id: string }>; // held until send; ids go to send
  stop(runId: string): Promise<void>;
  listActivity(): Promise<Activity[]>; // everything running in the background, for the Activity panel
  stopActivity(id: string): Promise<void>;
  stopAll(): Promise<void>; // stops all of it and pauses reminders, watches and routines until resumeBackground
  resumeBackground(): Promise<void>;
  activityPaused(): Promise<boolean>; // true while reminders, watches or routines are paused
  onEvent(listener: (e: KairoEvent) => void): () => void;
  openFile(path: string): Promise<void>; // web: downloads it
  showInFolder(path: string): Promise<void>; // desktop only
  exportFile(path: string): Promise<void>; // desktop: save dialog; web: download (projects as .zip)
  previewUrl(path: string): Promise<string>; // live preview of a web project page
  applyEdit(editId: string): Promise<void>; // the user approved a diff to their own file
  discardEdit(editId: string): Promise<void>;
  listVersions(threadId: string, path: string): Promise<VersionInfo[]>; // Undo: earlier versions of a chat file, newest first
  restoreVersion(threadId: string, path: string, versionId: string): Promise<void>;
  answerWait(id: string, answer: 'approved' | 'declined'): Promise<void>; // submit (after hold + biometric), hand-off Done, risky site
  getLocalModel(): Promise<string>; // Ollama model picked in Settings; '' = first chat model installed
  setLocalModel(name: string): Promise<string>;
  getProfile(): Promise<Profile>;
  setProfile(profile: Profile): Promise<Profile>;
  listApplications(): Promise<Application[]>;
  transcribe(audio: ArrayBuffer, mime: string): Promise<string>;
  listRadar(): Promise<{ reminders: Reminder[]; watches: Watch[] }>; // Deadline Radar in Settings
  removeRadar(id: string): Promise<void>;
  listRoutines(): Promise<Routine[]>; // Autopilot Routines in Settings
  setRoutinePaused(id: string, paused: boolean): Promise<void>;
  listSkills(): Promise<Skill[]>; // Skill Forge: Settings list + command palette
  removeSkill(id: string): Promise<void>;
  listMemories(): Promise<MemoryNote[]>; // what Kairo learned about the user; Settings → You
  removeMemory(id: string): Promise<void>;
  // Settings → Connections. Secrets go in, only status comes out.
  integrationStatus(): Promise<IntegrationStatus>;
  googleConnect(clientId?: string, clientSecret?: string): Promise<{ url: string }>; // no args = Kairo's built-in client; the UI opens url
  // The login page: sign in and the key is created on the user's own account. The UI opens url, then follows status().signIn.
  googleSignIn(): Promise<{ url: string }>;
  openrouterSignIn(): Promise<{ url: string }>;
  githubDeviceStart(): Promise<{ code: string; url: string }>;
  // WhatsApp (linked device): link shows a QR in whatsappStatus(); the inbox holds sorted messages, newest first.
  whatsappStatus(): Promise<WhatsAppStatus>;
  whatsappLink(): Promise<void>;
  whatsappUnlink(): Promise<void>;
  whatsappInbox(): Promise<WaItem[]>; // sorted messages, newest first
  // Coming up, soonest first: WhatsApp deadlines, Google Calendar events and reminders (the panel on the right).
  deadlines(): Promise<DeadlineList>;
  access(): Promise<AccessInfo>; // standing with the owner's control server
  googleDisconnect(): Promise<void>;
  githubConnect(token: string): Promise<string>; // GitHub login
  githubDisconnect(): Promise<void>;
  // Settings → Your data. Export asks where to save (desktop) or downloads a .zip (web).
  dataSummary(): Promise<DataSummary>;
  exportData(): Promise<boolean>; // false when the user cancelled the save dialog
  deleteEverything(alsoKeys: boolean): Promise<void>;
}
