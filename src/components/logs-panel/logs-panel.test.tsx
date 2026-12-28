import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useComponentLogsStream } from 'hooks/useComponentLogsStream';
import {
  ComponentStatus,
  Container,
  ContainerStatus,
  InstanceComponent,
} from 'types/components.types';
import { LogsPanel } from './logs-panel';

vi.mock('hooks/useComponentLogsStream');

const streamMock = vi.mocked(useComponentLogsStream);

const stream = (overrides: Partial<ReturnType<typeof useComponentLogsStream>> = {}) =>
  streamMock.mockReturnValue({
    logs: 'one\ntwo\n',
    state: 'live',
    error: null,
    getFullLogs: async () => 'one\ntwo\n',
    ...overrides,
  });

const db: Container = { name: 'db', ready: true, restarts: 0, status: ContainerStatus.Running };
const pod = (containers: Container[] = [db]): InstanceComponent => ({
  name: 'db-0',
  status: ComponentStatus.Running,
  restarts: 0,
  ready: '1/1',
  podReady: true,
  containers,
});

const panel = (components: InstanceComponent[] = [pod()], filter = '') => (
  <LogsPanel
    target={{ namespace: 'db', instanceName: 'mydb' }}
    components={components}
    selection={{ pod: 'db-0' }}
    onSelectionChange={vi.fn()}
    filter={filter}
    onFilterChange={vi.fn()}
    onClose={vi.fn()}
  />
);

// jsdom has no layout, so give the output a height to scroll in.
const scrollTo = (scrollTop: number) => {
  const output = screen.getByTestId('logs-output');
  Object.defineProperties(output, {
    scrollHeight: { value: 1000, configurable: true },
    clientHeight: { value: 200, configurable: true },
  });
  output.scrollTop = scrollTop;
  fireEvent.scroll(output);
};

const output = () => screen.getByTestId('logs-output').textContent;

describe('LogsPanel', () => {
  beforeEach(() => {
    stream();
  });
  afterEach(cleanup);

  it('holds the view still while scrolled up and catches up on demand', () => {
    const { rerender } = render(panel());
    scrollTo(100);

    stream({ logs: 'one\ntwo\nthree\n' });
    rerender(panel());
    expect(output()).toBe('one\ntwo\n');
    expect(screen.getByTestId('logs-output').scrollTop).toBe(100);

    fireEvent.click(screen.getByRole('button', { name: 'Jump to latest' }));
    expect(output()).toBe('one\ntwo\nthree\n');
    expect(screen.getByTestId('logs-output').scrollTop).toBe(1000);
  });

  it('follows again once scrolled back to the end or refiltered', () => {
    const { rerender } = render(panel());
    scrollTo(100);
    scrollTo(800);
    expect(screen.queryByRole('button', { name: 'Jump to latest' })).toBeNull();

    scrollTo(100);
    rerender(panel(undefined, 'two'));
    expect(output()).toBe('two');
  });

  it('keeps the logs on screen when the stream fails', () => {
    stream({ state: 'reconnecting', error: new Error('network error') });
    render(panel());

    expect(output()).toBe('one\ntwo\n');
    expect(screen.getByText('Reconnecting')).toBeTruthy();
    expect(screen.getByText('Failed to load logs: network error')).toBeTruthy();
  });

  it('keeps following the same container while its pod is replaced', () => {
    const { rerender } = render(panel());
    const waiting = { ...db, ready: false, status: ContainerStatus.Waiting };

    for (const components of [[], [pod([waiting])]]) {
      rerender(panel(components));
      expect(streamMock.mock.lastCall?.[2]).toMatchObject({ container: 'db', enabled: true });
      expect(output()).toBe('one\ntwo\n');
    }
  });

  it('reports a failed copy', async () => {
    stream({ getFullLogs: async () => Promise.reject(new Error('HTTP 502')) });
    render(panel());

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copy logs' }));
    });

    expect(screen.getByText('Failed to export logs: HTTP 502')).toBeTruthy();
  });
});
