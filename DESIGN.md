# Kairo design

**Direction:** calm luxury dark. A quiet instrument at night: warm near-black, ivory type, one champagne accent used sparingly, a serif voice for what Kairo says about itself.

## Tokens (`packages/ui/src/styles.css`, top)

| Role | Dark (default) | Light (ivory) | Use |
|---|---|---|---|
| `--bg` | `#0d0c0b` | `#f5f1e9` | window |
| `--surface` | `#151412` | `#fbf8f2` | panels, cards, composer |
| `--raised` | `#1d1b18` | `#eee8dc` | hover, selected, user message |
| `--border` / `--hairline` | `#2b2824` / ivory 7% | `#ddd5c6` / ink 8% | edges; prefer the hairline |
| `--text` / `--muted` | `#eee8dd` / `#9a9287` | `#1d1a15` / `#6b6356` | prose / secondary |
| `--accent` / `--accent-ink` | `#d6b47c` / `#15110a` | `#8a6326` / `#fffaf0` | one primary action, focus, live state |
| `--glow` | champagne 16% | bronze 12% | focus halo, top light |
| `--ok` `--warn` `--danger` | `#93c4a0` `#e2b866` `#e38b78` | `#2f7a45` `#9a5b07` `#b2401f` | status, always with text or icon |

- **Type:** `--font-display` (system serif: New York on Apple) for the logo, greeting, titles and answer headings; `--font-text` (system sans) for everything read. Prose 16.5px / 1.75, measure 72ch.
- **Shape:** cards 18px, controls 12px, composer 24px pill. Depth comes from `--shadow`, not borders.
- **Atmosphere:** warm radial light from the top, 4.5% film grain. Both sit outside the layout and never catch clicks.
- **Motion:** answers stream in with a soft champagne caret. Every animation stops under reduced motion and the in-app Motion switch.

## Rules

- Never hard-code a colour in a component; add a role here first.
- Champagne marks one thing per view: the primary action, the focused field, or what is live.
- Check at 1440×900 and 390×844 in both themes, with the browser console clean.
