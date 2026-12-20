/** Share one session from its ⋯: pick who to invite, start pairing on it, and
 *  land on the pair (where its invitation link is). The Pair page's list is for
 *  starting one on any session; this is the one at hand. */
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../api";
import { navigate } from "../router";
import { errorWords } from "../refusal";
import { useApp } from "../store";
import { C, btn, SANS } from "../theme";
import Busy from "./Busy";

export default function ShareSession({ nodeId, title, onClose }: {
  nodeId: string; title: string; onClose: () => void;
}) {
  const qc = useQueryClient();
  const email = useApp((s) => s.identityEmail);
  const me = useQuery({ queryKey: ["identity-me"], queryFn: api.identityMe, enabled: !!email, retry: false });
  const org = me.data?.active_org ?? "";
  const members = useQuery({ queryKey: ["org-members", org], queryFn: () => api.orgMembers(org),
                             enabled: !!org, retry: false, staleTime: 60_000 });
  const teammates = (members.data?.members ?? []).map((m) => m.email)
    .filter((e) => e.toLowerCase() !== (email || "").toLowerCase());
  const [invite, setInvite] = useState<Set<string>>(new Set());
  const [outside, setOutside] = useState(false);
  const open = useMutation({
    mutationFn: () => api.openPair(nodeId, outside, [...invite]),
    onSuccess: (r) => { void qc.invalidateQueries({ queryKey: ["pairs"] }); onClose(); navigate(`pair/${r.token}`); },
  });
  return (
    <div onClick={onClose} className="ask-overlay"
      style={{ position: "fixed", inset: 0, background: "var(--axor-overlay)", zIndex: 200,
        display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
      <div role="dialog" aria-modal="true" aria-label="share the session" data-testid="share-session" className="ask-sheet"
        onClick={(e) => e.stopPropagation()}
        style={{ background: C.panel, border: `1px solid ${C.line}`, borderRadius: 12, padding: 18, fontFamily: SANS,
          display: "flex", flexDirection: "column", gap: 12, width: 440, maxWidth: "100%" }}>
        <div style={{ fontSize: 16, fontWeight: 650, color: C.text }}>Share “{title}”</div>
        <div style={{ fontSize: 13, color: C.mut, lineHeight: 1.5 }}>
          Whoever you let in watches its steps live and can leave the agent a note. You keep the agent.
        </div>
        {teammates.length > 0 && (
          <div className="flex items-center gap-2 flex-wrap" data-testid="share-invite" style={{ fontSize: 13, color: C.mut }}>
            <span>invite</span>
            {teammates.map((t) => {
              const on = invite.has(t);
              return (
                <button key={t} aria-pressed={on}
                  onClick={() => setInvite((cur) => { const n = new Set(cur); if (on) n.delete(t); else n.add(t); return n; })}
                  style={{ ...btn({ fontSize: 13, padding: "3px 10px" }), color: on ? C.steel : C.mut,
                    borderColor: on ? C.steel : C.line }}>{t}</button>
              );
            })}
          </div>
        )}
        <label className="flex items-start gap-2" style={{ fontSize: 13, color: C.mut, lineHeight: 1.5, cursor: "pointer" }}>
          <input type="checkbox" checked={outside} onChange={(e) => setOutside(e.target.checked)}
            data-testid="share-outside" style={{ marginTop: 3 }} />
          <span>people from outside the team can join with the link too — at most three. <span style={{ color: C.dim }}>Paid plan.</span></span>
        </label>
        <div style={{ fontSize: 13, color: C.dim }}>
          {invite.size ? "They are told; anyone else needs the link." : "Next: copy its link and send it."}
        </div>
        {open.error && (
          <div data-testid="share-error" style={{ fontSize: 13, color: C.red, lineHeight: 1.5 }}>
            {errorWords(open.error.message)}
          </div>
        )}
        <div className="ask-actions flex items-center gap-2">
          <button data-testid="share-start" disabled={open.isPending} onClick={() => open.mutate()}
            style={btn({ color: C.steel, borderColor: C.steel, fontSize: 13, padding: "5px 14px" })}>
            <Busy on={open.isPending} /> {invite.size ? `Start pairing · invite ${invite.size}` : "Start pairing"}
          </button>
          <button onClick={onClose} style={btn({ color: C.dim, fontSize: 12, padding: "5px 10px" })}>cancel</button>
        </div>
      </div>
    </div>
  );
}
