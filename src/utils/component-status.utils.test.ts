import { describe, expect, it } from 'vitest';
import {
  ComponentStatus,
  Container,
  ContainerStatus,
  InstanceComponent,
} from 'types/components.types';
import { defaultLogContainer, hasLogs } from './component-status.utils';

const container = (name: string, overrides: Partial<Container> = {}): Container => ({
  name,
  ready: false,
  restarts: 0,
  status: ContainerStatus.Waiting,
  ...overrides,
});

const pendingPod = (containers: Container[]): InstanceComponent => ({
  name: 'db-0',
  status: ComponentStatus.Pending,
  restarts: 0,
  ready: '0/1',
  podReady: false,
  containers,
});

const running = { status: ContainerStatus.Running };
const completed = { init: true, ready: true, status: ContainerStatus.Terminated };

describe('hasLogs', () => {
  it('offers logs of a pending pod once any container has run', () => {
    expect(hasLogs(pendingPod([container('db')]))).toBe(false);
    expect(hasLogs(pendingPod([container('db'), container('setup', { init: true, restarts: 3 })]))).toBe(true);
  });
});

describe('defaultLogContainer', () => {
  it('prefers a main container', () => {
    expect(
      defaultLogContainer([container('setup', { ...running, init: true }), container('db', running)])?.name
    ).toBe('db');
  });

  it('shows the init container holding the pod back rather than a finished one', () => {
    expect(
      defaultLogContainer([
        container('db'),
        container('fetch', completed),
        container('setup', { init: true, restarts: 2 }),
      ])?.name
    ).toBe('setup');
  });

  it('has nothing to show before any container ran', () => {
    expect(defaultLogContainer([container('db')])).toBeUndefined();
  });
});
