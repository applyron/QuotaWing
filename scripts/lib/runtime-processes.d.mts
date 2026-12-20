import type { ChildProcess } from 'node:child_process';

type RuntimeSample = {
  cpu: Map<number, number>;
  rssMiB: number;
  pssMiB?: number;
  time: number;
};
export function readRuntimePids(root: number, platform: NodeJS.Platform): number[];
export function readRuntimeProcesses(root: number, platform: NodeJS.Platform): RuntimeSample;
export function runtimeCpu(previous: RuntimeSample, current: RuntimeSample): number;
export function requestGracefulQuit(child: ChildProcess, platform: NodeJS.Platform): void;
