// Signing out of this browser. The account leaves things on the device besides
// its session: a push subscription (the plane keeps sending to it), the remote
// sessions device key and pair keys (they read the laptop's sessions), and —
// for the app lock's way out — the operator key and the vault tokens. Every
// sign-out goes through here, so none of them is left behind by one path.
import { forgetDrafts } from "./draft";
import { logout } from "./identity";
import * as opKey from "./opKey";
import { disablePush, forgetPushLocal, pushLocal } from "./push";
import * as remoteCrypto from "./remoteCrypto";
import { resetRemote } from "./remoteStore";
import { useApp } from "./store";

/** This device's credentials for the account: push (unsubscribed here, and
 *  the device removed on the plane while the session can still ask), the
 *  `axor-push` entry, and the remote-session device key and pair keys. */
export async function forgetDeviceCredentials(): Promise<void> {
  if (pushLocal()) {
    try { await disablePush(); } catch { /* the plane refused: forgotten here all the same */ }
  }
  forgetPushLocal();
  if (remoteCrypto.supported()) await remoteCrypto.forgetAll();
  resetRemote();
  forgetDrafts();
}

/** Sign out: the device's credentials first (removing push needs the
 *  session), then the refresh token revoked and the session cleared. */
export async function signOut(): Promise<void> {
  await forgetDeviceCredentials();
  const st = useApp.getState();
  await logout(st.refreshToken);
  st.clearSession();
}

/** The app lock's way out: everything signOut removes, and the operator key
 *  and the vault tokens too — nothing on the device opens the account after. */
export async function wipeDevice(): Promise<void> {
  try { await opKey.forget(); } catch { /* no key, or no IndexedDB */ }
  const st = useApp.getState();
  st.setVaultSigningToken("");
  st.setVaultCredsToken("");
  await signOut();
}
