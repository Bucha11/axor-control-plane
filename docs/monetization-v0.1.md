# Axor Control Plane — Monetization (v0.1): Open Core + Enterprise License

> Canonical packaging, tiers, and prices are defined in **axor-packaging.md** (in the axor-lab repo, `docs/spec-v0.3/`). If this document conflicts with it, axor-packaging.md wins. This doc is the open-core reasoning; packaging is the price list.

Model: everything an individual needs is open source; organizations pay for a license that unlocks organizational features — on our hosting or theirs. Payment is for the license, support, and compliance surface, never for hosting per se and never for safety.

---

## 1. The two lines that define everything

**Line 1 — ethical (what is never paid):** anything that makes an agent *safer* is free forever. Fail-closed defaults, all gates, e2e command signatures, single-operator attestation, fault scenarios, EvidenceCase capture, replay. A security product that ransoms safety features loses the community whose trust the paper is meant to buy. This line is permanent and public.

**Line 2 — commercial (what is paid):** anything whose value appears only when *an organization* uses the product. Multiple operators, fleets of agents, proof for auditors, integration with corporate identity. Rule of thumb: if the feature answers "how do WE run this," it's paid; if it answers "is MY agent safe," it's free.

The spec already drilled the holes on this line: §9 deferred "team features, SSO, history → monetization layer"; decision #8 left the multi-operator attestation policy as a hook; decision #11 put corpus quotas on hosted. Nothing needs re-architecting.

## 2. Feature split (mapped to spec)

| Capability | Free (OSS) | Paid |
|---|---|---|
| Proxy, fault injection, Eval receipts (§4–8) | ✅ all | — |
| Replay + counterfactuals (§13) | ✅ | — |
| Config Builder incl. code-in-wrapped-out (§11) | ✅ | — |
| Plane service: pause/stop/replan/inject, single operator (§12) | ✅ | — |
| Attestation, single-operator + reason (#8) | ✅ | multi-operator policy (require N confirmations), org keysets |
| Regression corpus (#11) | ✅ local, unlimited | hosted quota lift; **scheduled corpus CI + history** |
| Notifications (§16) | ✅ webhook | routing rules, per-team channels |
| EvidenceCase export (§8.3) | ✅ PDF/link | **compliance report generator** (period reports: interventions, attestations w/ reasons, denial stats — audit-ready) |
| Topology (§12.1) | ✅ per connection | **fleet view**: all agents across teams, cross-connection search |
| Identity | accounts, GitHub/Google sign-in, roles (viewer/member/admin/owner) | **Team:** SSO (OIDC, SAML 2.0) enforceable per domain, SCIM 2.0 with groups → roles, per-capability permissions (who may) |
| Retention | local files, yours | **Team:** full audit trail of controls with CSV/JSON export, per-workspace retention, monthly report · **Enterprise:** legal hold |
| Vault (§14.2) | ✅ mechanism + sink-side injection + attested dispense + envelope mode | fleet key management, rotation policies at scale, a real secret store underneath (decision #13) |
| Support | community | SLA, private channel, upgrade assistance |

Two deliberately strong paid anchors: **compliance reports** (EvidenceCase + append-only attestation log + signed operator actions are audit artifacts already — the generator is cheap to build, priced on value to the buyer, EU-AI-Act-shaped demand) and **fleet view** (the moment a company runs 20+ governed agents, the free per-connection topology stops scaling organizationally — natural, non-artificial ceiling).

## 3. Licensing structure

- **Ecosystem packages** (axor-core, axor-eval, axor-probe, axor-sentinel) and the kernel: **Apache-2.0**, unconditionally. These underpin the paper; any license cleverness here costs academic credibility.
- **Platform repo:** Apache-2.0 with an `/ee` directory under a commercial license (GitLab pattern). EE code is source-visible (security buyers audit everything) but not free to use in production. Alternative considered — FSL/BSL on the whole plane service — rejected: it taints the "advisory overlay, self-hostable" trust story and complicates the paper's artifact release.
- **Cloud-provider strip-mining risk** (AWS hosting your OSS): real for Grafana-scale, negligible here for years. Revisit only on evidence; don't pre-pay for it with a worse license today.

## 4. License mechanics for paid self-hosted

- **Ed25519-signed license file** — the same signature infrastructure the control plane already ships (protocol §6). Offline-verifiable: no phone-home, no license server, works air-gapped. For this audience, "our license check is the same crypto that guards your command channel, and it never calls us" is itself a selling point.
- License encodes: org, tier, node ceiling, expiry. EE features check it at startup; expiry degrades gracefully to read-only EE (never disables safety features — Line 1).
- Optional, off-by-default usage telemetry. Security buyers assume phone-home; being provably free of it differentiates.

## 5. Tiers & pricing

### The plans (2026-12)

The source of truth is `ee/pricing.py` (the price) and `ee/license.py` (what
each plan includes); the pricing page and its calculator read the same numbers.

| Plan | Price | What it is |
|---|---|---|
| **Free** (`community`) | $0 | up to 3 developers with one agent family, 1 production agent operated, 1 team runner on call to the admins; swarms and factories; all safety; runs kept 7 days |
| **Team** (`team`) | **$30 a month per developer whose agents ran, and $30 per production agent** (the month's peak) | everything: agent families together, any number of runners with picked on-call, one policy, team memory, SSO (OIDC, SAML), SCIM, who may, the full audit trail with export and retention, scheduled regression CI, alert routing, attestations; runs kept 90 days |
| **Enterprise** (`enterprise`) | by contract, from ~$30k / yr | Team + the compliance pack, legal hold, retention of choice, negotiated terms |

**One price, no base, nothing included.** A developer and a production agent
cost the same, from the first one, so anyone can work the bill out in their
head: 5 developers $150, 10 and 3 agents $390, 50 production agents $1,500.
There were five paid plans before, split by who governs what (Coding, Business,
Team, Security): a buyer had to know which kind of agent they had, how many and
whether they would want SSO before seeing a number. The product is one layer
under all of a team's agents, so the price is one too. Those plans' licenses
still verify, and read as Team (`ee/license.py` `canonical_tier`).

**What is not counted.** People who only watch or approve. An agent inside a
tree, a swarm or a factory: the developer who started it is. Runners. Sessions,
repositories, caught cases (charging per case would tax the product working).

**Why Free ends where it does.** A fourth developer, a second agent family, a
second production agent, a second runner — each is a team relying on it daily,
none is a safety feature. Past them agents stay protected and stop being
operated from the plane.

**What Enterprise actually gates.** The air-gapped bundle ships on every
plan — gating a deployment shape would be gating safety, and anyone can
rebuild the images from the source anyway. What it gates instead is the
evidence work a regulated company needs and nobody else asks for: the
**compliance pack** (any period of the whole governed surface as one
document, mapped to what each line answers, with a digest over the body and,
on request, a signature from a key under the customer's own custody) and the
**legal hold** (while one is on, the workspace's own retention stops pruning
— a retention policy that quietly deletes evidence during a dispute is worse
than none). Both are reporting and custody, never a gate, a taint decision or
a fail-closed default: Line 1 holds.

## 6. Motion (solo-founder realistic)

1. **Now → paper:** everything free; revenue via 3–5 paid design partnerships (implementation + config authoring + a red-team pass using the product). Buys runway, feedback, logos. The paper is the lead-gen into exactly the security orgs that become Enterprise buyers.
2. **First 10 external proxy users:** stand up Team tier (hosted convenience + license). Pricing page exists from day one even while everything is free — anchoring, and it signals the project intends to survive, which enterprises require before adopting.
3. **First compliance question from a prospect** (it arrives earlier than expected): build the report generator into Enterprise, close the design partners into contracts.

## 7. Risks, named

- **Feature-line pressure:** every new feature triggers a free-or-paid fight with yourself. Mitigation: Lines 1–2 are written down (this doc); a feature that doesn't clearly answer "how do WE run this" defaults to free.
- **Open-core resentment:** some community friction is inherent. Mitigation: Line 1's absolutism, EE source visibility, research carve-out.
- **Solo enterprise sales:** the real bottleneck — cycles are long and meetings are many. Mitigation: design-partner motion first (they pre-commit), paper-driven inbound, and pricing that doesn't require procurement below Enterprise (Team tier is credit-card).
- **Conflict with §7 neutrality:** the academic artifact must not read as an ad. Mitigation: research carve-out + the artifact ships from the Apache-2.0 ecosystem packages, not the platform.


---

## 8. Implementation status (2026-07-05)

The license mechanics of section 4 are implemented in `packages/axor-backend/`:
`axor_backend.ee.license` (Ed25519-signed license files, offline-verifiable via
the same PyNaCl stack the plane commands use — no phone-home), and the `/ee`
subtree marks the source-visible commercial boundary. Endpoint:
`POST /v1/license/verify`. Line 1 is enforced structurally: nothing under `ee/`
touches a gate, a taint decision, or a fail-closed default, and expiry degrades
EE to read-only rather than disabling any safety feature.
