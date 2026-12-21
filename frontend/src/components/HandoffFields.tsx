import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../api";
import { errorWords } from "../refusal";
import { C, SANS, btn } from "../theme";
import Busy from "./Busy";

// the field names whose values never leave production (backend pii.py): the
// defaults always, and the team's own
export default function HandoffFields() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["handoff-fields"], queryFn: api.handoffFields });
  const [text, setText] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: (fields: string[]) => api.setHandoffFields(fields),
    onSuccess: () => { setText(null); void qc.invalidateQueries({ queryKey: ["handoff-fields"] }); },
  });
  if (!q.data) return null;
  const value = text ?? q.data.fields.join(", ");
  const fields = value.split(/[,\s]+/).map((f) => f.trim()).filter(Boolean);
  return (
    <div data-testid="handoff-fields">
      <div style={{ fontFamily: SANS, fontSize: 13, color: C.mut, lineHeight: 1.5 }}>
        emails, phones, cards, IBANs, IPs, tokens and keys are taken out wherever they are, and the value of
        any of these fields: {q.data.defaults.join(", ")}. Add your own — a customer reference, a free-text note.
        Check your logs first: <code>python -m axor_wrap.pii logs/*.jsonl</code> shows what would be left.
      </div>
      <div className="flex gap-2" style={{ marginTop: 8 }}>
        <input value={value} onChange={(e) => setText(e.target.value)} placeholder="customer_ref, order_note"
          style={{ flex: 1, fontFamily: SANS, fontSize: 14, background: C.bg, color: C.text, border: `1px solid ${C.line}`, borderRadius: 10, padding: "5px 8px" }} />
        <button disabled={text === null || save.isPending} style={btn()} onClick={() => save.mutate(fields)}><Busy on={save.isPending} /> save</button>
      </div>
      {save.isError && <div role="alert" style={{ color: C.red, fontFamily: SANS, fontSize: 13, marginTop: 6 }}>
        {errorWords((save.error as Error).message)}</div>}
    </div>
  );
}
