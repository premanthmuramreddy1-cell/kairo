import { useEffect, useState } from 'react';

export const ACCENTS = [
  ['gold', 'Champagne'],
  ['aurora', 'Aurora'],
  ['sakura', 'Sakura'],
  ['ocean', 'Ocean'],
  ['emerald', 'Emerald'],
  ['ember', 'Ember'],
] as const;
const KEY = 'kairo-accent';

export function savedAccent(): string {
  const saved = localStorage.getItem(KEY);
  return ACCENTS.some(([id]) => id === saved) ? saved! : 'gold';
}

// One tap recolours the whole app. The choice is remembered on this computer.
export function Swatches() {
  const [accent, setAccent] = useState(savedAccent);
  useEffect(() => {
    document.documentElement.dataset.accent = accent;
    localStorage.setItem(KEY, accent);
  }, [accent]);
  return (
    <div className="swatches" role="radiogroup" aria-label="Colour theme">
      {ACCENTS.map(([id, name]) => (
        <button type="button" key={id} role="radio" aria-checked={accent === id} aria-label={name} title={name} data-swatch={id} onClick={() => setAccent(id)} />
      ))}
    </div>
  );
}
