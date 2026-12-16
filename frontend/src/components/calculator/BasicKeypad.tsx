import { useEffect, useReducer } from 'react';
import { applyKey, initialCalcState, type CalcKey } from '@forge/sdk';
import { Button, type ButtonVariant } from '../ui/Button.tsx';

interface KeySpec {
  glyph: string;
  key: CalcKey;
  variant: ButtonVariant;
}

// 5×4 grid. Digits = secondary (neutral), operators = tonal (fix list 69: a light accent tint in
// light themes, today's fill in dark), equals = the one primary key, clear/back = danger,
// scientific (% √) = ghost.
const KEY_LAYOUT: KeySpec[][] = [
  [
    { glyph: 'C', key: { type: 'clear' }, variant: 'danger' },
    { glyph: '⌫', key: { type: 'back' }, variant: 'danger' },
    { glyph: '%', key: { type: 'unary', value: 'pct' }, variant: 'ghost' },
    { glyph: '÷', key: { type: 'op', value: '/' }, variant: 'tonal' },
  ],
  [
    { glyph: '7', key: { type: 'digit', value: '7' }, variant: 'secondary' },
    { glyph: '8', key: { type: 'digit', value: '8' }, variant: 'secondary' },
    { glyph: '9', key: { type: 'digit', value: '9' }, variant: 'secondary' },
    { glyph: '×', key: { type: 'op', value: '*' }, variant: 'tonal' },
  ],
  [
    { glyph: '4', key: { type: 'digit', value: '4' }, variant: 'secondary' },
    { glyph: '5', key: { type: 'digit', value: '5' }, variant: 'secondary' },
    { glyph: '6', key: { type: 'digit', value: '6' }, variant: 'secondary' },
    { glyph: '−', key: { type: 'op', value: '-' }, variant: 'tonal' },
  ],
  [
    { glyph: '1', key: { type: 'digit', value: '1' }, variant: 'secondary' },
    { glyph: '2', key: { type: 'digit', value: '2' }, variant: 'secondary' },
    { glyph: '3', key: { type: 'digit', value: '3' }, variant: 'secondary' },
    { glyph: '+', key: { type: 'op', value: '+' }, variant: 'tonal' },
  ],
  [
    { glyph: '√', key: { type: 'unary', value: 'sqrt' }, variant: 'ghost' },
    { glyph: '0', key: { type: 'digit', value: '0' }, variant: 'secondary' },
    { glyph: '.', key: { type: 'dot' }, variant: 'secondary' },
    { glyph: '=', key: { type: 'equals' }, variant: 'primary' },
  ],
];

const NON_DIGIT_KEYS: Record<string, CalcKey> = {
  '.': { type: 'dot' },
  '+': { type: 'op', value: '+' },
  '-': { type: 'op', value: '-' },
  '*': { type: 'op', value: '*' },
  '/': { type: 'op', value: '/' },
  '(': { type: 'paren', value: '(' },
  ')': { type: 'paren', value: ')' },
  '%': { type: 'unary', value: 'pct' },
  Enter: { type: 'equals' },
  '=': { type: 'equals' },
  Backspace: { type: 'back' },
  Escape: { type: 'clear' },
};

function keyToCalcKey(eventKey: string): CalcKey | null {
  if (eventKey >= '0' && eventKey <= '9') return { type: 'digit', value: eventKey };
  return NON_DIGIT_KEYS[eventKey] ?? null;
}

/** Basic mode: today's keypad calculator, unchanged (AC-91). */
export function BasicKeypad() {
  const [state, dispatch] = useReducer(applyKey, initialCalcState);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      const k = keyToCalcKey(e.key);
      if (k) {
        e.preventDefault();
        dispatch(k);
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);

  return (
    <>
      <div
        className="text-right text-3xl font-semibold text-text-primary tabular-nums truncate py-4 px-2"
        aria-live="polite"
      >
        {state.display}
      </div>
      <div className="grid grid-cols-4 gap-2 mt-2">
        {KEY_LAYOUT.flat().map((spec, i) => (
          <Button key={i} variant={spec.variant} onClick={() => dispatch(spec.key)}>
            {spec.glyph}
          </Button>
        ))}
      </div>
    </>
  );
}
