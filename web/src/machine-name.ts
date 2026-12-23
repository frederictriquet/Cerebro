import type { MachinesInfo } from '../../shared/machine.ts';

/** Name of the machine a screen shows: this one when `machine` is null, else the remote machine with that id. */
export function machineNameOf(machine: string | null, info: MachinesInfo | null): string {
  if (machine === null) return info?.local.name ?? 'Cette machine';
  return info?.remotes.find((remote) => remote.id === machine)?.name ?? machine;
}
