// Where a laptop's swarm or program page goes back to: Sessions, where their
// rows are, for a menu that has it; else Agents, which a production-only
// menu has.
import { useApp } from "./store";
import { useHasTeam } from "./team";
import { visibleSections } from "./nav";

export function useBack(): { to: string; label: string } {
  const journey = useApp((s) => s.journey);
  const all = useApp((s) => s.menuAll);
  const hasTeam = useHasTeam();
  const sessions = visibleSections(journey, all, hasTeam).some((s) => s.tabs.some((t) => t.key === "sessions"));
  return sessions ? { to: "sessions", label: "Sessions" } : { to: "govern", label: "Agents" };
}
