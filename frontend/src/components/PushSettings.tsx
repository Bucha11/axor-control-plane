// Web push on this device (docs/push-v0.1.md): the "Уведомления" block in
// Settings → this device, and the compact prompt in the Inbox. Every state is
// said as it is: a browser without push, an iPhone not on the home screen,
// notifications denied, a plane without the push routes (404).
import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Bell, Loader2 } from "lucide-react";
import { api } from "../api";
import type { PushTopic } from "../api";
import {
  ALL_TOPICS, PUSH_TOPICS, PushDenied, disablePush, enablePush, forgetPushLocal, healPush, isOldPlane,
  notificationPermission, pushSupport, setPushTopics, testPush, usePushLocal,
} from "../push";
import { errorWords } from "../refusal";
import { C, MONO, btn, SANS } from "../theme";

/** The plane's VAPID key; a 404 means the plane has no push yet. */
function usePushKey(enabled = true) {
  const q = useQuery({ queryKey: ["push-key"], queryFn: api.pushKey, retry: false, staleTime: Infinity, enabled });
  return { ...q, oldPlane: isOldPlane(q.error) };
}

function failure(e: unknown): string {
  if (e instanceof PushDenied) return "notifications are blocked — allow them for this site in the browser's settings";
  if (isOldPlane(e)) return "this plane cannot send push notifications yet — update the plane";
  return errorWords((e as Error)?.message ?? String(e));
}

const note: React.CSSProperties = { fontSize: 12, color: C.dim, lineHeight: 1.6 };
const warn: React.CSSProperties = { fontSize: 13, color: C.amber, lineHeight: 1.6, marginTop: 6 };

const DENIED_HOW = "Allow them for this site: on a computer — the icon left of the address → Notifications → Allow; "
  + "on Android — Settings → Apps → the browser → Notifications; on iPhone — Settings → Notifications → Axor. "
  + "Then reload the page.";

export function PushSettings() {
  const qc = useQueryClient();
  const support = pushSupport();
  const local = usePushLocal();
  const key = usePushKey(support === "ok");
  const [perm, setPerm] = useState(notificationPermission);
  const [busy, setBusy] = useState<null | "enable" | "topics" | "test" | "disable">(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [sent, setSent] = useState(false);

  // the plane drops a subscription its push service refused (404/410): if ours
  // is gone from the plane's list, it is made and registered again; only when
  // that cannot be done is it gone here too
  const devices = useQuery({ queryKey: ["push-devices"], queryFn: api.pushDevices, retry: false,
    enabled: support === "ok" && !!local });
  useEffect(() => {
    if (!local || !devices.data || devices.data.devices.some((d) => d.id === local.id)) return;
    void healPush(true).then((ok) => {
      if (!ok) forgetPushLocal();
      void qc.invalidateQueries({ queryKey: ["push-devices"] });
    });
  }, [local, devices.data, qc]);

  const run = async (what: NonNullable<typeof busy>, fn: () => Promise<unknown>) => {
    setBusy(what);
    setProblem(null);
    setSent(false);
    try {
      await fn();
      return true;
    } catch (e) {
      setProblem(failure(e));
      return false;
    } finally {
      setPerm(notificationPermission());
      setBusy(null);
      void qc.invalidateQueries({ queryKey: ["push-devices"] });
    }
  };

  const toggleTopic = (t: PushTopic) => {
    if (!local) return;
    const next = local.topics.includes(t) ? local.topics.filter((x) => x !== t) : ALL_TOPICS.filter((x) => x === t || local.topics.includes(x));
    void run("topics", () => setPushTopics(next));
  };

  return (
    <div data-testid="push-setting" style={{ fontFamily: SANS, fontSize: 14, marginTop: 14, paddingTop: 12,
      borderTop: `1px solid ${C.line}` }}>
      <div className="flex items-center gap-2" style={{ color: C.text, marginBottom: 4 }}>
        <Bell size={13} /> Notifications
        {local && <span data-testid="push-on" style={{ fontSize: 12, color: C.steel }}>on</span>}
      </div>
      <div style={note}>
        a notification comes when a session on the laptop waits for you or asks for permission, an agent's message
        waits to be let through, or something happens to a production agent. What is in the session, the laptop
        encrypts for this device: the plane and the browser's push service see only "something from the machine".
      </div>

      {support === "unsupported" && (
        <div data-testid="push-unsupported" style={warn}>
          this browser cannot do web push (no Push API or service worker) — open the console in Chrome, Edge,
          Firefox or Safari 16.4+
        </div>
      )}
      {support === "ios-install" && (
        <div data-testid="push-ios" style={warn}>
          on iPhone and iPad, Safari gives notifications only to an app added to the Home Screen (iOS 16.4+):
          Share → Add to Home Screen, open Axor from there and turn notifications on here
        </div>
      )}
      {support === "no-worker" && (
        <div data-testid="push-no-worker" style={warn}>
          this build has no service worker (dev server) — open the page with <span style={{ color: C.text }}>?sw=1</span>
        </div>
      )}
      {support === "ok" && key.oldPlane && (
        <div data-testid="push-old-plane" style={warn}>
          this plane cannot send push notifications yet (an older version) — they come once the plane is updated
        </div>
      )}
      {support === "ok" && perm === "denied" && (
        <div data-testid="push-denied" style={warn}>
          notifications are blocked for this site. {DENIED_HOW}
        </div>
      )}

      {support === "ok" && !key.oldPlane && !local && perm !== "denied" && (
        <button data-testid="push-enable" disabled={!!busy || key.isPending}
          onClick={() => void run("enable", () => enablePush())}
          style={{ ...btn({ color: C.steel }), marginTop: 8 }}>
          {busy === "enable" ? <Loader2 size={12} className="animate-spin" /> : <Bell size={12} />} Turn on notifications
        </button>
      )}

      {support === "ok" && local && (
        <div style={{ marginTop: 8 }}>
          {PUSH_TOPICS.map((t) => (
            <label key={t.id} className="flex items-start gap-2" style={{ cursor: busy ? "default" : "pointer", marginBottom: 6 }}>
              <input type="checkbox" data-testid={`push-topic-${t.id}`} checked={local.topics.includes(t.id)}
                disabled={!!busy} onChange={() => toggleTopic(t.id)} style={{ width: 16, height: 16, flexShrink: 0, marginTop: 1 }} />
              <span>
                <span style={{ color: C.text }}>{t.label}</span>
                <span style={{ display: "block", fontSize: 12, color: C.dim }}>{t.hint}</span>
              </span>
            </label>
          ))}
          <div className="flex items-center gap-2 flex-wrap" style={{ marginTop: 8 }}>
            <button data-testid="push-test" disabled={!!busy}
              onClick={() => void run("test", testPush).then((ok) => setSent(ok))} style={btn({ color: C.steel })}>
              {busy === "test" && <Loader2 size={12} className="animate-spin" />} Test
            </button>
            <button data-testid="push-disable" disabled={!!busy} onClick={() => void run("disable", disablePush)} style={btn()}>
              {busy === "disable" && <Loader2 size={12} className="animate-spin" />} Turn off
            </button>
            {busy === "topics" && <Loader2 size={12} className="animate-spin" style={{ color: C.dim }} />}
          </div>
          {sent && <div data-testid="push-test-sent" style={{ ...note, marginTop: 6 }}>sent — the notification should come in a few seconds</div>}
          <div style={{ ...note, marginTop: 6 }}>this device: {local.label}</div>
        </div>
      )}

      {problem && <div role="alert" data-testid="push-error" style={warn}>{problem}</div>}
    </div>
  );
}

/** The Inbox's one-line offer: shown only where push can work, the plane has
 *  it, and it is not on (or denied) yet. */
export function PushPrompt() {
  const support = pushSupport();
  const local = usePushLocal();
  const key = usePushKey(support === "ok" && !local);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  if (support !== "ok" || local || !key.isSuccess || notificationPermission() === "denied") {
    return problem ? <div role="alert" data-testid="push-prompt-error" style={{ ...warn, fontFamily: SANS }}>{problem}</div> : null;
  }
  return (
    <div data-testid="push-prompt" className="flex items-center gap-2 flex-wrap"
      style={{ fontFamily: SANS, fontSize: 13, color: C.mut, border: `1px solid ${C.line}`, borderRadius: 12,
        padding: "8px 10px", marginTop: 12 }}>
      <Bell size={13} style={{ color: C.steel }} />
      <span style={{ flex: 1, minWidth: 180 }}>know at once when something waits for you</span>
      <button data-testid="push-prompt-enable" disabled={busy} style={btn({ color: C.steel, padding: "3px 10px" })}
        onClick={() => {
          setBusy(true);
          setProblem(null);
          enablePush().catch((e) => setProblem(failure(e))).finally(() => setBusy(false));
        }}>
        {busy && <Loader2 size={12} className="animate-spin" />} Turn on notifications
      </button>
      {problem && <div role="alert" data-testid="push-prompt-error" style={{ ...warn, width: "100%", marginTop: 0 }}>{problem}</div>}
    </div>
  );
}
