import type { Machine } from "./api";

const SYSTEM: Record<string, string> = { windows: "Windows", linux: "Linux", darwin: "macOS" };

/** A machine as a person tells it apart: its host name, and its system when
 *  another of `machines` has the same name — Windows and WSL on one laptop
 *  both carry the PC's name. */
export function machineName(id: string, host: string | null | undefined,
                            machines: Pick<Machine, "machine_id" | "host" | "platform">[]): string {
  const name = host || id;
  if (!host || !machines.some((m) => m.machine_id !== id && m.host === host)) return name;
  const p = machines.find((m) => m.machine_id === id)?.platform ?? "";
  return `${name} · ${SYSTEM[p] ?? (p || id)}`;
}
