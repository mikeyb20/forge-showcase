import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { Note } from '@forge/sdk';
import { ReportPicker } from './ReportPicker.tsx';

const { loadReportNeighbours } = vi.hoisted(() => ({ loadReportNeighbours: vi.fn() }));
vi.mock('@forge/sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@forge/sdk')>()),
  loadReportNeighbours,
}));

function report(id: number, day: number, source = 'automation:brief'): Note {
  return {
    id, ownerId: 1, title: `Brief ${id}`, bodyMd: '', kind: 'report', state: 'filed', url: null, source,
    projectId: null, tags: [], createdAt: `2026-12-0${day}T05:00:00Z`, updatedAt: `2026-12-0${day}T05:00:00Z`,
  };
}
const reports = [report(9, 9), report(8, 8), report(6, 6, 'automation:weekend-brief')];

function Where() {
  const loc = useLocation();
  return <p data-testid="where">{loc.pathname + loc.search}</p>;
}

function renderPicker(note = reports[1]!, over: { hasMore?: boolean; onLoadMore?: () => void } = {}) {
  return render(
    <MemoryRouter initialEntries={[`/notes/${note.id}?kind=report`]}>
      <Routes>
        <Route
          path="/notes/:id"
          element={
            <ReportPicker
              note={note}
              reports={reports}
              hasMore={over.hasMore ?? false}
              onLoadMore={over.onLoadMore ?? (() => undefined)}
              hrefFor={(id) => `/notes/${id}?kind=report`}
            />
          }
        />
      </Routes>
      <Where />
    </MemoryRouter>,
  );
}

const where = () => screen.getByTestId('where').textContent;
const openPicker = () => fireEvent.click(screen.getByRole('button', { name: 'Pick a report' }));

beforeEach(() => loadReportNeighbours.mockReset());

describe('ReportPicker (fix list 22, layout C)', () => {
  test('AC-56: Older links the older report, Newer the newer', async () => {
    loadReportNeighbours.mockResolvedValue({ newer: reports[0], older: reports[2] });
    renderPicker();
    await waitFor(() => expect(screen.getByRole('link', { name: 'Older' })).toBeTruthy());
    expect(loadReportNeighbours).toHaveBeenCalledWith(8);
    expect(screen.getByRole('link', { name: 'Older' }).getAttribute('href')).toBe('/notes/6?kind=report');
    expect(screen.getByRole('link', { name: 'Newer' }).getAttribute('href')).toBe('/notes/9?kind=report');
  });

  test('AC-56: at the newest report Newer is not a link', async () => {
    loadReportNeighbours.mockResolvedValue({ newer: null, older: reports[1] });
    renderPicker(reports[0]);
    await waitFor(() => expect(screen.getByRole('link', { name: 'Older' })).toBeTruthy());
    expect(screen.queryByRole('link', { name: 'Newer' })).toBeNull();
  });

  test('the button names the open report; the list opens and a pick navigates and closes', async () => {
    loadReportNeighbours.mockResolvedValue({ newer: null, older: null });
    renderPicker();
    const button = screen.getByRole('button', { name: 'Pick a report' });
    expect(button.textContent).toContain('Daily brief · Tuesday, December 8, 2026');
    expect(screen.queryByTestId('report-picker')).toBeNull();
    openPicker();
    const panel = within(screen.getByTestId('report-picker'));
    expect(panel.getAllByRole('button', { name: /brief/i })).toHaveLength(3);
    expect(panel.getByRole('button', { name: /Tuesday/ }).getAttribute('aria-current')).toBe('page');
    fireEvent.click(panel.getByRole('button', { name: /Weekend brief/ }));
    expect(where()).toBe('/notes/6?kind=report');
    expect(screen.queryByTestId('report-picker')).toBeNull();
  });

  test('the filter narrows the list; nothing matching says so', async () => {
    loadReportNeighbours.mockResolvedValue({ newer: null, older: null });
    renderPicker();
    openPicker();
    const panel = within(screen.getByTestId('report-picker'));
    fireEvent.change(panel.getByLabelText('Filter reports'), { target: { value: 'weekend' } });
    expect(panel.getAllByRole('button', { name: /brief/i })).toHaveLength(1);
    fireEvent.change(panel.getByLabelText('Filter reports'), { target: { value: 'zzz' } });
    expect(panel.getByText('No reports match.')).toBeTruthy();
  });

  test('keyboard: the filter has focus, arrows move through rows, Escape closes back to the button', async () => {
    loadReportNeighbours.mockResolvedValue({ newer: null, older: null });
    renderPicker();
    openPicker();
    const panel = screen.getByTestId('report-picker');
    const filter = within(panel).getByLabelText('Filter reports');
    expect(document.activeElement).toBe(filter);
    const rows = within(panel).getAllByRole('button', { name: /brief/i });
    fireEvent.keyDown(filter, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(rows[0]);
    fireEvent.keyDown(rows[0]!, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(rows[1]);
    fireEvent.keyDown(rows[1]!, { key: 'ArrowUp' });
    fireEvent.keyDown(rows[0]!, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(filter);
    fireEvent.keyDown(filter, { key: 'Escape' });
    expect(screen.queryByTestId('report-picker')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Pick a report' }));
  });

  test('a click outside closes it', async () => {
    loadReportNeighbours.mockResolvedValue({ newer: null, older: null });
    renderPicker();
    openPicker();
    fireEvent.mouseDown(screen.getByTestId('where'));
    expect(screen.queryByTestId('report-picker')).toBeNull();
  });

  test('a row shows the title only when it adds to the kind and date', async () => {
    loadReportNeighbours.mockResolvedValue({ newer: null, older: null });
    reports[0]!.title = 'Daily Brief — Wednesday, December 9, 2026';
    renderPicker();
    openPicker();
    const panel = within(screen.getByTestId('report-picker'));
    expect(panel.queryByText('Daily Brief — Wednesday, December 9, 2026')).toBeNull();
    expect(panel.getByText('Brief 8')).toBeTruthy();
    reports[0]!.title = 'Brief 9';
  });

  test('Load more asks for older reports', async () => {
    loadReportNeighbours.mockResolvedValue({ newer: null, older: null });
    const onLoadMore = vi.fn();
    renderPicker(reports[1], { hasMore: true, onLoadMore });
    openPicker();
    fireEvent.click(within(screen.getByTestId('report-picker')).getByRole('button', { name: 'Load more' }));
    expect(onLoadMore).toHaveBeenCalledTimes(1);
  });
});
