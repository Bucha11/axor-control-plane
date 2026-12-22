// What a workspace pays a month: one price, for each developer whose agents ran
// and for each production agent. The same numbers as the backend's rate card
// (ee/pricing.py: UNIT_PRICE; ee/license.py: TIER_DEVELOPER_SEATS,
// TIER_NODE_CEILING): change one, change the other (tests/test_org_features.py
// reads this file; tests/test_billing_tab.py and e2e/pricing.spec.ts check the
// same cases).

export const UNIT_PRICE = 30;
export const FREE = { developers: 3, agents: 1 };

export const TIER_NAME: Record<string, string> = {
  community: "Free", team: "Team", enterprise: "Enterprise",
};

const count = (n: number) => Math.max(0, Math.floor(n));

/** The free plan takes a team of this size — while it runs one agent family. */
export function fitsFree(developers: number, agents: number): boolean {
  return count(developers) <= FREE.developers && count(agents) <= FREE.agents;
}

/** What Team comes to, line by line. */
export function teamQuote(developers: number, agents: number): { total: number; lines: { text: string; amount: number }[] } {
  const line = (n: number, what: string) => ({ text: `${n} ${what}${n === 1 ? "" : "s"} × $${UNIT_PRICE}`, amount: n * UNIT_PRICE });
  const lines = [line(count(developers), "developer"), line(count(agents), "production agent")].filter((l) => l.amount);
  return { total: lines.reduce((sum, l) => sum + l.amount, 0), lines };
}
