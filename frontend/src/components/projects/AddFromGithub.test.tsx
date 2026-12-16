import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { BadGatewayError, ConflictError, NotFoundError } from '@forge/sdk';
import type { GithubRepoCandidate } from '@forge/sdk';
import { AddFromGithub } from './AddFromGithub.tsx';

const api = vi.hoisted(() => ({ lookup: vi.fn(), add: vi.fn() }));
vi.mock('@forge/sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@forge/sdk')>()),
  githubImportApi: { lookup: api.lookup, add: api.add },
}));

const repo: GithubRepoCandidate = {
  fullName: 'mikeyb20/forge',
  name: 'forge',
  description: 'Custom HTTP server',
  isPrivate: true,
  pushedAt: '2026-12-07T21:15:00Z',
  htmlUrl: 'https://github.com/mikeyb20/forge',
  alreadyImported: false,
};

function setup() {
  const onAdded = vi.fn();
  render(<AddFromGithub onAdded={onAdded} onCancel={() => {}} />);
  return { onAdded };
}

async function lookUp(name: string) {
  fireEvent.change(screen.getByLabelText('Repo name'), { target: { value: name } });
  fireEvent.click(screen.getByRole('button', { name: 'Look up' }));
}

beforeEach(() => {
  api.lookup.mockReset();
  api.add.mockReset();
});

describe('AddFromGithub', () => {
  test('AC-79 shows only a name box: no list, no suggestions, no count, no GitHub call', () => {
    setup();
    expect(screen.getByLabelText('Repo name')).toHaveAttribute('placeholder', 'name or owner/name');
    expect(screen.getByLabelText('Repo name')).not.toHaveAttribute('list');
    expect(screen.queryByRole('list')).toBeNull();
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(screen.queryByTestId('github-preview')).toBeNull();
    expect(api.lookup).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Look up' })).toBeDisabled();
  });

  test('AC-80 previews the one typed repo; nothing is added until Add, then exactly once', async () => {
    api.lookup.mockResolvedValue(repo);
    let resolveAdd: (v: unknown) => void = () => {};
    api.add.mockReturnValue(new Promise((r) => { resolveAdd = r; }));
    const { onAdded } = setup();

    await lookUp('  forge ');
    expect(api.lookup).toHaveBeenCalledWith('forge', expect.any(Function));
    const preview = await screen.findByTestId('github-preview');
    expect(preview).toHaveTextContent('mikeyb20/forge');
    expect(preview).toHaveTextContent('Custom HTTP server');
    expect(preview).toHaveTextContent('Private');
    expect(preview).toHaveTextContent(/last push/);
    expect(api.add).not.toHaveBeenCalled();

    const add = screen.getByRole('button', { name: 'Add' });
    fireEvent.click(add);
    fireEvent.click(add);  // a double press while the first is in flight adds nothing more
    expect(api.add).toHaveBeenCalledTimes(1);
    expect(api.add).toHaveBeenCalledWith('mikeyb20/forge', expect.any(Function));
    resolveAdd({ id: 9, title: 'forge' });
    await waitFor(() => expect(onAdded).toHaveBeenCalledWith({ id: 9, title: 'forge' }));
  });

  test('AC-82 a name that matches nothing says so', async () => {
    api.lookup.mockRejectedValue(new NotFoundError('No repo mikeyb20/nope that FORGE_GITHUB_TOKEN (github_api_token) can read'));
    setup();
    await lookUp('nope');
    expect(await screen.findByRole('alert')).toHaveTextContent('Not found. No repo mikeyb20/nope');
    expect(screen.queryByRole('button', { name: 'Add' })).toBeNull();
  });

  test('AC-82 a repo already in Forge has no Add button', async () => {
    api.lookup.mockResolvedValue({ ...repo, alreadyImported: true });
    setup();
    await lookUp('forge');
    expect(await screen.findByText('Already added to Forge.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add' })).toBeNull();
  });

  test('AC-82 a conflict on Add says so and removes the button', async () => {
    api.lookup.mockResolvedValue(repo);
    api.add.mockRejectedValue(new ConflictError('mikeyb20/forge is already a Forge project; nothing was added'));
    const { onAdded } = setup();
    await lookUp('forge');
    fireEvent.click(await screen.findByRole('button', { name: 'Add' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('already a Forge project');
    expect(screen.getByText('Already added to Forge.')).toBeInTheDocument();
    expect(onAdded).not.toHaveBeenCalled();
  });

  test('AC-85 GitHub unreachable shows the message naming the token setting', async () => {
    api.lookup.mockRejectedValue(new BadGatewayError('GitHub unreachable while looking up mikeyb20/forge: nothing was added. Check the network, then FORGE_GITHUB_TOKEN (github_api_token)'));
    setup();
    await lookUp('forge');
    expect(await screen.findByRole('alert')).toHaveTextContent('FORGE_GITHUB_TOKEN');
    expect(screen.queryByTestId('github-preview')).toBeNull();
  });

  test('editing the name clears an old preview so Add cannot use it', async () => {
    api.lookup.mockResolvedValue(repo);
    setup();
    await lookUp('forge');
    await screen.findByTestId('github-preview');
    fireEvent.change(screen.getByLabelText('Repo name'), { target: { value: 'other' } });
    expect(screen.queryByTestId('github-preview')).toBeNull();
  });

  test('item 28 says it is asking GitHub while the server looks the repo up', async () => {
    let resolveLookup: (r: GithubRepoCandidate) => void = () => {};
    api.lookup.mockImplementation((_name: string, onProgress?: (s: string) => void) => {
      onProgress?.('looking_up');
      return new Promise((r) => { resolveLookup = r; });
    });
    setup();
    await lookUp('forge');
    expect(await screen.findByText('Asking GitHub…')).toBeInTheDocument();
    resolveLookup(repo);
    await screen.findByTestId('github-preview');
    expect(screen.queryByText('Asking GitHub…')).toBeNull();
  });
});
