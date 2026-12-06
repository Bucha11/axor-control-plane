"""Offline Ed25519 license verification (axor-packaging.md §4).

An Ed25519-signed license file — the same signature infrastructure the control
plane ships (protocol section 6). Offline-verifiable: no phone-home, no license
server, works air-gapped. For this audience, "our license check is the same
crypto that guards your command channel, and it never calls us" is itself a
selling point.

One license carries the whole ladder (axor-packaging.md §4): the workspace tier
(community | team | security | enterprise), the governed-node ceiling, and
whether a self-hosted runner is licensed.

**One ladder, not one ladder plus a module matrix.** Private Lab and Control
Plane used to be separately licensed flags on top of a tier, so a paid customer
could hold a workspace without production governance or the reverse. They are
one product on one ladder now: a rung that entitles the Lab entitles the
Control Plane, and the reverse. The `modules` field is gone rather than pinned
to `{true, true}` — a field that cannot vary decides nothing, and this one was
read as though it did.

Expiry degrades EE to read-only; it never disables safety features (Line 1). The canonical signed
payload is JCS-subset JSON, identical to plane commands, so one canonicalizer
covers both.
"""
from __future__ import annotations

import json
from dataclasses import dataclass

from axor_backend.signing import jcs_canonical

# Workspace tiers, ordered — a higher tier includes everything below it, and
# every rung covers the whole product. `enterprise` is here because
# axor-identity has always had it: a hosted organization on the top plan
# carried `tier: enterprise`, which this table did not know, so
# `tier_at_least("team")` read -1 and the most expensive customer failed the
# cheapest gate. Two services, one vocabulary.
#
# `coding` is the coding-agent plan (Claude Code / Codex through their hooks):
# it sits just above community — it pays for developer seats, not for the
# production runtime, so it unlocks nothing a `team` gate guards.
# `business` is the coding plan for a company: everything in `coding`, plus
# single sign-on, the audit trail's export and who-may — still coding agents
# only, so it unlocks nothing a `team` gate guards either.
_TIER_ORDER = {"community": 0, "coding": 1, "business": 2, "team": 3, "security": 4,
               "enterprise": 5}
TIERS = ("community", "coding", "business", "team", "security", "enterprise")

# The governed-node allowance each rung is SOLD with (Pricing.tsx). The ceiling
# is still a number inside each license — a rung can be sold with the fleet it
# was negotiated for — but the standard sale should not be retyped, and a Team
# license accidentally issued with 500 nodes should be visibly off-standard
# rather than merely unusual. `enterprise` is negotiated and has no standard.
TIER_NODE_CEILING: dict[str, int] = {"community": 1, "coding": 1, "business": 1, "team": 10,
                                     "security": 50}

# Developer seats each rung includes — the coding-agent meter (a developer is
# someone whose coding agents reported in the month). Only the free rung
# includes any: up to three, so a small team can try the team features before
# it pays.
#
# No paid rung includes seats, the production ones included. Seats are one
# product and governed nodes are another: a rung says how many nodes it covers
# and at what price, and whoever runs coding agents is a seat on top at the
# same Business price. Team used to include five, which made it $99 dearer
# than Business for any team of five and strictly better — so nobody would
# ever have bought Business.
TIER_DEVELOPER_SEATS: dict[str, int] = {"community": 3, "coding": 0, "business": 0, "team": 0,
                                        "security": 0}

# What the free rung LOCKS on the plane, beyond which a coding session is kept
# but not shown or operated until the workspace pays: up to three developers
# and one agent family (Claude Code or Codex — mixing them, say one writing and
# the other reviewing, is the paid part). The fourth developer is the paid
# trigger: a team past three is in serious use. Paid rungs lock nothing: past
# their included seats a developer is billed, not refused. Protection itself
# never looks at this — the hooks deny locally whatever the plan.
FREE_DEVELOPERS = 3
FREE_AGENT_FAMILIES = 1
# And one governed node — a production agent the plane operates. A second
# connects and stays protected (its calls are checked wherever it runs); the
# plane keeps its activity but takes no command for it until the workspace pays.
FREE_GOVERNED_NODES = 1
# And one team runner (routers/runners_api), on call to the workspace's admins:
# adding a second, or picking who answers a runner's asks, is on the paid
# rungs — where runners are included, any number of them, not billed per unit.
FREE_RUNNERS = 1


class LicenseError(Exception):
    """License missing, malformed, badly signed, or from an untrusted vendor key."""


@dataclass(frozen=True)
class License:
    organization: str
    workspace_tier: str  # community | coding | team | security | enterprise
    governed_node_ceiling: int
    expires_at: str  # ISO date; compared lexicographically against `today`
    self_hosted_runner: bool = False
    features: tuple[str, ...] = ()  # granular EE flags (e.g. sso, compliance_exports)

    # backward-compatible read aliases for the pre-ladder flat schema, so
    # existing readers (`lic.org`, `lic.tier`, …) keep working during the
    # pricing-page/entitlement normalization. The canonical names above are the
    # source of truth; these never appear in the signed payload.
    @property
    def org(self) -> str:
        return self.organization

    @property
    def tier(self) -> str:
        return self.workspace_tier

    @property
    def node_ceiling(self) -> int:
        return self.governed_node_ceiling

    @property
    def expiry(self) -> str:
        return self.expires_at

    def is_expired(self, today: str) -> bool:
        return today > self.expires_at

    def tier_at_least(self, tier: str) -> bool:
        """Whether the workspace tier is at least `tier` (community < team <
        security < enterprise) — the whole entitlement gate. A rung entitles
        the Lab and the Control Plane alike."""
        return _TIER_ORDER.get(self.workspace_tier, -1) >= _TIER_ORDER.get(tier, 99)

    def allows_nodes(self, count: int) -> bool:
        return count <= self.governed_node_ceiling

    def enables(self, feature: str, today: str) -> bool:
        """A granular feature is enabled only under a non-expired license that
        lists it. After expiry EE goes read-only: no feature enables (but safety
        is untouched — safety never checks a license)."""
        return feature in self.features and not self.is_expired(today)


def _license_payload(lic: dict) -> bytes:
    return jcs_canonical({
        "organization": lic["organization"],
        "workspace_tier": lic["workspace_tier"],
        "governed_node_ceiling": lic["governed_node_ceiling"],
        "self_hosted_runner": bool(lic.get("self_hosted_runner", False)),
        "expires_at": lic["expires_at"],
        "features": lic.get("features", []),
    })


def verify_license(license_json: str, vendor_pubkey_hex: str) -> License:
    """Parse and verify a license file against the vendor's Ed25519 public key.

    Raises LicenseError on any failure. Uses the same PyNaCl Ed25519 the plane
    service verifies commands with (protocol section 6) — one crypto stack. The
    vendor public key is compiled into the distribution (or operator-pinned); a
    license the vendor did not sign is rejected.
    """
    from nacl.exceptions import BadSignatureError
    from nacl.signing import VerifyKey

    try:
        data = json.loads(license_json)
    except json.JSONDecodeError as exc:
        # said as a person reads it: the parser's own words ("Expecting value:
        # line 1 column 1 (char 0)") reached the Settings page (QA-018)
        raise LicenseError("malformed license: this is not a license file — paste the JSON "
                           "you were sent, as it is") from exc
    if not isinstance(data, dict) or not isinstance(data.get("license"), dict) \
            or not isinstance(data.get("sig"), str):
        raise LicenseError("malformed license: the file has no license or no signature")
    sig_hex, lic = data["sig"], data["license"]
    try:
        message = _license_payload(lic)
    except (KeyError, TypeError) as exc:
        # a field the license must carry: named as missing, not as a missing
        # signature (QA-320)
        missing = exc.args[0] if isinstance(exc, KeyError) and exc.args else None
        raise LicenseError(
            f"malformed license: the license has no {missing!r} field" if missing
            else "malformed license: a field is of the wrong kind") from exc

    try:
        VerifyKey(bytes.fromhex(vendor_pubkey_hex)).verify(
            message, bytes.fromhex(sig_hex)
        )
    except (BadSignatureError, ValueError) as exc:
        raise LicenseError("license signature invalid (not signed by the vendor)") from exc

    try:
        return License(
            organization=str(lic["organization"]),
            workspace_tier=str(lic["workspace_tier"]),
            governed_node_ceiling=int(lic["governed_node_ceiling"]),
            expires_at=str(lic["expires_at"]),
            self_hosted_runner=bool(lic.get("self_hosted_runner", False)),
            features=tuple(lic.get("features", ())),
        )
    except (KeyError, TypeError, ValueError) as exc:
        raise LicenseError("malformed license: a field is missing or of the wrong kind "
                           f"({exc!s})") from exc


def sign_license(lic: dict, vendor_privkey_hex: str) -> str:
    """Vendor-side helper (kept here so the test vector is reproducible): sign a
    license dict, return the license-file JSON {license, sig}."""
    from nacl.signing import SigningKey

    key = SigningKey(bytes.fromhex(vendor_privkey_hex))
    sig = key.sign(_license_payload(lic)).signature.hex()
    return json.dumps({"license": lic, "sig": sig}, sort_keys=True)
