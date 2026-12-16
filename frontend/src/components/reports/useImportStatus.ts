import { useCallback, useEffect, useState } from 'react';
import {
  AUTOMATION_IMPORT_STATUS_KEY,
  adminConfigApi,
  automationApi,
  describeAutomationCheck,
  errorMessage,
  parseAutomationImportStatus,
} from '@forge/sdk';
import type { AutomationImportStatus } from '@forge/sdk';
import { logger } from '../../utils/logger.ts';

/**
 * Admin-only: the last briefs-import check (D-32) and a Check now action
 * (AC-59). Does nothing for other users.
 */
export function useImportStatus(isAdmin: boolean, onImported?: () => void) {
  const [status, setStatus] = useState<AutomationImportStatus | null>(null);
  const [checking, setChecking] = useState(false);
  const [message, setMessage] = useState('');

  const loadStatus = useCallback(async () => {
    if (!isAdmin) return;
    try {
      const { config } = await adminConfigApi.get();
      setStatus(parseAutomationImportStatus(config[AUTOMATION_IMPORT_STATUS_KEY]));
    } catch (e) {
      logger.warn('ui', 'Failed to load import status', e);
    }
  }, [isAdmin]);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const checkNow = useCallback(async () => {
    if (!isAdmin || checking) return;
    setChecking(true);
    setMessage('');
    try {
      const r = await automationApi.check();
      setMessage(describeAutomationCheck(r));
      if (r.created > 0 || r.updated > 0) onImported?.();
    } catch (e) {
      setMessage(errorMessage(e, 'Check failed'));
    } finally {
      setChecking(false);
      void loadStatus();
    }
  }, [isAdmin, checking, loadStatus, onImported]);

  return { status, checking, message, checkNow };
}
