import { BaseStatus } from 'components/status-indicator/status-indicator.types';
import {
  ComponentStatus,
  Container,
  ContainerStatus,
  InstanceComponent,
} from 'types/components.types';

// Pending pods sort first when ordering by status descending.
export const COMPONENT_STATUS_WEIGHT: Record<ComponentStatus, number> = {
  [ComponentStatus.Pending]: 1,
  [ComponentStatus.Failed]: 0,
  [ComponentStatus.Running]: 0,
  [ComponentStatus.Succeeded]: 0,
  [ComponentStatus.Unknown]: 0,
  [ComponentStatus.Terminating]: 0,
};

const COMPONENT_STATUS_TO_BASE_STATUS: Record<ComponentStatus, BaseStatus> = {
  [ComponentStatus.Pending]: 'pending',
  [ComponentStatus.Failed]: 'error',
  [ComponentStatus.Running]: 'pending',
  [ComponentStatus.Succeeded]: 'success',
  [ComponentStatus.Unknown]: 'unknown',
  [ComponentStatus.Terminating]: 'pending',
};

const CONTAINER_STATUS_TO_BASE_STATUS: Record<ContainerStatus, BaseStatus> = {
  [ContainerStatus.Running]: 'success',
  [ContainerStatus.Waiting]: 'pending',
  [ContainerStatus.Terminated]: 'paused',
};

// A running pod is only healthy while its Ready condition holds.
export const componentBaseStatus = ({
  status,
  podReady,
}: Pick<InstanceComponent, 'status' | 'podReady'>): BaseStatus => {
  if (status === ComponentStatus.Running && podReady) {
    return 'success';
  }
  return COMPONENT_STATUS_TO_BASE_STATUS[status] ?? 'unknown';
};

export const containerBaseStatus = ({
  status,
  ready,
}: Pick<Container, 'status' | 'ready'>): BaseStatus => {
  if (status === ContainerStatus.Running && !ready) {
    return 'pending';
  }
  return CONTAINER_STATUS_TO_BASE_STATUS[status] ?? 'unknown';
};

// A waiting container has no logs yet, unless it already ran and is about to restart.
export const containerHasLogs = (container: Container) =>
  container.status !== ContainerStatus.Waiting || container.restarts > 0;

export const hasLogs = (component: InstanceComponent) =>
  component.containers.some(containerHasLogs);

export const isCompletedPod = ({ status }: InstanceComponent) =>
  status === ComponentStatus.Succeeded || status === ComponentStatus.Failed;

// Kubernetes marks an init container ready once it has succeeded.
export const isCompletedInit = ({ init, status, ready }: Container) =>
  !!init && status === ContainerStatus.Terminated && ready;

// The container worth reading first: a main one, or the init container holding the pod back.
export const defaultLogContainer = (containers: Container[]) => {
  const withLogs = containers.filter(containerHasLogs);
  return (
    withLogs.find((c) => !c.init) ?? withLogs.find((c) => !isCompletedInit(c)) ?? withLogs[0]
  );
};
