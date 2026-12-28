import { BaseStatus } from 'components/status-indicator/status-indicator.types';
import { LogStreamState } from 'hooks/useComponentLogsStream';

export const COPY_FEEDBACK_MS = 1500;

export const STREAM_BASE_STATUS: Record<LogStreamState, BaseStatus> = {
  idle: 'unknown',
  connecting: 'pending',
  live: 'success',
  reconnecting: 'pending',
  ended: 'paused',
};

export const LOGS_MIN_HEIGHT = 150;
export const LOGS_MAX_HEIGHT = '50vh';
