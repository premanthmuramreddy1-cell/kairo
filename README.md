# Kairo

One chat that thinks, picks tools and does the work. Full spec: [docs/MASTER_PROMPT.md](docs/MASTER_PROMPT.md).
Rename the product by changing `APP_NAME` in `packages/core/src/config.ts`.

## Layout

- `packages/core` — the brain: `agent.ts` (think → act → observe loop), `router.ts` (picks a `fast`, `smart` or `deep` model,
  races a second provider when the first is slow to start, falls back on failure), `tools/` (plan, ask_user, web_search, fetch_page, make_presentation/document/pdf/spreadsheet),
  `store.ts` (encrypted threads), `service.ts` (what both shells wrap). Model names live in `config.ts`.
- `packages/ui` — React UI shared by both shells; talks only to `KairoAPI`
- `apps/desktop` — Electron shell: `KairoAPI` over IPC, data encrypted with the OS keychain
- `apps/web` — local web shell: Fastify on 127.0.0.1 with a random session token, Vite on :5173

## Commands

- `npm start` — desktop app
- `npm run web` — same UI in your browser (open the link printed in the terminal)
- `npm test` · `npm run typecheck` · `npm run format`

## Phase 0 demo (3 steps)

1. `npm start` → a dark Kairo window opens. Click **Settings**, paste any key into Gemini, press Save → green dot.
2. Quit, run `npm start` again, open Settings → the dot is still green (key survived, encrypted).
3. `npm run web` → browser opens the same UI; save a key there → green dot. `~/.kairo/keys.enc` holds only ciphertext.

## Phase 1 demo (3 steps)

1. `npm start`, open **Settings** (⌘K → "Open settings"), paste a free Gemini key and a free Groq key.
2. Click **Make a PPT**. Watch the Thought Stream plan and build; a `.pptx` card appears. Click **Open**.
   Files land in `Documents/Kairo/<chat name>/` and are never overwritten.
3. Paste a wrong Gemini key and ask again: Groq answers with no error shown. Quit and reopen: every chat is still there.
