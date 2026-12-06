// Settings → machines: a machine's provider accounts — Claude Code on DeepSeek,
// Kimi, Qwen, … (axor-wrap's axor_wrap.remote.providers). Added from here, on a
// phone too, without touching the laptop: pick the provider from the list the
// machine's axor-wrap reported, paste its key (the only typing — kept in the
// field, never in state or markup), and the key is sealed in this browser to
// the machine's own key (runnerSeal.ts): the plane keeps only ciphertext. The
// machine then fetches the models the provider offers that key; they are picked
// from that list. Sessions, trees and jobs on that machine may then use it.
import { useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { api, type Machine, type MachineAccount, type ProviderPreset, type ProviderSlot } from "../api";
import { askConfirm } from "./Ask";
import { errorWords } from "../refusal";
import { sealForRunner } from "../runnerSeal";
import { C, MONO, btn } from "../theme";

const SLOTS: { slot: ProviderSlot; label: string }[] = [
  { slot: "model", label: "sessions start with" },
  { slot: "opus", label: "opus slot" },
  { slot: "sonnet", label: "sonnet slot" },
  { slot: "haiku", label: "haiku slot" },
  { slot: "fast", label: "background tasks" },
];
const REGION: Record<string, string> = { global: "", cn: "China", local: "this machine" };

const input = { background: C.bg, border: `1px solid ${C.line}`, borderRadius: 5, color: C.text,
  fontFamily: MONO, fontSize: 12, padding: "5px 8px", outline: "none", maxWidth: "100%" } as const;
const link = { background: "none", border: "none", padding: 0, cursor: "pointer", fontFamily: MONO,
  fontSize: 11, color: C.steel } as const;

function hex(n: number): string {
  return [...globalThis.crypto.getRandomValues(new Uint8Array(n))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export default function ProviderAccounts({ machine }: { machine: Machine }) {
  const presets = machine.providers ?? [];
  const mine = (machine.accounts ?? []).filter((a) => a.provider);
  const [adding, setAdding] = useState(false);
  if (!presets.length && !mine.length) {
    return (
      <div data-testid="provider-accounts-none" style={{ fontFamily: MONO, fontSize: 11, color: C.dim, marginBottom: 10 }}>
        update axor-wrap on {machine.host || "this machine"} to run Claude Code on other providers (DeepSeek, Kimi, …)
      </div>
    );
  }
  return (
    <div data-testid={`provider-accounts-${machine.machine_id}`} style={{ marginBottom: 12 }}>
      <div style={{ fontFamily: MONO, fontSize: 10, color: C.dim, letterSpacing: "0.1em", marginBottom: 6 }}>
        OTHER PROVIDERS · CLAUDE CODE
      </div>
      {mine.map((a) => <ProviderAccount key={a.id} machine={machine} account={a}
        preset={presets.find((p) => p.id === a.provider?.id)} />)}
      {adding ? (
        <AddProvider machine={machine} presets={presets} onDone={() => setAdding(false)} />
      ) : presets.length > 0 && (
        <button data-testid="provider-add" onClick={() => setAdding(true)}
          style={btn({ color: C.text, borderColor: C.steel, padding: "5px 12px", fontSize: 11.5 })}>
          + Add a provider account
        </button>
      )}
    </div>
  );
}

/** Pick a provider (and its plan or region), paste its key: sealed here, sent sealed. */
function AddProvider({ machine, presets, onDone }: { machine: Machine; presets: ProviderPreset[]; onDone: () => void }) {
  const qc = useQueryClient();
  const [pick, setPick] = useState<string | null>(null);
  const preset = presets.find((p) => p.id === pick);
  const [endpoint, setEndpoint] = useState("");
  // the key stays in the field alone, cleared once sealed, whatever the answer
  const field = useRef<HTMLInputElement>(null);
  const [typed, setTyped] = useState(false);
  const [base, setBase] = useState("");
  const custom = preset?.id === "custom";
  const ready = !!preset && !!machine.seal_key && (!preset.key || typed) && (!custom || /^https:\/\/\S+$/.test(base.trim()));
  const add = useMutation({
    mutationFn: async () => {
      const value = (field.current?.value.trim() ?? "") || (preset!.key ? "" : "ollama");
      if (field.current) field.current.value = "";
      setTyped(false);
      const id = `claude-code:provider-${preset!.id}-${hex(3)}`;
      const sealed = await sealForRunner(machine.seal_key!, machine.machine_id, id, value);
      return api.addProviderAccount(machine.machine_id, {
        id, provider: preset!.id, sealed, sealed_to: machine.seal_key!,
        ...(custom ? { base_url: base.trim() } : { endpoint: endpoint || preset!.endpoints[0]?.id }),
      });
    },
    onSuccess: () => { onDone(); void qc.invalidateQueries({ queryKey: ["machines"] }); },
  });
  if (!machine.seal_key) {
    return (
      <div data-testid="provider-no-key" style={{ fontFamily: MONO, fontSize: 11, color: C.mut }}>
        {machine.host || "this machine"} has not reported a key to seal to yet — update axor-wrap there and let it connect
      </div>
    );
  }
  return (
    <form data-testid="provider-form" onSubmit={(e) => { e.preventDefault(); if (ready) add.mutate(); }}
      style={{ border: `1px solid ${C.line}`, borderRadius: 8, padding: "8px 10px", display: "flex",
        flexDirection: "column", gap: 8, fontFamily: MONO, fontSize: 11.5, color: C.mut }}>
      <div role="radiogroup" aria-label="provider" className="flex flex-wrap" style={{ gap: 6 }}>
        {presets.map((p) => (
          <button key={p.id} type="button" role="radio" aria-checked={p.id === pick} data-testid="provider-choice"
            onClick={() => { setPick(p.id); setEndpoint(""); }}
            style={{ ...btn({ fontSize: 11, padding: "4px 10px" }), borderColor: p.id === pick ? C.steel : C.line,
              color: p.id === pick ? C.text : C.mut }}>
            {p.name}{REGION[p.region] && !p.name.includes("China") ? ` · ${REGION[p.region]}` : ""}
          </button>
        ))}
      </div>
      {preset && (
        <>
          {preset.endpoints.length > 1 && (
            <label className="flex flex-col" style={{ gap: 3 }}>
              <span style={{ color: C.dim, fontSize: 10.5 }}>plan</span>
              <select data-testid="provider-endpoint" value={endpoint || preset.endpoints[0].id} style={input}
                onChange={(e) => setEndpoint(e.target.value)}>
                {preset.endpoints.map((e) => <option key={e.id} value={e.id}>{e.label || e.base_url}</option>)}
              </select>
            </label>
          )}
          {custom && (
            <label className="flex flex-col" style={{ gap: 3 }}>
              <span style={{ color: C.dim, fontSize: 10.5 }}>its Anthropic-compatible address</span>
              <input data-testid="provider-base-url" type="url" value={base} placeholder="https://…"
                onChange={(e) => setBase(e.target.value)} style={input} />
            </label>
          )}
          {preset.key ? (
            <label className="flex flex-col" style={{ gap: 3 }}>
              <span style={{ color: C.dim, fontSize: 10.5 }}>{preset.name} API key</span>
              <input data-testid="provider-key" type="password" aria-label={`${preset.name} API key`}
                autoComplete="off" spellCheck={false} ref={field}
                onChange={(e) => setTyped(!!e.target.value.trim())} style={{ ...input, width: 320 }} />
            </label>
          ) : (
            <div style={{ color: C.dim, fontSize: 10.5 }}>no key: it runs on {machine.host || "the machine"} itself</div>
          )}
          <div style={{ color: C.dim, fontSize: 10.5, lineHeight: 1.5 }}>
            sealed in this browser to {machine.host || "the machine"}&apos;s own key: the plane keeps only what it cannot
            read, and it is never shown again.
            {preset.docs && <> <a href={preset.docs} target="_blank" rel="noopener noreferrer" style={{ color: C.steel }}
              data-testid="provider-docs">{preset.name}&apos;s Claude Code setup</a></>}
            {preset.unverified && <span data-testid="provider-unverified" style={{ color: C.amber }}>
              {" "}· its setup could not be checked on the vendor&apos;s page</span>}
          </div>
        </>
      )}
      <div className="flex items-center gap-2 flex-wrap">
        <button data-testid="provider-save" type="submit" disabled={!ready || add.isPending}
          style={btn({ color: C.text, borderColor: C.steel, padding: "5px 12px", opacity: ready ? 1 : 0.4 })}>
          {add.isPending ? <Loader2 size={12} className="animate-spin" /> : null} Add
        </button>
        <button type="button" style={link} onClick={() => { if (field.current) field.current.value = ""; onDone(); }}>cancel</button>
        {add.isError && <span role="alert" style={{ color: C.red }}>{errorWords((add.error as Error).message)}</span>}
      </div>
    </form>
  );
}

/** One account: waiting for its model list, or its models (picked from that list), and Remove. */
function ProviderAccount({ machine, account, preset }: { machine: Machine; account: MachineAccount; preset?: ProviderPreset }) {
  const qc = useQueryClient();
  const listing = account.state !== "ready";
  const [editing, setEditing] = useState(false);
  const [ownList, setOwnList] = useState(false);
  const offered = useMemo(() => {
    const got = account.available ?? [];
    return got.length ? got : ownList || account.error ? preset?.known ?? [] : [];
  }, [account.available, account.error, ownList, preset]);
  const remove = useMutation({
    mutationFn: () => api.removeProviderAccount(machine.machine_id, account.id),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["machines"] }),
  });
  const choosing = (listing || editing) && offered.length > 0;
  return (
    <div data-testid="provider-account" style={{ border: `1px solid ${C.line}`, borderRadius: 8, padding: "8px 10px",
      marginBottom: 6, fontFamily: MONO, fontSize: 11.5, display: "flex", flexDirection: "column", gap: 6 }}>
      <div className="flex items-center gap-2 flex-wrap" style={{ minWidth: 0 }}>
        <span data-testid="provider-account-name" style={{ color: C.text, fontWeight: 700, overflow: "hidden",
          textOverflow: "ellipsis", minWidth: 0 }}>{account.name}</span>
        {account.provider?.endpoint && <span style={{ color: C.dim }}>{account.provider.endpoint}</span>}
        <span style={{ flex: 1 }} />
        {!listing && !editing && (
          <button data-testid="provider-account-models" style={link} onClick={() => setEditing(true)}>Models</button>
        )}
        <button data-testid="provider-account-remove" style={link} disabled={remove.isPending}
          onClick={async () => {
            if (await askConfirm(`Remove ${account.name} from ${machine.host || "this machine"}? Its key goes too.`)) remove.mutate();
          }}>Remove</button>
      </div>
      {listing && offered.length === 0 && (
        <div data-testid="provider-account-listing" className="flex items-center gap-2 flex-wrap" style={{ color: C.mut }}>
          <Loader2 size={12} className="animate-spin" />
          asking {machine.host || "the machine"} for {account.provider?.name}&apos;s models…
          {!machine.online && <span>it is offline — it answers when it is back</span>}
          {(preset?.known.length ?? 0) > 0 && (
            <button data-testid="provider-account-preset-list" style={link} onClick={() => setOwnList(true)}>
              use {account.provider?.name}&apos;s usual models
            </button>
          )}
        </div>
      )}
      {account.error && <div data-testid="provider-account-error" style={{ color: C.amber }}>{account.error}</div>}
      {choosing && <ChooseModels machine={machine} account={account} preset={preset} offered={offered}
        onDone={() => setEditing(false)} />}
      {remove.isError && <span role="alert" style={{ color: C.red }}>{errorWords((remove.error as Error).message)}</span>}
    </div>
  );
}

function ChooseModels({ machine, account, preset, offered, onDone }: {
  machine: Machine; account: MachineAccount; preset?: ProviderPreset; offered: string[]; onDone: () => void;
}) {
  const qc = useQueryClient();
  const endpoint = preset?.endpoints.find((e) => e.label === account.provider?.endpoint);
  const initial = useMemo(() => {
    const defaults = { ...(preset?.models ?? {}), ...(endpoint?.models ?? {}), ...(account.models ?? {}) };
    const main = offered.includes(defaults.model ?? "") ? defaults.model! : offered[0];
    return Object.fromEntries(SLOTS.map(({ slot }) => [slot,
      offered.includes(defaults[slot] ?? "") ? defaults[slot]! : main])) as Record<ProviderSlot, string>;
  }, [preset, endpoint, account.models, offered]);
  const [models, setModels] = useState(initial);
  // each model's price from the plane's catalog, said next to it ("price unknown" when it has none)
  const catalog = useQuery({ queryKey: ["model-catalog"], queryFn: api.modelCatalog, staleTime: 600_000, retry: false });
  const priceOf = (m: string) => {
    if (!catalog.data) return "";
    const p = catalog.data.providers.find((x) => x.id === account.provider?.id)?.models.find((x) => x.id === m.replace(/\[[^\]]*\]$/, ""))?.price;
    return p ? ` · $${p.input} in / $${p.output} out per 1M` : " · price unknown";
  };
  const save = useMutation({
    mutationFn: () => api.chooseProviderModels(machine.machine_id, account.id, models),
    onSuccess: () => { onDone(); void qc.invalidateQueries({ queryKey: ["machines"] }); },
  });
  return (
    <div data-testid="provider-choose" className="flex flex-col" style={{ gap: 6 }}>
      <div style={{ color: C.dim, fontSize: 10.5 }}>
        {account.source === "provider" ? `${offered.length} models ${account.provider?.name} offers this key`
          : `${account.provider?.name}'s usual models`}
      </div>
      <div className="flex flex-wrap" style={{ gap: 8 }}>
        {SLOTS.map(({ slot, label }) => (
          <label key={slot} className="flex flex-col" style={{ gap: 3, flex: slot === "model" ? "1 1 100%" : "1 1 140px", minWidth: 0 }}>
            <span style={{ color: C.dim, fontSize: 10.5 }}>{label}</span>
            <select data-testid={`provider-slot-${slot}`} value={models[slot]} style={input}
              onChange={(e) => setModels((m) => ({ ...m, [slot]: e.target.value }))}>
              {offered.map((m) => <option key={m} value={m}>{m}{priceOf(m)}</option>)}
            </select>
          </label>
        ))}
      </div>
      <div className="flex items-center gap-2 flex-wrap">
        <button data-testid="provider-models-save" onClick={() => save.mutate()} disabled={save.isPending}
          style={btn({ color: C.text, borderColor: C.steel, padding: "5px 12px" })}>
          {save.isPending ? <Loader2 size={12} className="animate-spin" /> : null} Use these
        </button>
        {account.state === "ready" && <button style={link} onClick={onDone}>cancel</button>}
        {save.isError && <span role="alert" style={{ color: C.red }}>{errorWords((save.error as Error).message)}</span>}
      </div>
    </div>
  );
}
