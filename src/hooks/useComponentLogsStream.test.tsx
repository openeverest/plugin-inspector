import * as React from 'react';
import type { ReactNode } from 'react';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PluginApi } from '@openeverest/plugin-sdk';
import { PluginApiContext } from 'components/plugin-api-context/plugin-api.context';
import { useComponentLogsStream } from './useComponentLogsStream';

const TARGET = { namespace: 'db', instanceName: 'mydb' };

type Fetch = PluginApi['fetch'];

const at = (second: number) => `2026-01-02T03:04:0${second}.000000000Z`;
const line = (second: number, message: string) => `${at(second)} ${message}\n`;

// A log connection the test can write to, end, or break.
const connection = () => {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start: (c) => void (controller = c) });
  return {
    response: new Response(body),
    write: (text: string) => controller.enqueue(new TextEncoder().encode(text)),
    end: () => controller.close(),
    drop: () => controller.error(new TypeError('network error')),
  };
};

const renderStream = (fetchMock: Fetch, initialProps = {}) => {
  const api: PluginApi = {
    React,
    registerExtension: vi.fn(),
    fetch: fetchMock,
    basePath: '/v1/clusters/main/plugins/plugin-inspector',
    cssNonce: '',
    hostVersion: 'dev',
    uiContractVersion: '18',
  };
  const wrapper = ({ children }: { children: ReactNode }) => (
    <PluginApiContext.Provider value={api}>{children}</PluginApiContext.Provider>
  );
  return renderHook(
    (props: { container?: string; enabled?: boolean; finished?: boolean; previous?: boolean }) =>
      useComponentLogsStream(TARGET, 'mydb-0', {
        container: 'mongod',
        previous: false,
        enabled: true,
        ...props,
      }),
    { wrapper, initialProps }
  );
};

const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

const paramsOf = (fetchMock: ReturnType<typeof vi.fn<Fetch>>, call: number) =>
  new URL(fetchMock.mock.calls[call][0], 'http://host').searchParams;

describe('useComponentLogsStream', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('follows the selected container', async () => {
    const stream = connection();
    const fetchMock = vi.fn<Fetch>(async () => stream.response);
    const { result } = renderStream(fetchMock);

    stream.write(line(1, 'one') + line(2, 'two'));
    await advance(300);

    expect(result.current.logs).toBe('one\ntwo\n');
    expect(result.current.state).toBe('live');
    expect(fetchMock.mock.calls[0][0]).toContain('/api/components/mydb-0/logs?');
    const params = paramsOf(fetchMock, 0);
    expect(params.get('container')).toBe('mongod');
    expect(params.get('follow')).toBe('true');
    expect(params.get('instance')).toBe('mydb');
    expect(params.has('sinceTime')).toBe(false);
  });

  it.each(['end', 'drop'] as const)(
    'carries on after the last line when the connection %ss',
    async (how) => {
      const first = connection();
      const second = connection();
      const fetchMock = vi
        .fn<Fetch>()
        .mockResolvedValueOnce(first.response)
        .mockResolvedValueOnce(second.response);
      const { result } = renderStream(fetchMock);

      first.write(line(1, 'one') + line(2, 'panic'));
      await advance(300);
      first[how]();
      await advance(0);
      expect(result.current.state).toBe('reconnecting');
      expect(result.current.logs).toBe('one\npanic\n');

      await advance(2000);
      expect(paramsOf(fetchMock, 1).get('sinceTime')).toBe(at(2));
      second.write(line(2, 'panic') + line(3, 'restarted'));
      await advance(300);

      expect(result.current.logs).toBe('one\npanic\nrestarted\n');
      expect(result.current.state).toBe('live');
      expect(result.current.error).toBeNull();
    }
  );

  it('retries errors that can pass, waiting longer each time', async () => {
    const stream = connection();
    const fetchMock = vi
      .fn<Fetch>()
      .mockResolvedValueOnce(Response.json({ error: 'pod not found in instance' }, { status: 404 }))
      .mockResolvedValueOnce(Response.json({ error: 'failed to open log stream' }, { status: 502 }))
      .mockResolvedValueOnce(stream.response);
    const { result } = renderStream(fetchMock);

    await advance(0);
    expect(result.current.error?.message).toBe('pod not found in instance');
    await advance(2000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await advance(3900);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await advance(200);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(result.current.error).toBeNull();
  });

  it('reconnects quickly again after a connection that brought new lines', async () => {
    const failure = () => new Response(null, { status: 502 });
    const stream = connection();
    const fetchMock = vi
      .fn<Fetch>()
      .mockResolvedValueOnce(failure())
      .mockResolvedValueOnce(failure())
      .mockResolvedValueOnce(stream.response)
      .mockResolvedValue(failure());
    renderStream(fetchMock);
    await advance(6000);
    expect(fetchMock).toHaveBeenCalledTimes(3);

    stream.write(line(1, 'back'));
    stream.end();
    await advance(2000);

    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it('collects the lines of a busy log before showing them', async () => {
    const stream = connection();
    const { result } = renderStream(vi.fn<Fetch>(async () => stream.response));
    await advance(0);

    stream.write(line(1, 'one'));
    await advance(100);
    stream.write(line(2, 'two'));
    await advance(100);
    expect(result.current.logs).toBe('');

    await advance(100);
    expect(result.current.logs).toBe('one\ntwo\n');
  });

  it('gives up when access is denied', async () => {
    const fetchMock = vi.fn<Fetch>(async () =>
      Response.json({ error: 'access denied' }, { status: 403 })
    );
    const { result } = renderStream(fetchMock);

    await advance(60000);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.current.state).toBe('ended');
    expect(result.current.error?.message).toBe('access denied');
  });

  it.each([
    ['a finished container', { finished: true }],
    ['a previous run', { previous: true }],
  ])('reads the logs of %s once', async (_, props) => {
    const stream = connection();
    const fetchMock = vi.fn<Fetch>(async () => stream.response);
    const { result } = renderStream(fetchMock, props);

    stream.write(line(1, 'done'));
    stream.end();
    await advance(60000);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.current.state).toBe('ended');
    expect(result.current.logs).toBe('done\n');
  });

  it('aborts the previous stream and starts afresh when the container changes', async () => {
    const signals: (AbortSignal | null | undefined)[] = [];
    const streams = [connection(), connection()];
    const fetchMock = vi.fn<Fetch>(async (_path, init) => {
      signals.push(init?.signal);
      return streams[signals.length - 1].response;
    });
    const { result, rerender } = renderStream(fetchMock);
    streams[0].write(line(5, 'mongod'));
    await advance(300);

    rerender({ container: 'backup-agent' });
    streams[1].write(line(1, 'agent'));
    await advance(300);

    expect(signals.map((s) => s?.aborted)).toEqual([true, false]);
    expect(paramsOf(fetchMock, 1).has('sinceTime')).toBe(false);
    expect(result.current.logs).toBe('agent\n');
  });

  it('does not fetch while disabled', async () => {
    const fetchMock = vi.fn<Fetch>();
    const { result } = renderStream(fetchMock, { enabled: false });
    await advance(5000);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.current.state).toBe('idle');
  });
});
