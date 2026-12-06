// Settings → machines: each of your laptops' agent accounts (its Claude Code
// config folders, its Codex homes — found by axor-wrap, never typed here), what
// they are called, their colour, which one a new session starts with, and the
// folders that start theirs with another. New session preselects from this;
// the session list wears the colours. Folders are picked from those the laptop
// reported (its repositories, the folders its sessions ran in) and the folders
// above them, so "C:\work" covers everything in it.
import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, X } from "lucide-react";
import { api, type Machine, type MachineAccountSettings, type RemoteAgent } from "../api";
import { ACCOUNT_COLORS, accountsOf, defaultAccount, folderChoices, folderKey, knownFolders } from "../accounts";
import { useRemote } from "../remoteStore";
import ProviderAccounts from "./ProviderAccounts";
import { errorWords } from "../refusal";
import { C, MONO, btn } from "../theme";

const AGENT_WORDS: Record<RemoteAgent, string> = { "claude-code": "CLAUDE CODE", codex: "CODEX", "qwen-code": "QWEN CODE" };

export default function MachineAccounts() {
  const q = useQuery({
    queryKey: ["machines"], queryFn: api.machines,
    // a provider account waiting for the models its machine fetches: asked again until they come
    refetchInterval: (query) => (query.state.data?.machines ?? []).some((m) =>
      (m.accounts ?? []).some((a) => a.provider && a.state !== "ready" && !(a.available ?? []).length)) ? 3000 : false,
  });
  const mine = (q.data?.machines ?? []).filter((m) => m.yours && ((m.accounts?.length ?? 0) > 0
    || (m.providers?.length ?? 0) > 0));
  if (q.isPending) {
    return <div style={{ fontFamily: MONO, fontSize: 11.5, color: C.mut }}><Loader2 size={12} className="animate-spin" /></div>;
  }
  if (!mine.length) {
    return (
      <div data-testid="machine-accounts-none" style={{ fontFamily: MONO, fontSize: 11.5, color: C.mut, lineHeight: 1.6 }}>
        No laptop of yours has reported its accounts yet. Once yours is connected, its Claude Code and Codex
        accounts show up here.
      </div>
    );
  }
  return <>{mine.map((m) => <MachineCard key={m.machine_id} machine={m} />)}</>;
}

function settingsOf(m: Machine): Required<MachineAccountSettings> {
  const s = m.account_settings ?? {};
  return { accounts: s.accounts ?? {}, defaults: s.defaults ?? {}, folders: s.folders ?? [] };
}

export function MachineCard({ machine }: { machine: Machine }) {
  const qc = useQueryClient();
  const saved = useMemo(() => settingsOf(machine), [machine]);
  const [draft, setDraft] = useState(saved);
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved);
  // what the plane holds, until this card is changed
  useEffect(() => { if (!dirty) setDraft(saved); }, [saved]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = useMutation({
    mutationFn: () => api.setMachineAccounts(machine.machine_id, draft),
    onSuccess: (value) => {
      qc.setQueryData<{ machines: Machine[] }>(["machines"], (d) => d && ({
        machines: d.machines.map((m) => m.machine_id === machine.machine_id ? { ...m, account_settings: value } : m) }));
      void qc.invalidateQueries({ queryKey: ["machines"] });
    },
  });
  const hosts = useRemote((s) => s.hosts);
  const sessions = hosts?.find((h) => h.machine_id === machine.machine_id)?.sessions ?? [];
  const choices = useMemo(() => folderChoices(knownFolders(sessions, machine.repos ?? []).map((f) => f.path)),
    [sessions, machine.repos]);
  // the card as it would be once saved: names, colours, defaults from the draft
  const shown: Machine = { ...machine, account_settings: draft };

  const agents = (["claude-code", "codex", "qwen-code"] as RemoteAgent[]).filter((a) => accountsOf(machine, a).length > 0);
  const setAccount = (id: string, patch: { name?: string; color?: string }) =>
    setDraft((d) => ({ ...d, accounts: { ...d.accounts, [id]: { ...d.accounts[id], ...patch } } }));
  const setDefault = (agent: RemoteAgent, id: string) =>
    setDraft((d) => ({ ...d, defaults: { ...d.defaults, [agent]: id },
      // the default needs no folders of its own: what it had goes
      folders: d.folders.filter((f) => f.account !== id) }));
  const addFolder = (id: string, path: string) =>
    setDraft((d) => ({ ...d, folders: [...d.folders, { path, account: id }] }));
  const dropFolder = (path: string, id: string) =>
    setDraft((d) => ({ ...d, folders: d.folders.filter((f) => !(f.path === path && f.account === id)) }));

  return (
    <div data-testid={`machine-accounts-${machine.machine_id}`} style={{ marginBottom: 16 }}>
      <div className="flex items-center gap-2" style={{ marginBottom: 8 }}>
        <span style={{ width: 7, height: 7, borderRadius: 7, background: machine.online ? C.green : C.dim }} />
        <span style={{ fontFamily: MONO, fontSize: 12.5, color: C.text, fontWeight: 700 }}>{machine.host || machine.machine_id}</span>
      </div>
      {agents.map((agent) => {
        const list = accountsOf(shown, agent);
        const def = defaultAccount(shown, agent);
        const taken = new Set(draft.folders.filter((f) => list.some((a) => a.id === f.account)).map((f) => folderKey(f.path)));
        return (
          <div key={agent} style={{ marginBottom: 12 }}>
            <div style={{ fontFamily: MONO, fontSize: 10, color: C.dim, letterSpacing: "0.1em", marginBottom: 6 }}>
              {AGENT_WORDS[agent]}
            </div>
            {list.length === 1 && (
              <div style={{ fontFamily: MONO, fontSize: 11.5, color: C.mut }}>
                one account ({list[0].label}) — every session uses it
              </div>
            )}
            {list.length > 1 && list.map((a) => {
              const isDefault = a.id === def?.id;
              const folders = draft.folders.filter((f) => f.account === a.id);
              return (
                <div key={a.id} data-testid="machine-account" style={{ border: `1px solid ${C.line}`, borderRadius: 8,
                  padding: "8px 10px", marginBottom: 6, display: "flex", flexDirection: "column", gap: 6 }}>
                  <div className="flex items-center gap-2" style={{ minWidth: 0 }}>
                    <input value={draft.accounts[a.id]?.name ?? ""} placeholder={a.name} maxLength={40}
                      aria-label={`name of ${a.id}`} data-testid="machine-account-name"
                      onChange={(e) => setAccount(a.id, { name: e.target.value })}
                      style={{ flex: 1, minWidth: 0, background: C.bg, border: `1px solid ${C.line}`, borderRadius: 5,
                        color: C.text, fontFamily: MONO, fontSize: 12, padding: "5px 8px", outline: "none" }} />
                    <label className="flex items-center gap-1.5" style={{ fontFamily: MONO, fontSize: 11, color: isDefault ? C.text : C.mut,
                      cursor: "pointer", whiteSpace: "nowrap" }}>
                      <input type="radio" name={`default-${machine.machine_id}-${agent}`} checked={isDefault}
                        onChange={() => setDefault(agent, a.id)} data-testid="machine-account-default" />
                      default
                    </label>
                  </div>
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span style={{ fontFamily: MONO, fontSize: 10.5, color: C.dim, marginRight: 4 }}>
                      {a.id.split(":")[1]}
                    </span>
                    <span style={{ flex: 1 }} />
                    {ACCOUNT_COLORS.map((c) => (
                      <button key={c} aria-label={`colour ${c}`} aria-pressed={a.color === c}
                        onClick={() => setAccount(a.id, { color: c })}
                        style={{ width: 18, height: 18, borderRadius: 18, background: c, cursor: "pointer", padding: 0,
                          border: `2px solid ${a.color === c ? C.text : "transparent"}` }} />
                    ))}
                  </div>
                  {isDefault ? (
                    <div style={{ fontFamily: MONO, fontSize: 10.5, color: C.dim }}>
                      new sessions start with it, unless their folder is given to another account
                    </div>
                  ) : (
                    <div className="flex flex-col" style={{ gap: 4 }}>
                      {folders.map((f) => (
                        <div key={f.path} className="flex items-center gap-2" data-testid="machine-account-folder"
                          style={{ fontFamily: MONO, fontSize: 11.5, color: C.text, minWidth: 0 }}>
                          <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", flex: 1, minWidth: 0 }}
                            title={f.path}>{f.path}</span>
                          <button aria-label={`take ${f.path} from ${a.label}`} onClick={() => dropFolder(f.path, a.id)}
                            style={{ background: "none", border: "none", color: C.mut, cursor: "pointer", padding: 0 }}>
                            <X size={13} />
                          </button>
                        </div>
                      ))}
                      <select value="" onChange={(e) => e.target.value && addFolder(a.id, e.target.value)}
                        aria-label={`give a folder to ${a.label}`} data-testid="machine-account-add-folder"
                        style={{ background: C.bg, border: `1px solid ${C.line}`, borderRadius: 5, color: C.mut,
                          fontFamily: MONO, fontSize: 11.5, padding: "5px 8px", width: "100%" }}>
                        <option value="">{folders.length ? "+ another folder…" : "+ a folder that starts with this account…"}</option>
                        {choices.filter((p) => !taken.has(folderKey(p))).map((p) => <option key={p} value={p}>{p}</option>)}
                      </select>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        );
      })}
      <ProviderAccounts machine={machine} />
      <div className="flex items-center gap-2 flex-wrap">
        <button data-testid="machine-accounts-save" onClick={() => save.mutate()} disabled={!dirty || save.isPending}
          style={btn({ color: C.text, borderColor: C.steel, padding: "6px 14px", opacity: dirty ? 1 : 0.4 })}>
          {save.isPending ? <Loader2 size={12} className="animate-spin" /> : null} Save
        </button>
        {save.isSuccess && !dirty && <span style={{ fontFamily: MONO, fontSize: 11, color: C.green }}>saved</span>}
        {save.isError && (
          <span role="alert" style={{ fontFamily: MONO, fontSize: 11, color: C.red }}>
            {errorWords((save.error as Error).message)}
          </span>
        )}
      </div>
    </div>
  );
}
