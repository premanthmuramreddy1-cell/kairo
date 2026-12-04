import type { ThreadSummary } from '@kairo/core';

export const DAY_MS = 24 * 60 * 60 * 1000;
export const CHAT_GROUPS = ['Today', 'Yesterday', 'Previous 7 days', 'Older'] as const;
export type ChatGroup = (typeof CHAT_GROUPS)[number];

// Pinned chats first; the rest grouped by calendar day of their last activity, newest first.
export function groupChats(threads: ThreadSummary[], now = Date.now()) {
  const dayOf = (t: number) => {
    const d = new Date(t);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  };
  const newestFirst = (a: ThreadSummary, b: ThreadSummary) => b.updatedAt - a.updatedAt;
  const today = dayOf(now);
  const groups: Record<ChatGroup, ThreadSummary[]> = {
    Today: [],
    Yesterday: [],
    'Previous 7 days': [],
    Older: [],
  };
  for (const t of threads.filter((x) => !x.pinned).sort(newestFirst)) {
    const days = Math.round((today - dayOf(t.updatedAt)) / DAY_MS);
    const label: ChatGroup =
      days <= 0 ? 'Today' : days === 1 ? 'Yesterday' : days <= 7 ? 'Previous 7 days' : 'Older';
    groups[label].push(t);
  }
  return {
    pinned: threads.filter((x) => x.pinned).sort(newestFirst),
    groups: CHAT_GROUPS.map((label) => ({ label, items: groups[label] })).filter((g) => g.items.length),
  };
}

// The rename box: trimmed, 1 to 80 characters. Returns the problem to show, or null.
export function checkChatName(name: string): string | null {
  const n = name.trim().length;
  return n >= 1 && n <= 80 ? null : 'Give the chat a name of 1 to 80 characters.';
}
