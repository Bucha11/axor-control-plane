// The operators' public keys, which `axor-wrap connect` reads from the plane
// and pins, so a machine joins in the signed posture with no step of its own:
// what widens for its agents (the team's rules, team skills, notes) is then
// taken only when an operator signed it. Trust on first use — the fingerprint
// is there to compare with what `axor-wrap connect` prints, and with one an
// admin shared.
import { useQuery } from "@tanstack/react-query";
import { api } from "./api";

export function useOperatorKeys(): { fingerprint: string; count: number; unsignedCommands: boolean } {
  const q = useQuery({ queryKey: ["operator-keys"], queryFn: api.operatorKeys, retry: false,
                       staleTime: 60_000 });
  return {
    fingerprint: q.data?.fingerprint ?? "",
    count: Object.keys(q.data?.keys ?? {}).length,
    // not known yet reads as refused: the claim "takes its word" is made only when true (QA-501)
    unsignedCommands: q.data?.unsigned_commands === true,
  };
}
