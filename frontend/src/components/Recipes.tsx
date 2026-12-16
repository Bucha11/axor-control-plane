/** Recipes: the team's ways to run a tree — built in, or saved here — each
 *  with its steps, to change, copy or drop. Nothing runs here: a recipe is
 *  picked in New session, the one place a run starts. */
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronLeft } from "lucide-react";
import { api, type TreeRecipe } from "../api";
import { accountsOf } from "../accounts";
import { navigate } from "../router";
import { isGuestToken, useApp } from "../store";
import { C, btn, btnPrimary, SANS } from "../theme";
import { useScopes } from "../team";
import { AGENT_LABEL } from "../agentModels";
import RoleNote from "./RoleNote";
import Busy from "./Busy";
import { useMachinePick } from "./MachinePicker";
import { DescribeRecipe, NodeEditor, PRESET, fromNodes, input, problems, small, toSpec, type Row } from "./TreeBuilder";

const NEW = "\u0000new";

/** A recipe's steps in a line: "plan · Claude Code → build ×3 · Codex". */
function steps(r: TreeRecipe): string {
  return Object.entries(r.nodes).map(([name, n]) =>
    `${name}${(n.count ?? 1) > 1 ? ` ×${n.count}` : ""} · ${AGENT_LABEL[n.agent as keyof typeof AGENT_LABEL] ?? n.agent}`)
    .join(" → ");
}

/** ``back``: its own way back to New session (a phone's header has one). */
export default function Recipes({ back = true }: { back?: boolean }) {
  const qc = useQueryClient();
  const guest = isGuestToken(useApp((s) => s.apiToken));
  const scopes = useScopes();
  const mayEdit = !scopes || scopes.length === 0 || scopes.includes("operate");
  const q = useQuery({ queryKey: ["tree-recipes"], queryFn: api.treeRecipes, enabled: !guest });
  const list = q.data?.recipes ?? [];
  const machine = useMachinePick("tree_run").machine;
  // one recipe open at a time: its steps as rows, and the name it is saved under
  const [open, setOpen] = useState<string | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [name, setName] = useState("");
  const openOne = (id: string, from: Row[], as: string) => {
    if (open === id) { setOpen(null); return; }
    setOpen(id); setRows(from.map((r) => ({ ...r, after: [...r.after] }))); setName(as);
  };
  const done = async () => { await qc.invalidateQueries({ queryKey: ["tree-recipes"] }); setOpen(null); };
  const save = useMutation({ mutationFn: () => api.saveTreeRecipe(name.trim(), toSpec("t", rows).nodes), onSuccess: done });
  const drop = useMutation({ mutationFn: (id: string) => api.deleteTreeRecipe(id), onSuccess: done });
  const wrong = problems("t", rows);
  // the free plan runs one agent family per tree: a recipe of two is saved, and runs on the paid plan
  const oneFamily = !!q.data && !q.data.mixed_ok;
  const mixedRows = new Set(rows.map((r) => r.agent)).size > 1;
  const builtinName = list.some((r) => r.builtin && r.name.toLowerCase() === name.trim().toLowerCase());

  const editor = (r?: TreeRecipe) => (
    <div data-testid="recipe-editor" style={{ marginTop: 12, borderTop: `1px solid ${C.line}`, paddingTop: 12 }}>
      {!r && <DescribeRecipe machine={machine} onDraft={(d) => { setRows(fromNodes(d.nodes)); setName(d.name); }} />}
      <NodeEditor rows={rows} setRows={(f) => setRows((rs) => f(rs))}
        providers={accountsOf(machine, "claude-code", true).filter((a) => a.provider)} />
      {oneFamily && mixedRows && (
        <div data-testid="recipe-paid-mix" style={{ fontFamily: SANS, fontSize: 12.5, color: C.amber, marginTop: 10 }}>
          Two agent families in one recipe run on the paid plan only — on yours, keep every step on one agent.
        </div>
      )}
      {wrong.length > 0 && (
        <div data-testid="recipe-problems" style={{ fontFamily: SANS, fontSize: 12.5, color: C.amber, marginTop: 10 }}>
          {wrong.join(" · ")}</div>
      )}
      <div className="flex items-center gap-2 flex-wrap" style={{ marginTop: 10 }}>
        <input data-testid="recipe-name" value={name} aria-label="recipe name" maxLength={60}
          placeholder={r?.builtin ? "a name for your copy" : "name it for your team"}
          onChange={(e) => setName(e.target.value)} style={{ ...input, width: 220 }} />
        <button data-testid="recipe-save" disabled={!name.trim() || builtinName || wrong.length > 0 || save.isPending}
          onClick={() => save.mutate()}
          style={btnPrimary({ padding: "6px 14px", opacity: !name.trim() || builtinName || wrong.length > 0 ? 0.5 : 1 })}>
          <Busy on={save.isPending} />
          {r && !r.builtin && name.trim().toLowerCase() === r.name.toLowerCase() ? "Save changes" : "Save as a team recipe"}
        </button>
        {r && !r.builtin && (
          <button data-testid="recipe-delete" disabled={drop.isPending} onClick={() => drop.mutate(r.id)}
            style={btn({ fontSize: 12.5, padding: "5px 12px", color: C.red })}>
            <Busy on={drop.isPending} /> delete
          </button>
        )}
      </div>
      {builtinName && <div style={{ ...small, marginTop: 6 }}>a built-in recipe has that name — pick another</div>}
      {(save.isError || drop.isError) && (
        <div data-testid="recipe-error" style={{ fontFamily: SANS, fontSize: 12.5, color: C.red, marginTop: 6 }}>
          {((save.error ?? drop.error) as Error).message}</div>
      )}
    </div>
  );

  return (
    <div data-testid="recipes" style={{ padding: "4px 2px 24px" }}>
      {back && (
        <button data-testid="recipes-back" onClick={() => navigate("sessions/new")}
          className="flex items-center gap-1" style={{ background: "none", border: "none", padding: 0, marginBottom: 10,
            cursor: "pointer", fontFamily: SANS, fontSize: 14, color: C.steel }}>
          <ChevronLeft size={16} /> New session
        </button>
      )}
      <div style={{ fontFamily: SANS, fontSize: 20, fontWeight: 700, color: C.text, margin: "0 0 4px" }}>Recipes</div>
      <div style={{ fontFamily: SANS, fontSize: 13.5, color: C.mut, lineHeight: 1.6, marginBottom: 14 }}>
        A recipe is the agents that work on a task, in turn. Pick one in New session; change or add them here.
      </div>
      {!mayEdit && <RoleNote need="operate" what="change recipes" testid="recipes-viewer" />}
      {q.isPending && !guest && <div style={small}><Busy on /> loading recipes…</div>}
      {q.isError && <div style={{ ...small, color: C.red }}>{(q.error as Error).message}</div>}
      <div className="flex flex-col gap-2">
        {list.map((r) => (
          <div key={r.id} data-testid={`recipe-${r.id}`}
            style={{ border: `1px solid ${open === r.id ? C.accent : C.line}`, borderRadius: 14, background: C.panel, padding: "12px 14px" }}>
            <button data-testid={`recipe-open-${r.id}`} aria-expanded={open === r.id} disabled={!mayEdit}
              onClick={() => openOne(r.id, fromNodes(r.nodes), r.builtin ? "" : r.name)}
              style={{ background: "none", border: "none", padding: 0, cursor: mayEdit ? "pointer" : "default",
                textAlign: "left", width: "100%" }}>
              <div className="cap-first" style={{ fontFamily: SANS, fontSize: 15, fontWeight: 600, color: C.text }}>
                {r.name}
                <span style={{ fontWeight: 400, fontSize: 12.5, color: C.dim }}>
                  {r.builtin ? " · built in" : r.by ? ` · saved by ${r.by}` : " · your team's"}
                  {oneFamily && r.mixed && <span data-testid={`recipe-paid-${r.id}`}> · paid plan</span>}</span>
              </div>
              {r.about && <div style={{ fontFamily: SANS, fontSize: 13, color: C.mut, marginTop: 2 }}>{r.about}</div>}
              <div data-testid={`recipe-steps-${r.id}`} style={{ ...small, marginTop: 4, overflowWrap: "anywhere" }}>{steps(r)}</div>
            </button>
            {open === r.id && (
              <>
                {r.builtin && <div style={{ ...small, marginTop: 8 }}>built in: change the steps, then save them as your team's copy</div>}
                {editor(r)}
              </>
            )}
          </div>
        ))}
      </div>
      {mayEdit && !guest && (
        <div style={{ marginTop: 12, border: open === NEW ? `1px solid ${C.accent}` : "none", borderRadius: 14,
          padding: open === NEW ? "12px 14px" : 0, background: open === NEW ? C.panel : "none" }}>
          <button data-testid="recipe-new" aria-expanded={open === NEW} onClick={() => openOne(NEW, PRESET, "")}
            style={btn({ padding: "7px 14px" })}>New recipe</button>
          {open === NEW && editor()}
        </div>
      )}
    </div>
  );
}
