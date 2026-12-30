import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, getComponentLogs, InstanceTarget } from 'api/inspector-api';
import { usePluginApi } from 'components/plugin-api-context/plugin-api.context';
import { LogBuffer } from 'utils/log-buffer';

export const MAX_LOG_LINES = 10000;
const MAX_LOG_CHARS = 5_000_000;
// Rendering thousands of lines for every chunk would freeze the tab on a busy log.
const FLUSH_INTERVAL_MS = 250;

const RETRY_MIN_MS = 2000;
const RETRY_MAX_MS = 30000;
// Retrying doesn't help until the user signs in again or gets access.
const PERMANENT_STATUSES = [400, 401, 403];

export type LogStreamState = 'idle' | 'connecting' | 'live' | 'reconnecting' | 'ended';

interface ComponentLogsStreamOptions {
  container?: string;
  previous: boolean;
  enabled: boolean;
  /** The container won't run again, so there is nothing to reconnect for. */
  finished?: boolean;
}

const toError = (err: unknown) => (err instanceof Error ? err : new Error(String(err)));

const isPermanent = (err: unknown) =>
  err instanceof ApiError && PERMANENT_STATUSES.includes(err.status);

const wait = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => {
      clearTimeout(timer);
      resolve();
    });
  });

/**
 * Follows the logs of a container. The stream ends whenever the container restarts
 * or the connection drops, so it reconnects and carries on after the last line.
 */
export const useComponentLogsStream = (
  target: InstanceTarget,
  pod: string,
  { container, previous, enabled, finished = false }: ComponentLogsStreamOptions
) => {
  const api = usePluginApi();
  const [logs, setLogs] = useState('');
  const [state, setState] = useState<LogStreamState>('idle');
  const [error, setError] = useState<Error | null>(null);
  const { namespace, instanceName } = target;

  const finishedRef = useRef(finished);
  useEffect(() => {
    finishedRef.current = finished;
  }, [finished]);

  useEffect(() => {
    setLogs('');
    setError(null);
    if (!enabled || !pod) {
      setState('idle');
      return;
    }

    const controller = new AbortController();
    const { signal } = controller;
    const buffer = new LogBuffer(MAX_LOG_LINES, MAX_LOG_CHARS);
    // Logs of a previous (terminated) container are complete; nothing to follow.
    const follow = !previous;

    let flushTimer: ReturnType<typeof setTimeout> | undefined;
    const flush = () => {
      clearTimeout(flushTimer);
      flushTimer = undefined;
      setLogs(buffer.text);
    };

    // Reads one connection to its end and returns whether it brought new lines.
    const readStream = async () => {
      let gotLines = false;
      buffer.startStream();
      const response = await getComponentLogs(api.fetch, { namespace, instanceName }, pod, {
        container,
        follow,
        previous,
        tailLines: MAX_LOG_LINES,
        timestamps: true,
        sinceTime: buffer.resumeFrom,
        signal,
      });
      const reader = response.body?.getReader();
      if (!reader) {
        throw new Error('No response body');
      }
      if (signal.aborted) {
        return false;
      }
      setError(null);
      setState('live');
      const decoder = new TextDecoder();
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done || signal.aborted) {
            break;
          }
          if (buffer.push(decoder.decode(value, { stream: true }))) {
            gotLines = true;
            flushTimer ??= setTimeout(flush, FLUSH_INTERVAL_MS);
          }
        }
      } finally {
        if (!signal.aborted) {
          gotLines = buffer.endStream() || gotLines;
          flush();
        }
      }
      return gotLines;
    };

    const run = async () => {
      setState('connecting');
      let delay = RETRY_MIN_MS;
      while (!signal.aborted) {
        const connectedAt = Date.now();
        let gotLines = false;
        try {
          gotLines = await readStream();
        } catch (err) {
          if (signal.aborted) {
            return;
          }
          setError(toError(err));
          if (isPermanent(err)) {
            break;
          }
        }
        if (signal.aborted) {
          return;
        }
        if (!follow || finishedRef.current) {
          break;
        }
        // A connection that worked for a while was fine, so start over with short waits.
        if (gotLines || Date.now() - connectedAt > RETRY_MAX_MS) {
          delay = RETRY_MIN_MS;
        }
        setState('reconnecting');
        await wait(delay, signal);
        delay = Math.min(delay * 2, RETRY_MAX_MS);
        if (finishedRef.current) {
          break;
        }
      }
      if (!signal.aborted) {
        setState('ended');
      }
    };

    run();
    return () => {
      controller.abort();
      clearTimeout(flushTimer);
    };
  }, [api, namespace, instanceName, pod, container, previous, enabled]);

  const getFullLogs = useCallback(async () => {
    const response = await getComponentLogs(
      api.fetch,
      { namespace, instanceName },
      pod,
      { container, follow: false, previous, tailLines: MAX_LOG_LINES }
    );
    return response.text();
  }, [api, namespace, instanceName, pod, container, previous]);

  return { logs, state, error, getFullLogs };
};
