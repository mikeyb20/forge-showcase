import { Link } from 'react-router-dom';
import { Settings } from 'lucide-react';
import { assistantUsageLine, formatBudgetUsd } from '@forge/sdk';
import type { AssistantUsage } from '@forge/sdk';
import { settingsPath } from '../settings/settingsTabs.ts';
import { budgetBarClass, budgetShare } from './budget.ts';


/**
 * The right side of the Assistant page header (fix item 58): the model as a chip, a small bar of
 * this month's spend against the caller's budget ("$0 of $150"), and a ⚙ to Settings > Assistant.
 * The full usage line (admins: everyone's spend too) is the tooltip. With a local model or no
 * Claude key the bar gives way to a short note, since Claude isn't spending.
 */
export function AssistantHeaderStatus({ usage }: { usage: AssistantUsage | null }) {
  const claude = usage !== null && usage.provider !== 'local' && usage.claudeConfigured;
  const share = usage ? budgetShare(usage) : 0;

  return (
    <div className="flex items-center gap-3 min-w-0" data-testid="assistant-header-status">
      {usage && (
        <div className="flex items-center gap-3 min-w-0" title={assistantUsageLine(usage)}>
          <span
            data-testid="assistant-model-chip"
            className="px-2.5 py-0.5 rounded-full border border-border-default text-xs text-text-secondary
                       truncate max-w-[12rem]"
          >
            {usage.provider === 'local' ? usage.model || 'Local model' : usage.model}
          </span>
          {claude ? (
            <span className="flex items-center gap-2 shrink-0">
              <span className="text-xs text-text-secondary tabular-nums" data-testid="assistant-budget-text">
                {formatBudgetUsd(usage.spentUsd)} of {formatBudgetUsd(usage.budgetUsd)}
              </span>
              <span
                role="meter"
                aria-label="Assistant budget used this month"
                aria-valuemin={0}
                aria-valuemax={usage.budgetUsd}
                aria-valuenow={Math.min(usage.spentUsd, usage.budgetUsd)}
                aria-valuetext={`${formatBudgetUsd(usage.spentUsd)} of ${formatBudgetUsd(usage.budgetUsd)}`}
                className="block w-16 sm:w-28 h-1.5 rounded-full bg-surface-tertiary overflow-hidden"
              >
                <span
                  className={`block h-full rounded-full ${budgetBarClass(share)}`}
                  // A sliver shows even at $0 so the bar reads as a bar, not an empty box.
                  style={{ width: `${Math.max(share * 100, 3)}%` }}
                />
              </span>
            </span>
          ) : (
            <span className="text-xs text-text-muted truncate" data-testid="assistant-budget-text">
              {usage.provider === 'local' ? 'Claude off' : 'Claude not set up'}
            </span>
          )}
        </div>
      )}
      <Link
        to={settingsPath('assistant')}
        aria-label="Assistant settings"
        title="Assistant settings"
        data-testid="assistant-settings-link"
        className="p-1.5 rounded-md text-text-muted hover:text-text-primary hover:bg-surface-tertiary shrink-0"
      >
        <Settings className="w-4 h-4" />
      </Link>
    </div>
  );
}
