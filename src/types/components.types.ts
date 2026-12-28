export enum ComponentStatus {
  Pending = 'Pending',
  Running = 'Running',
  Succeeded = 'Succeeded',
  Failed = 'Failed',
  Unknown = 'Unknown',
  /** Being deleted, whatever phase the pod is in. */
  Terminating = 'Terminating',
}

export enum ContainerStatus {
  Running = 'Running',
  Waiting = 'Waiting',
  Terminated = 'Terminated',
}

export interface Termination {
  reason?: string;
  exitCode: number;
  finished?: string;
}

export interface Container {
  name: string;
  /** Runs to completion before the others start. Not set for sidecars. */
  init?: boolean;
  started?: string;
  ready: boolean;
  restarts: number;
  status: ContainerStatus;
  /** Waiting/termination reason, e.g. CrashLoopBackOff or OOMKilled. */
  reason?: string;
  /** How the previous run ended, once the container restarted. */
  lastTermination?: Termination;
}

/** A pod backing the instance, as returned by the plugin backend. */
export interface InstanceComponent {
  name: string;
  /** The instance component the pod belongs to, e.g. engine or proxy. */
  component?: string;
  status: ComponentStatus;
  /** Why the pod is stuck, e.g. Unschedulable or ImagePullBackOff. */
  reason?: string;
  nodeName?: string;
  started?: string;
  restarts: number;
  /** Ready containers over total, e.g. "2/3". */
  ready: string;
  /** The pod's own Ready condition; false when its node is lost. */
  podReady: boolean;
  containers: Container[];
}

/** The pods of one instance component. An empty name holds pods of no component. */
export interface ComponentGroup {
  name: string;
  pods: InstanceComponent[];
}

export interface LogsSelection {
  pod: string;
  container?: string;
}
