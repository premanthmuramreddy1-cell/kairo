import type { Provider } from './config.js';

export interface FileCard {
  name: string;
  path: string;
  kind: 'pptx' | 'docx' | 'pdf' | 'xlsx';
  size: number;
  summary: string; // e.g. "6 slides, dark theme"
}
export interface PlanStep {
  text: string;
  status: 'todo' | 'doing' | 'done';
}

// Everything the UI is told while Kairo works (Thought Stream + file cards).
export type KairoEvent =
  | { type: 'start'; runId: string; threadId: string }
  | { type: 'thinking'; runId: string }
  | { type: 'model'; runId: string; provider: Provider; model: string; remaining?: number }
  | { type: 'plan'; runId: string; steps: PlanStep[] }
  | { type: 'tool:start'; runId: string; id: string; name: string; label: string }
  | { type: 'tool:end'; runId: string; id: string; ok: boolean; summary: string }
  | { type: 'file'; runId: string; file: FileCard }
  | { type: 'ask'; runId: string; questions: string[] }
  | { type: 'final'; runId: string; text: string }
  | { type: 'error'; runId: string; message: string }
  | { type: 'done'; runId: string; threadId: string };

// Events without the runId, as tools and the agent produce them.
export type Emit = (e: DistributiveOmit<KairoEvent, 'runId'>) => void;
type DistributiveOmit<T, K extends keyof any> = T extends unknown ? Omit<T, K> : never;
