import type { Brain } from './config.js';

export interface FileCard {
  name: string;
  path: string;
  kind: 'pptx' | 'docx' | 'pdf' | 'xlsx' | 'svg' | 'html' | 'project' | 'edit' | 'image';
  size: number;
  summary: string; // e.g. "6 slides, dark theme"
  preview?: string; // project: the page the live preview opens
  svg?: string; // chart: the markup, shown inline in the chat
  image?: string; // picture: a data URL, shown inline in the chat
  diff?: string; // edit: the change, shown before anything is written
  editId?: string; // edit: id for approve / discard
  status?: 'pending' | 'applied' | 'discarded'; // edit
}
export type WaitKind = 'submit' | 'handoff' | 'risk' | 'approve'; // approve: hold-to-confirm for outward actions (GitHub push)
export interface FieldChip {
  id: string;
  label: string;
  status: 'green' | 'amber' | 'red' | 'todo';
  value?: string;
  basis?: string; // how a computed or checked answer was worked out or confirmed
}
export interface PlanStep {
  text: string;
  status: 'todo' | 'doing' | 'done';
}

export interface LiveItem {
  title: string;
  lines: string[];
  done: boolean;
}

// Everything the UI is told while Kairo works (Thought Stream + file cards).
export type KairoEvent = (
  | { type: 'start'; runId: string; threadId: string }
  | { type: 'thinking'; runId: string }
  | { type: 'model'; runId: string; provider: Brain; model: string; remaining?: number }
  | { type: 'busy'; runId: string; seconds: number } // every model is rate-limited; Kairo waits, then retries
  | { type: 'plan'; runId: string; steps: PlanStep[] }
  | { type: 'tool:start'; runId: string; id: string; name: string; label: string }
  | { type: 'tool:end'; runId: string; id: string; ok: boolean; summary: string }
  | { type: 'file'; runId: string; file: FileCard }
  | { type: 'ask'; runId: string; questions: string[] }
  | { type: 'form'; runId: string; title: string; url: string; fields: FieldChip[]; page: number }
  | { type: 'heal'; runId: string; title: string; url: string; from: string; to: string } // a saved form's field was renamed; Kairo matched it anyway
  | { type: 'screenshot'; runId: string; image: string } // jpeg data URL of the live browser view
  | {
      type: 'wait';
      runId: string;
      id: string;
      kind: WaitKind;
      title: string;
      detail: string;
      fields?: { label: string; value: string; basis?: string }[];
    }
  | { type: 'wait:end'; runId: string; id: string; answer: 'approved' | 'declined' }
  | { type: 'export'; runId: string; path: string } // opens the save dialog (desktop) or a download (web)
  | { type: 'draft'; runId: string; text: string } // the answer so far while it streams; '' clears it. Never saved.
  | { type: 'thought'; runId: string; text: string } // the model's reasoning so far. Never saved.
  | { type: 'live'; runId: string; title: string; items: LiveItem[]; code?: string } // work taking shape. Never saved.
  | { type: 'final'; runId: string; text: string }
  | {
      type: 'review';
      runId: string;
      verdict: 'checked' | 'disagrees';
      provider: Brain;
      model: string;
      note?: string;
    } // Second Opinion, from another provider
  | { type: 'error'; runId: string; message: string }
  | { type: 'done'; runId: string; threadId: string }
  // Sent first to every (re)connecting client: runs still going, with what they emitted so far (incl. open approvals).
  // Deadline Radar: a reminder is due or a watched page changed (not tied to a run).
  | {
      type: 'alert';
      runId: '';
      kind: 'reminder' | 'watch' | 'routine' | 'whatsapp';
      title: string;
      body: string;
      url?: string;
      notified?: boolean;
    } // notified: the desktop already showed the OS notification
  | {
      type: 'snapshot';
      runId: '';
      runs: { runId: string; threadId: string; steps: KairoEvent[] }[];
    }
) & { at?: number }; // at: when it happened (ms), for the Time-Travel Log

// Events without the runId, as tools and the agent produce them.
export type Emit = (e: DistributiveOmit<KairoEvent, 'runId'>) => void;
type DistributiveOmit<T, K extends keyof any> = T extends unknown ? Omit<T, K> : never;
