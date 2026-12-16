// Who sees a piece of work, said in three words (AXOR Design Kit), worked out
// from what the plane already knows — there is no setting behind it:
//   private       — a session on the person's own machine: its content is
//                   end-to-end sealed to their paired devices (remote sessions)
//   collaborative — a pair session: people the developer let in watch it live
//   shared        — work on the team's runners, which the team can see
// Corporate policy applies to all three alike; this is only who can look.
export type Visibility = "private" | "collaborative" | "shared";

export const VISIBILITY: Record<Visibility, { label: string; hint: string }> = {
  private: { label: "Private", hint: "Only you and your paired devices see what this session says" },
  collaborative: { label: "Collaborative", hint: "The people let into this pair session watch it live" },
  shared: { label: "Shared", hint: "Work on the team's runners: the team can see it" },
};
