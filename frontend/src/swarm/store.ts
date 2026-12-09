// What a person did on a swarm run, kept on this device while swarms are
// examples: each action with its reason, the run marked "intervened", the
// Inbox decisions taken. Nothing here reaches the plane.
import { create } from "zustand";
import { persist } from "zustand/middleware";

export interface Done {
  run: string;
  what: string;
  why: string;
  at: string;
}

interface SwarmState {
  done: Done[];
  /** Inbox decisions taken, by ask id */
  decided: Record<string, string>;
  /** the person opened an example run: its decisions show in the Inbox */
  seen: boolean;
  /** examples hidden from Agents and the Inbox */
  hidden: boolean;
  act: (d: Omit<Done, "at">) => void;
  decide: (ask: string, answer: string) => void;
  setSeen: () => void;
  setHidden: (v: boolean) => void;
}

export const useSwarm = create<SwarmState>()(persist((set) => ({
  done: [],
  decided: {},
  seen: false,
  hidden: false,
  act: (d) => set((s) => ({ done: [...s.done, { ...d, at: new Date().toISOString() }] })),
  decide: (ask, answer) => set((s) => ({ decided: { ...s.decided, [ask]: answer } })),
  setSeen: () => set({ seen: true }),
  setHidden: (hidden) => set({ hidden }),
}), { name: "axor-swarm-examples" }));
