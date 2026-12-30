import type { PluginApi } from '@openeverest/plugin-sdk';
import { InstanceComponent } from 'types/components.types';
import { PodDescription } from 'types/describe.types';
import { InstanceService } from 'types/services.types';

type PluginFetch = PluginApi['fetch'];

export interface InstanceTarget {
  namespace: string;
  instanceName: string;
}

export interface ComponentLogsOptions {
  container?: string;
  follow: boolean;
  previous: boolean;
  tailLines: number;
  /** Prefix every line with its time. */
  timestamps?: boolean;
  /** Only lines from this time on, to the second. */
  sinceTime?: string;
  signal?: AbortSignal;
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message);
  }
}

const instanceParams = ({ namespace, instanceName }: InstanceTarget) =>
  new URLSearchParams({ namespace, instance: instanceName });

// An empty Go slice can encode as null; a list endpoint always yields an array.
const listFromResponse = async <T>(response: Response): Promise<T[]> =>
  (await response.json()) ?? [];

const errorFromResponse = async (response: Response) => {
  const body = await response.json().catch(() => null);
  const message =
    body && typeof body.error === 'string'
      ? body.error
      : `HTTP ${response.status}`;
  return new ApiError(message, response.status);
};

export const getInstanceComponents = async (
  pluginFetch: PluginFetch,
  target: InstanceTarget
): Promise<InstanceComponent[]> => {
  const response = await pluginFetch(
    `/api/components?${instanceParams(target)}`
  );
  if (!response.ok) {
    throw await errorFromResponse(response);
  }
  return listFromResponse(response);
};

export const getInstanceServices = async (
  pluginFetch: PluginFetch,
  target: InstanceTarget
): Promise<InstanceService[]> => {
  const response = await pluginFetch(`/api/services?${instanceParams(target)}`);
  if (!response.ok) {
    throw await errorFromResponse(response);
  }
  return listFromResponse(response);
};

export const getPodDescription = async (
  pluginFetch: PluginFetch,
  target: InstanceTarget,
  pod: string
): Promise<PodDescription> => {
  const response = await pluginFetch(
    `/api/components/${encodeURIComponent(pod)}/describe?${instanceParams(target)}`
  );
  if (!response.ok) {
    throw await errorFromResponse(response);
  }
  return response.json();
};

// Returns the raw response so callers can read the body as a stream.
export const getComponentLogs = async (
  pluginFetch: PluginFetch,
  target: InstanceTarget,
  pod: string,
  { container, follow, previous, tailLines, timestamps, sinceTime, signal }: ComponentLogsOptions
): Promise<Response> => {
  const params = instanceParams(target);
  if (container) {
    params.set('container', container);
  }
  params.set('follow', String(follow));
  params.set('previous', String(previous));
  params.set('tailLines', String(tailLines));
  if (timestamps) {
    params.set('timestamps', 'true');
  }
  if (sinceTime) {
    params.set('sinceTime', sinceTime);
  }

  const response = await pluginFetch(
    `/api/components/${encodeURIComponent(pod)}/logs?${params}`,
    { signal }
  );
  if (!response.ok) {
    throw await errorFromResponse(response);
  }
  return response;
};
