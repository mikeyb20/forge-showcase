import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { ApiError } from '@forge/sdk';
import type {
  AssistantLlmSettings,
  AssistantLocalModels,
  AssistantSettingsView,
  AssistantStorageEntry,
} from '@forge/sdk';
import { LlmSettingsSection } from './LlmSettingsSection.tsx';

const { settings, updateSettings, storageMap, updateStorageMap, localModels, browseFolders } = vi.hoisted(() => ({
  settings: vi.fn(), updateSettings: vi.fn(), storageMap: vi.fn(), updateStorageMap: vi.fn(),
  localModels: vi.fn(), browseFolders: vi.fn(),
}));
vi.mock('@forge/sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@forge/sdk')>()),
  assistantApi: { settings, updateSettings, storageMap, updateStorageMap, localModels, browseFolders },
}));

const LIMITS = { maxEntries: 50, maxName: 60, maxPath: 200, maxNote: 200 };


const base: AssistantLlmSettings = {
  routing: true,
  defaultModel: { provider: 'claude', model: '' },
  router: null,
  groups: { music: { provider: 'local', model: '' } },
  local: {
    url: 'http://127.0.0.1:8091', model: 'qwen3-4b-instruct-2507', label: 'Qwen3-4B (local)',
    timeoutSeconds: 20, maxTokens: 256, temperature: 0, topP: 1, contextLength: 4096,
    systemPrompt: '', stop: [],
  },
  claude: { model: 'claude-opus-5-5', maxTokens: 4096, effort: 'low' },
};

function view(s: AssistantLlmSettings = base): AssistantSettingsView {
  return {
    settings: s,
    defaultsFromConfig: { ...base, groups: {} },
    claudeModels: [
      { id: 'claude-opus-5-5', label: 'Claude Opus 5.5' },
      { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5' },
      { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5' },
    ],
    efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    groups: [
      { name: 'site', description: 'Forge itself', skills: ['help', 'navigate'] },
      { name: 'music', description: 'Music', skills: ['play_music', 'music_control'] },
      { name: 'numbers', description: 'Numbers', skills: ['calculate', 'exchange_rate'] },
    ],
    claudeConfigured: true,
    budgets: { adminUsd: 150, userUsd: 10, totalUsd: 200 },
  };
}

const installed: AssistantLocalModels = {
  models: [
    { id: 'qwen3-4b-instruct-2507', file: 'qwen3-4b-instruct-2507.gguf', onDisk: true, served: true, sizeBytes: 2_500_000_000, status: 'loaded' },
    { id: 'Qwen3-8B-Q4_K_M', file: 'Qwen3-8B-Q4_K_M.gguf', onDisk: true, served: true, sizeBytes: 5_030_000_000, status: 'unloaded' },
    { id: 'gemma-3-4b', file: 'gemma-3-4b.gguf', onDisk: true, served: false, sizeBytes: 3_100_000_000, status: null },
  ],
  endpointUrl: 'http://127.0.0.1:8091',
  endpointReachable: true,
  modelsDir: '/srv/models',
  folderError: null,
  pending: false,
};

function renderPage() {
  return render(
    <MemoryRouter>
      <LlmSettingsSection />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  settings.mockReset();
  updateSettings.mockReset();
  settings.mockResolvedValue(view());
  updateSettings.mockImplementation((s: AssistantLlmSettings) => Promise.resolve(view(s)));
  storageMap.mockReset();
  updateStorageMap.mockReset();
  storageMap.mockResolvedValue({ entries: [], limits: LIMITS });
  browseFolders.mockReset();
  updateStorageMap.mockImplementation((entries: AssistantStorageEntry[]) => Promise.resolve({ entries, limits: LIMITS }));
  localModels.mockReset();
  localModels.mockResolvedValue(installed);
});

describe('Settings > Admin > LLM settings (Fix 7)', () => {
  test('shows routing, the default model, a row per group, local and Claude settings, budgets', async () => {
    renderPage();
    expect(await screen.findByRole('heading', { name: 'LLM settings' })).toBeTruthy();
    // The title shows before the settings load (fix 56), so wait for the form itself.
    expect(((await screen.findByRole('checkbox', { name: /Route by skill group/ })) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText('Default provider') as HTMLSelectElement).value).toBe('claude');
    expect((screen.getByLabelText('Router provider') as HTMLSelectElement).value).toBe('inherit');
    // One row per group; music has its local override.
    expect((screen.getByLabelText('Group music provider') as HTMLSelectElement).value).toBe('local');
    expect((screen.getByLabelText('Group numbers provider') as HTMLSelectElement).value).toBe('inherit');
    expect(screen.getByText('play_music, music_control')).toBeTruthy();
    // Local fields, with the context-length note.
    expect((screen.getByLabelText(/Endpoint URL/) as HTMLInputElement).value).toBe('http://127.0.0.1:8091');
    expect((screen.getByLabelText(/Context length/) as HTMLInputElement).value).toBe('4096');
    expect(screen.getByText(/real context size is set when llama-server starts/)).toBeTruthy();
    // Claude: model, max tokens, effort only.
    expect((screen.getByLabelText(/^Effort/) as HTMLSelectElement).value).toBe('low');
    expect(screen.getAllByRole('option', { name: 'Claude Haiku 5.5' }).length).toBeGreaterThan(0);
    expect(screen.queryByText(/API key/i)).toBeTruthy();  // says where the key lives, never shows it
    // Budgets are read-only text.
    const budgets = screen.getByTestId('assistant-budgets');
    expect(within(budgets).getByText('$150')).toBeTruthy();
    expect(within(budgets).getByText('$10')).toBeTruthy();
    expect(within(budgets).getByText('$200')).toBeTruthy();
    expect(within(budgets).queryByRole('spinbutton')).toBeNull();
    // Nothing changed yet: Save is off.
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
  });

  test('fix items 56-57: a visible h2 title, a one-line purpose and a link to usage, no back button', async () => {
    renderPage();
    expect(await screen.findByRole('heading', { level: 2, name: 'LLM settings' })).toBeTruthy();
    expect(screen.getByText(/Which model answers, routing by skill group/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Assistant usage' }).getAttribute('href')).toBe('/settings?tab=usage');
    expect(screen.queryByRole('link', { name: /^Usage$/ })).toBeNull();
  });

  test('saves the edited settings and shows that they apply', async () => {
    renderPage();
    await screen.findByRole('heading', { name: 'LLM settings' });
    fireEvent.change(await screen.findByLabelText('Group numbers provider'), { target: { value: 'claude' } });
    fireEvent.change(screen.getByLabelText('Group numbers model'), { target: { value: 'claude-haiku-5-5' } });
    fireEvent.change(screen.getByLabelText('Group music provider'), { target: { value: 'inherit' } });
    fireEvent.change(screen.getByLabelText(/Temperature/), { target: { value: '0.3' } });
    fireEvent.change(screen.getByLabelText(/Stop sequences/), { target: { value: '###\n</s>' } });
    fireEvent.click(screen.getByRole('checkbox', { name: /Route by skill group/ }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    });
    expect(updateSettings).toHaveBeenCalledTimes(1);
    const sent = updateSettings.mock.calls[0]![0] as AssistantLlmSettings;
    expect(sent.routing).toBe(false);
    expect(sent.groups).toEqual({ numbers: { provider: 'claude', model: 'claude-haiku-5-5' } });
    expect(sent.local.temperature).toBe(0.3);
    expect(sent.local.stop).toEqual(['###', '</s>']);
    expect(screen.getByRole('status').textContent).toMatch(/Saved/);
  });

  test("shows the server's validation message and keeps the edits", async () => {
    updateSettings.mockRejectedValue(new ApiError(400, 'local.top_p must be between 0 and 1'));
    renderPage();
    await screen.findByRole('heading', { name: 'LLM settings' });
    fireEvent.change(await screen.findByLabelText(/Top-p/), { target: { value: '1.5' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    });
    expect(screen.getByRole('alert').textContent).toBe('local.top_p must be between 0 and 1');
    expect((screen.getByLabelText(/Top-p/) as HTMLInputElement).value).toBe('1.5');
  });

  test('Cancel puts the saved settings back', async () => {
    renderPage();
    await screen.findByRole('heading', { name: 'LLM settings' });
    await screen.findByText(/3 models/);
    fireEvent.change(screen.getByLabelText('Local model'), { target: { value: 'Qwen3-8B-Q4_K_M' } });
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect((screen.getByLabelText('Local model') as HTMLSelectElement).value).toBe('qwen3-4b-instruct-2507');
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
  });

  test('a load error is shown', async () => {
    settings.mockRejectedValue(new ApiError(403, 'Admin access required'));
    renderPage();
    expect((await screen.findByRole('alert')).textContent).toBe('Admin access required');
  });
});

describe('Settings > Admin > LLM settings storage map (Fix 5)', () => {
  const rows: AssistantStorageEntry[] = [
    { name: 'Library packs', path: '/mnt/storage/library', note: 'Kiwix ZIM files', adminOnly: false },
    { name: 'Backups', path: '/var/backups/forge', note: '', adminOnly: true },
  ];

  test('Fix 5: shows the saved places in a table', async () => {
    storageMap.mockResolvedValue({ entries: rows, limits: LIMITS });
    renderPage();
    const table = within(await screen.findByTestId('storage-map'));
    expect((table.getByLabelText('Name 1') as HTMLInputElement).value).toBe('Library packs');
    expect((table.getByLabelText('Path 2') as HTMLInputElement).value).toBe('/var/backups/forge');
    expect((table.getByLabelText('Admins only 2') as HTMLInputElement).checked).toBe(true);
    expect(table.getByText('2 of 50')).toBeTruthy();
    // Nothing changed yet: nothing to save.
    expect((table.getByRole('button', { name: 'Save storage map' }) as HTMLButtonElement).disabled).toBe(true);
  });

  test('Fix 5: add, edit and remove rows, then save the whole list', async () => {
    storageMap.mockResolvedValue({ entries: rows, limits: LIMITS });
    renderPage();
    const table = within(await screen.findByTestId('storage-map'));
    fireEvent.click(table.getByRole('button', { name: 'Remove Library packs' }));
    fireEvent.click(table.getByRole('button', { name: /Add a place/ }));
    fireEvent.change(table.getByLabelText('Name 2'), { target: { value: ' Models ' } });
    fireEvent.change(table.getByLabelText('Path 2'), { target: { value: '/srv/models' } });
    fireEvent.change(table.getByLabelText('Note 2'), { target: { value: 'GGUF' } });
    await act(async () => {
      fireEvent.click(table.getByRole('button', { name: 'Save storage map' }));
    });
    expect(updateStorageMap).toHaveBeenCalledWith([
      { name: 'Backups', path: '/var/backups/forge', note: '', adminOnly: true },
      { name: 'Models', path: '/srv/models', note: 'GGUF', adminOnly: false },
    ]);
    expect(table.getByText('Storage map saved.')).toBeTruthy();
  });

  test('Fix 5: bad rows are named and cannot be saved', async () => {
    renderPage();
    const table = within(await screen.findByTestId('storage-map'));
    expect(table.getByText('Nothing written down yet.')).toBeTruthy();
    fireEvent.click(table.getByRole('button', { name: /Add a place/ }));
    fireEvent.change(table.getByLabelText('Name 1'), { target: { value: 'Up' } });
    fireEvent.change(table.getByLabelText('Path 1'), { target: { value: 'relative/dir' } });
    expect(table.getByText(/absolute path/)).toBeTruthy();
    fireEvent.change(table.getByLabelText('Path 1'), { target: { value: '/srv/../etc' } });
    expect(table.getByText('Path: no "..".')).toBeTruthy();
    expect((table.getByRole('button', { name: 'Save storage map' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(table.getByLabelText('Path 1'), { target: { value: '/srv' } });
    fireEvent.click(table.getByRole('button', { name: /Add a place/ }));
    fireEvent.change(table.getByLabelText('Name 2'), { target: { value: 'up' } });
    fireEvent.change(table.getByLabelText('Path 2'), { target: { value: '/b' } });
    expect(table.getByText('This name is used twice.')).toBeTruthy();
    expect((table.getByRole('button', { name: 'Save storage map' }) as HTMLButtonElement).disabled).toBe(true);
    expect(updateStorageMap).not.toHaveBeenCalled();
  });

  test('Fix 5: the server\'s refusal is shown', async () => {
    updateStorageMap.mockRejectedValue(new ApiError(400, 'entries[0].path must be an absolute path'));
    renderPage();
    const table = within(await screen.findByTestId('storage-map'));
    fireEvent.click(table.getByRole('button', { name: /Add a place/ }));
    fireEvent.change(table.getByLabelText('Name 1'), { target: { value: 'X' } });
    fireEvent.change(table.getByLabelText('Path 1'), { target: { value: '/x' } });
    await act(async () => {
      fireEvent.click(table.getByRole('button', { name: 'Save storage map' }));
    });
    expect(table.getByRole('alert').textContent).toContain('entries[0].path');
  });
});

describe('Settings > Admin > LLM settings (Fix 24: local model dropdowns)', () => {
  test('the local model is picked from the installed models, each with its state and size', async () => {
    renderPage();
    await screen.findByRole('heading', { name: 'LLM settings' });
    const select = (await screen.findByLabelText('Local model')) as HTMLSelectElement;
    expect(await screen.findByText(/3 models · endpoint answering · loaded: qwen3-4b-instruct-2507 · folder \/srv\/models/)).toBeTruthy();
    expect(select.value).toBe('qwen3-4b-instruct-2507');
    const names = within(select).getAllByRole('option').map((o) => o.textContent);
    expect(names).toEqual([
      'qwen3-4b-instruct-2507 · loaded · 2.5 GB',
      'Qwen3-8B-Q4_K_M · unloaded · 5.0 GB',
      'gemma-3-4b · on disk only · 3.1 GB',
      'Other…',
    ]);
    fireEvent.change(select, { target: { value: 'Qwen3-8B-Q4_K_M' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    });
    const sent = updateSettings.mock.calls[0]![0] as AssistantLlmSettings;
    expect(sent.local.model).toBe('Qwen3-8B-Q4_K_M');
    expect(sent.local.label).toBe('');  // the old model's label would mislabel replies
  });

  test('a group route offers the local default first, then the installed models', async () => {
    renderPage();
    await screen.findByRole('heading', { name: 'LLM settings' });
    await screen.findByText(/3 models/);
    const music = screen.getByLabelText('Group music model') as HTMLSelectElement;
    expect(music.value).toBe('');
    expect(within(music).getAllByRole('option')[0]!.textContent).toBe('Local default (Qwen3-4B (local))');
    fireEvent.change(music, { target: { value: 'gemma-3-4b' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    });
    const sent = updateSettings.mock.calls[0]![0] as AssistantLlmSettings;
    expect(sent.groups.music).toEqual({ provider: 'local', model: 'gemma-3-4b' });
  });

  test('"Other…" takes a free-text name, so Ollama tags still work', async () => {
    renderPage();
    await screen.findByRole('heading', { name: 'LLM settings' });
    await screen.findByText(/3 models/);
    fireEvent.change(screen.getByLabelText('Local model'), { target: { value: '__other__' } });
    const input = screen.getByLabelText('Local model name') as HTMLInputElement;
    fireEvent.change(input, { target: { value: ' qwen3:8b ' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    });
    expect((updateSettings.mock.calls[0]![0] as AssistantLlmSettings).local.model).toBe('qwen3:8b');
  });

  test('a saved name that is not installed shows as Other with the name kept', async () => {
    settings.mockResolvedValue(view({ ...base, local: { ...base.local, model: 'llama3.2:3b' } }));
    renderPage();
    await screen.findByText(/3 models/);
    expect((screen.getByLabelText('Local model') as HTMLSelectElement).value).toBe('__other__');
    expect((screen.getByLabelText('Local model name') as HTMLInputElement).value).toBe('llama3.2:3b');
  });

  test('endpoint down: the folder list is used and the status says so; Refresh asks again', async () => {
    localModels.mockResolvedValue({ ...installed, endpointReachable: false, models: [installed.models[2]!] });
    renderPage();
    expect(await screen.findByText(/1 model · endpoint not answering, showing the folder only/)).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Refresh list/ }));
    });
    expect(localModels).toHaveBeenLastCalledWith(true);
  });

  test('while the server is still looking, the page asks again', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      localModels.mockResolvedValueOnce({ ...installed, models: [], pending: true });
      renderPage();
      await screen.findByRole('heading', { name: 'LLM settings' });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
      });
      expect(await screen.findByText(/3 models/)).toBeTruthy();
      expect(localModels).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  test('a list error is shown and the free-text name still works', async () => {
    localModels.mockRejectedValue(new ApiError(503, 'boom'));
    renderPage();
    expect(await screen.findByText(/boom|Could not list the local models/)).toBeTruthy();
    expect((screen.getByLabelText('Local model name') as HTMLInputElement).value).toBe('qwen3-4b-instruct-2507');
  });
});

describe('Settings > Admin > LLM settings folder picker (Fix 25)', () => {
  const ROOTS = {
    path: '', root: '', parent: null, nextCursor: null,
    folders: [{ name: '/srv/models', path: '/srv/models' }, { name: '/mnt/storage/library', path: '/mnt/storage/library' }],
  };
  const MODELS = {
    path: '/srv/models', root: '/srv/models', parent: '', nextCursor: null,
    folders: [{ name: 'qwen', path: '/srv/models/qwen' }],
  };
  const QWEN = { path: '/srv/models/qwen', root: '/srv/models', parent: '/srv/models', nextCursor: null, folders: [] };

  function pageFor(path: string) {
    if (path === '') return ROOTS;
    if (path === '/srv/models') return MODELS;
    if (path === '/srv/models/qwen') return QWEN;
    return Promise.reject(new ApiError(403, 'That folder is outside the approved folders'));
  }

  test('Fix 25: no Browse button when the server has no approved folders', async () => {
    storageMap.mockResolvedValue({ entries: [], limits: LIMITS, browseEnabled: false });
    renderPage();
    const table = within(await screen.findByTestId('storage-map'));
    fireEvent.click(table.getByRole('button', { name: /Add a place/ }));
    expect(table.queryByRole('button', { name: 'Browse for path 1' })).toBeNull();
  });

  test('Fix 25: browse from the approved folders down, then pick one', async () => {
    storageMap.mockResolvedValue({ entries: [], limits: LIMITS, browseEnabled: true });
    browseFolders.mockImplementation((path: string) => Promise.resolve(pageFor(path)));
    renderPage();
    const table = within(await screen.findByTestId('storage-map'));
    fireEvent.click(table.getByRole('button', { name: /Add a place/ }));
    fireEvent.change(table.getByLabelText('Name 1'), { target: { value: 'Models' } });
    fireEvent.click(table.getByRole('button', { name: 'Browse for path 1' }));

    const picker = within(await screen.findByTestId('folder-picker'));
    expect(await picker.findByText('Approved folders')).toBeTruthy();
    expect(browseFolders).toHaveBeenCalledWith('', '');
    // Nothing to pick at the list of approved folders.
    expect((screen.getByRole('button', { name: 'Use this folder' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(await picker.findByRole('button', { name: '/srv/models' }));
    fireEvent.click(await picker.findByRole('button', { name: 'qwen' }));
    expect(await picker.findByText('No folders in here.')).toBeTruthy();
    expect(picker.getByText('/srv/models/qwen')).toBeTruthy();
    // Up one folder, then back down, then pick.
    fireEvent.click(picker.getByRole('button', { name: 'Up one folder' }));
    fireEvent.click(await picker.findByRole('button', { name: 'qwen' }));
    await picker.findByText('No folders in here.');
    fireEvent.click(screen.getByRole('button', { name: 'Use this folder' }));
    expect(screen.queryByTestId('folder-picker')).toBeNull();
    expect((table.getByLabelText('Path 1') as HTMLInputElement).value).toBe('/srv/models/qwen');
  });

  test('Fix 25: opens at the typed path, or at the approved folders when that is refused', async () => {
    storageMap.mockResolvedValue({
      entries: [
        { name: 'Models', path: '/srv/models', note: '', adminOnly: false },
        { name: 'Etc', path: '/etc', note: '', adminOnly: false },
      ],
      limits: LIMITS,
      browseEnabled: true,
    });
    browseFolders.mockImplementation((path: string) => Promise.resolve().then(() => pageFor(path)));
    renderPage();
    const table = within(await screen.findByTestId('storage-map'));
    fireEvent.click(table.getByRole('button', { name: 'Browse for path 1' }));
    let picker = within(await screen.findByTestId('folder-picker'));
    expect(await picker.findByRole('button', { name: 'qwen' })).toBeTruthy();
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));

    fireEvent.click(table.getByRole('button', { name: 'Browse for path 2' }));
    picker = within(await screen.findByTestId('folder-picker'));
    expect(await picker.findByRole('button', { name: '/srv/models' })).toBeTruthy();
    expect(browseFolders).toHaveBeenCalledWith('/etc', '');
    expect(picker.queryByRole('alert')).toBeNull();
  });

  test('Fix 25: a sleeping drive shows "Waking the drive" and asks again', async () => {
    storageMap.mockResolvedValue({ entries: [], limits: LIMITS, browseEnabled: true });
    browseFolders
      .mockResolvedValueOnce(ROOTS)
      .mockResolvedValueOnce({ pending: true, pollAfterMs: 20 })
      .mockResolvedValueOnce(MODELS);
    renderPage();
    const table = within(await screen.findByTestId('storage-map'));
    fireEvent.click(table.getByRole('button', { name: /Add a place/ }));
    fireEvent.click(table.getByRole('button', { name: 'Browse for path 1' }));
    const picker = within(await screen.findByTestId('folder-picker'));
    fireEvent.click(await picker.findByRole('button', { name: '/srv/models' }));
    expect(await picker.findByText(/Waking the drive/)).toBeTruthy();
    expect(await picker.findByRole('button', { name: 'qwen' })).toBeTruthy();
    expect(picker.queryByText(/Waking the drive/)).toBeNull();
    expect(browseFolders).toHaveBeenCalledTimes(3);
  });

  test('Fix 25: a refused folder shows the reason', async () => {
    storageMap.mockResolvedValue({ entries: [], limits: LIMITS, browseEnabled: true });
    browseFolders
      .mockResolvedValueOnce({ ...ROOTS, folders: [{ name: '/gone', path: '/gone' }] })
      .mockRejectedValueOnce(new ApiError(404, 'That folder no longer exists'));
    renderPage();
    const table = within(await screen.findByTestId('storage-map'));
    fireEvent.click(table.getByRole('button', { name: /Add a place/ }));
    fireEvent.click(table.getByRole('button', { name: 'Browse for path 1' }));
    const picker = within(await screen.findByTestId('folder-picker'));
    fireEvent.click(await picker.findByRole('button', { name: '/gone' }));
    expect((await picker.findByRole('alert')).textContent).toContain('no longer exists');
  });
});
