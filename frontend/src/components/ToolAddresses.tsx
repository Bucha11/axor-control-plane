// A tool's new address waits here for an operator's signature. The proxy
// takes its rules from the plane live, but where it sends a tool's calls only
// from the first policy it read — or once an operator signs the new address
// (a `tool_addr:<tool>` command, checked by the proxy against its own
// operator keys, like an MCP approval). Signed by this browser's key only.
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../api";
import * as opKey from "../opKey";
import { errorWords } from "../refusal";
import MakeKeyAndSend, { needsKey } from "./MakeKeyAndSend";
import { useOnPhone } from "./SetupOnLaptop";
import { useHasScope } from "../team";
import { C, MONO, btn, SANS } from "../theme";
import RoleNote from "./RoleNote";
import { wrapAnywhere } from "./GuardOnboarding";

type Held = { node_id: string; tool: string; url: string; version: number };

function Row({ h }: { h: Held }) {
  const qc = useQueryClient();
  const [note, setNote] = useState<{ ok: boolean; words: string } | null>(null);
  const onPhone = useOnPhone();
  // a key this workspace does not hold (another account's, revoked) does not sign
  const ops = useQuery({ queryKey: ["operators"], queryFn: api.operators, retry: false });
  const approve = useMutation({
    mutationFn: async () => {
      if (ops.data) opKey.knownHere(ops.data.operators);
      if (!(await opKey.load()) || !opKey.ready()) return false;
      await api.command(h.node_id, h.version + 1, { [`tool_addr:${h.tool}`]: { url: h.url } });
      return true;
    },
    onSuccess: (signed) => {
      setNote(signed
        ? { ok: true, words: "signed — the proxy takes it at its next look" }
        : { ok: false, words: "this browser has no operator key of this workspace to sign with" });
      if (signed) void qc.invalidateQueries({ queryKey: ["tool-addresses"] });
    },
    onError: (e) => setNote({ ok: false, words: errorWords((e as Error).message) }),
  });
  return (
    <div data-testid={`tool-address-${h.tool}`} className="px-3 py-2"
      style={{ borderTop: `1px solid ${C.line}`, fontFamily: SANS, fontSize: 13, color: C.mut, ...wrapAnywhere }}>
      a new address for <span style={{ color: C.text }}>{h.tool}</span> waits for an operator's signature
      — <span style={{ color: C.text }}>{h.url}</span> on {h.node_id}
      <button data-testid={`tool-address-approve-${h.tool}`} disabled={approve.isPending}
        onClick={() => approve.mutate()}
        style={btn({ color: C.text, borderColor: C.amber, fontSize: 12.5, padding: "3px 10px", marginLeft: 10 })}>
        Sign and approve
      </button>
      {note && <div style={{ color: note.ok ? C.green : C.amber, marginTop: 4 }}>{note.words}</div>}
      {!onPhone && (approve.data === false || needsKey(approve.error)) && (
        <div><MakeKeyAndSend what="" label="make this browser's operator key and approve"
          send={() => approve.mutate()} /></div>
      )}
    </div>
  );
}

export function ToolAddresses() {
  const q = useQuery({ queryKey: ["tool-addresses"], queryFn: api.toolAddressesHeld, refetchInterval: 15_000 });
  const mayDecide = useHasScope()("operate");
  const held = q.data?.held ?? [];
  if (held.length === 0) return null;
  return (
    <div data-testid="tool-addresses" className="mb-5" style={{ border: `1px solid ${C.amber}`, borderRadius: 12 }}>
      <div className="px-3 py-2" style={{ fontFamily: SANS, fontSize: 12.5, color: C.dim }}>
        the proxy keeps sending these tools' calls to the address it had until an operator signs the new one
      </div>
      {mayDecide
        ? held.map((h) => <Row key={`${h.node_id}/${h.tool}`} h={h} />)
        : <div className="px-3 pb-2"><RoleNote need="operate" what="approve a tool's new address" testid="tool-address-viewer" /></div>}
    </div>
  );
}
