import {
  CALC_MODE_KEY,
  CALC_STORAGE_KEY,
  assistantAction,
  assistantCalculate,
  assistantCalculationError,
  assistantCalculationLine,
  calculatorHandoffRoute,
  calculatorStateWithExpression,
  checkCalculatorHandoff,
  parseScientific,
} from '@forge/sdk';
import type { AssistantReply } from '@forge/sdk';
import { Button } from '../ui/Button.tsx';

/*
 * The Assistant's calculator cards (AC-215, fix list 6), split out of AssistantReplyExtras so
 * the math engine loads only when a reply has a calculation (fix list 51).
 */

/** "0.15*80 = 12", worked out here by the SDK math engine, with Open in Calculator (AC-215). */
export function CalculationCard({ reply, onOpen }: { reply: AssistantReply; onOpen: (path: string) => void }) {
  const action = assistantAction(reply);
  if (action?.type !== 'calculate') return null;
  const result = assistantCalculate(action.expression, action.angle);
  const openInCalculator = () => {
    try {
      localStorage.setItem(
        CALC_STORAGE_KEY,
        calculatorStateWithExpression(localStorage.getItem(CALC_STORAGE_KEY), action.expression, action.angle),
      );
      localStorage.setItem(CALC_MODE_KEY, 'scientific');
    } catch {
      // storage blocked: the Calculator still opens
    }
    onOpen('/calculator');
  };
  return (
    <div className="rounded-lg border border-border-default px-3 py-2 space-y-1" data-testid="assistant-calculation">
      <p className="text-xs text-text-muted font-mono break-all">
        {action.expression}
        {action.angle === 'deg' ? ' (degrees)' : ''}
      </p>
      {result.ok ? (
        <p className="text-base font-semibold text-text-primary font-mono break-all">{assistantCalculationLine(result)}</p>
      ) : (
        <p className="text-sm text-error" data-error-kind={result.error.kind}>
          {assistantCalculationError(result.error)}
        </p>
      )}
      <Button variant="secondary" className="text-xs px-3 py-1" onClick={openInCalculator}>
        Open in Calculator
      </Button>
    </div>
  );
}

/**
 * calculator_open (fix list 6): the lines handed to the Calculator, each checked here with the
 * SDK parser (the ones that fail are named and left out), and a button that opens them again.
 * Pure render: a stored reply shows the same card and runs nothing until tapped.
 */
export function CalculatorHandoffCard({ reply, onOpen }: { reply: AssistantReply; onOpen: (path: string) => void }) {
  const action = assistantAction(reply);
  if (action?.type !== 'calculator') return null;
  let session;
  try {
    session = parseScientific(localStorage.getItem(CALC_STORAGE_KEY)).session;
  } catch {
    session = undefined;
  }
  const lines = checkCalculatorHandoff(action, session);
  const failed = lines.filter((l) => !l.ok).length;
  return (
    <div className="rounded-lg border border-border-default px-3 py-2 space-y-1" data-testid="assistant-calculator-handoff">
      <p className="text-xs text-text-muted">{action.mode === 'graph' ? 'Graph' : 'Scientific'}</p>
      <ul className="space-y-0.5">
        {lines.map((l, i) => (
          <li key={i} className="text-sm font-mono break-all" data-ok={l.ok}>
            <span className={l.ok ? 'text-text-primary' : 'text-error line-through'}>{l.expression}</span>
            {!l.ok && <span className="block text-xs text-error font-sans no-underline">{l.error}</span>}
          </li>
        ))}
      </ul>
      {failed > 0 && (
        <p className="text-xs text-error">
          {failed === lines.length ? 'None of these could be read.' : `${failed} could not be read and ${failed === 1 ? 'is' : 'are'} left out.`}
        </p>
      )}
      <Button variant="secondary" className="text-xs px-3 py-1" onClick={() => onOpen(calculatorHandoffRoute(action))}>
        {action.mode === 'graph' ? 'Open the graph' : 'Open in Calculator'}
      </Button>
    </div>
  );
}
