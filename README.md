# Kairo

One chat that thinks, picks tools and does the work. Full spec: [docs/MASTER_PROMPT.md](docs/MASTER_PROMPT.md).
Rename the product by changing `APP_NAME` in `packages/core/src/config.ts`.

## Layout

- `packages/core` — the brain: config, the `KairoAPI` interface, encrypted keystore (later: agent, router, tools)
- `packages/ui` — React UI shared by both shells; talks only to `KairoAPI`
- `apps/desktop` — Electron shell: `KairoAPI` over IPC, keys encrypted with the OS keychain
- `apps/web` — local web shell: Fastify on 127.0.0.1 with a random session token, Vite on :5173

## Commands

- `npm start` — desktop app
- `npm run web` — same UI in your browser (open the link printed in the terminal)
- `npm test` · `npm run typecheck` · `npm run format`

## Phase 0 demo (3 steps)

1. `npm start` → a dark Kairo window opens. Click **Settings**, paste any key into Gemini, press Save → green dot.
2. Quit, run `npm start` again, open Settings → the dot is still green (key survived, encrypted).
3. `npm run web` → browser opens the same UI; save a key there → green dot. `~/.kairo/keys.enc` holds only ciphertext.
