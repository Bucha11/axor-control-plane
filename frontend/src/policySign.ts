// A laptop connected with operator keys takes the team's rules, exceptions,
// trusted sources and team skills only from a policy an operator signed
// (axor_wrap.agents.signed.trusted_policy). So a change to them is signed in
// the same press when this browser can — an admin with an operator key here —
// and a save it cannot sign never says the laptops pick it up.
import { api } from "./api";
import * as opKey from "./opKey";
import { errorWords } from "./refusal";
import { controls, sendToLaptop } from "./pairedControl";
import { useRemote } from "./remoteStore";

/** Saved, but the signature after it was refused: what was saved stands. */
export class NotSigned extends Error {}

/** Whether a save's mutation changed what the plane holds: it went through,
 *  signed or not — a refused save (stale) changed nothing to read again. */
export const saved = (e: unknown) => !e || e instanceof NotSigned;

/** Sign the team's policy as it now stands, right after a save; whether it
 *  was signed. A signature refused after the save is said as such. */
export async function signAfterSave(admin: boolean): Promise<boolean> {
  // canSign() is sync: it knows the key once it was read from IndexedDB
  await opKey.load();
  if (!admin) return false;
  // a phone makes no operator key: the laptops it is paired with take the
  // policy from it, sealed — or a switch to "only record" saved here never
  // reached them, and they kept refusing
  if (!api.canSign()) return (await approveOnPairedLaptops()).length > 0;
  try {
    await api.signCodingPolicy();
  } catch (e) {
    throw new NotSigned(`saved, but not signed — laptops with operator keys keep the last signed policy: ${errorWords((e as Error).message)}`);
  }
  return true;
}

/** What a save that was not signed means, and how to sign the next one. */
export function unsignedWords(admin: boolean, phone = false): string {
  return "saved, not signed — sidecars without operator keys pick it up within a minute, but laptops "
    + "connected with operator keys keep refusing it until it is signed"
    + (!admin ? "; an owner or admin with an operator key signs it on Policy"
       : phone ? `; ${SIGN_ON_COMPUTER}`
       : "; make an operator key in this browser (Settings → workspace → operator keys) and every save signs it");
}

/** A phone makes no operator key (Settings says so): it is signed where one is. */
export const SIGN_ON_COMPUTER = "sign it on your computer: open Policy in the browser that holds your operator key";

export const SIGNED_WORDS = "saved — the laptops apply it within a minute";

/** The policy as it stands now, approved on every laptop this browser
 *  controls (its pairing is the trust there); the hosts that took it. */
export async function approveOnPairedLaptops(): Promise<string[]> {
  const { hosts, dev, keyed, revoked } = useRemote.getState();
  const mine = (hosts ?? []).filter((h) => controls(h, dev, keyed, revoked));
  if (!mine.length) return [];
  const { payload } = await api.codingPolicyDocument();
  const out = await Promise.allSettled(
    mine.map((h) => sendToLaptop(h.machine_id, { type: "policy_approve", payload })));
  return mine.filter((_, i) => out[i].status === "fulfilled").map((h) => h.host);
}
