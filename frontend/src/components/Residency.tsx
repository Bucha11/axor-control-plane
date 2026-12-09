// Where a coding session's data goes (its provider's region: the data-residency
// label) and what it cost (the plane's model catalog × the usage its sidecar
// read from the transcript). "price unknown" is said, never a guessed number.
import { useQuery } from "@tanstack/react-query";
import { api, type Region, type SpentCost } from "../api";
import { C, MONO, SANS } from "../theme";

export const REGION_WORDS: Record<Region, string> = { cn: "CN", global: "global", local: "local" };

export function regionColor(region: Region | "" | undefined): string {
  return region === "cn" ? C.amber : region === "local" ? C.green : C.dim;
}

/** A region worth saying beside a session: the usual global provider says nothing; China, local and unknown do. */
export function regionWorthSaying(region: Region | "" | undefined): boolean {
  return region !== "global";
}

/** "data: CN" — where the provider keeps what is sent to it; "region unknown" for an address that does not say. */
export function RegionBadge({ region, testid = "data-residency" }: { region: Region | "" | undefined; testid?: string }) {
  const color = regionColor(region);
  return (
    <span data-testid={testid} title="where the provider keeps what this session sends it"
      style={{ fontFamily: SANS, fontSize: 12, color, border: `1px solid ${color}`, borderRadius: 4,
        padding: "0 5px", whiteSpace: "nowrap" }}>
      {region ? `data: ${REGION_WORDS[region]}` : "region unknown"}
    </span>
  );
}

export function usd(n: number): string {
  if (n > 0 && n < 0.01) return "<$0.01";
  return `$${n.toFixed(2)}`;
}

/** "$0.42", or "price unknown" when a model it used has no price in the catalog. */
export function costWords(cost: SpentCost | null | undefined): string {
  if (!cost) return "";
  return cost.usd === null ? "price unknown" : usd(cost.usd);
}

/** What each coding session cost, by its agent's session id (one query for every row). */
export function useSessionCosts(): Map<string, SpentCost> {
  const q = useQuery({ queryKey: ["model-costs"], queryFn: api.modelCosts, refetchInterval: 60_000, retry: false });
  return new Map((q.data?.sessions ?? []).filter((s) => s.session).map((s) => [s.session, s]));
}

/** Spend per provider, every coding session the plane priced. */
export function ProviderCosts() {
  const q = useQuery({ queryKey: ["model-costs"], queryFn: api.modelCosts, refetchInterval: 60_000, retry: false });
  const rows = q.data?.providers ?? [];
  if (!rows.length) return null;
  return (
    <div data-testid="provider-costs" style={{ border: `1px solid ${C.line}`, borderRadius: 12, padding: "8px 12px",
      marginTop: 12, fontFamily: SANS, fontSize: 13, color: C.mut }}>
      <div style={{ fontSize: 12, color: C.dim, marginBottom: 4 }}>COST BY PROVIDER</div>
      {rows.map((r) => (
        <div key={r.provider} data-testid="provider-cost" className="flex items-center gap-2 flex-wrap"
          style={{ padding: "3px 0" }}>
          <span style={{ color: C.text, minWidth: 90 }}>{r.name}</span>
          <RegionBadge region={r.region} testid="provider-cost-region" />
          <span>{r.sessions} session{r.sessions === 1 ? "" : "s"}</span>
          <span data-testid="provider-cost-usd" style={{ color: C.text }}>{usd(r.usd)}</span>
          {r.unpriced > 0 && <span style={{ color: C.amber }}>+ {r.unpriced} price unknown</span>}
        </div>
      ))}
    </div>
  );
}
