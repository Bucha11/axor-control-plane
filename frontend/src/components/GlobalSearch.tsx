// One search box in the header: the plane's answer (routers/search_api — steps,
// sessions it may show, the team's skills and memory) and, searched here,
// this person's own sessions on their machines, which reach the plane sealed.
import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Search } from "lucide-react";
import { api } from "../api";
import { navigate } from "../router";
import { useRemote } from "../remoteStore";
import { useSignedOut } from "./SignIn";
import { C, SANS } from "../theme";

type Hit = { key: string; group: string; title: string; sub: string; go: () => void };

export default function GlobalSearch() {
  const [text, setText] = useState("");
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const hosts = useRemote((s) => s.hosts) ?? [];
  const signedOut = useSignedOut();
  useEffect(() => {
    const t = setTimeout(() => setQ(text.trim()), 250);
    return () => clearTimeout(t);
  }, [text]);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", away);
    return () => document.removeEventListener("mousedown", away);
  }, [open]);
  const res = useQuery({ queryKey: ["search", q], queryFn: () => api.search(q), enabled: q.length >= 2 });
  const needle = q.toLowerCase();
  const go = (path: string, query?: Record<string, string | number>) => () => {
    setOpen(false); setText(""); navigate(path, query);
  };
  const hits: Hit[] = q.length < 2 ? [] : [
    ...hosts.flatMap((h) => h.sessions
      .filter((s) => `${s.topic ?? ""} ${s.title}`.toLowerCase().includes(needle))
      .map((s) => ({ key: `r:${h.machine_id}/${s.id}`, group: "My sessions", title: s.topic || s.title, sub: h.host,
        go: go(`sessions/${encodeURIComponent(h.machine_id)}/${encodeURIComponent(s.id)}`) }))),
    ...(res.data?.sessions ?? []).map((s) => ({ key: `s:${s.node_id}`, group: "Sessions",
      title: s.title || s.node_id, sub: s.pair ? "pair" : s.repo,
      go: s.pair ? go(`pair/${s.pair}`) : go(`govern/${encodeURIComponent(s.node_id)}`) })),
    ...(res.data?.skills ?? []).map((s) => ({ key: `k:${s.name}`, group: "Skills", title: s.name,
      sub: s.description, go: go("skills") })),
    ...(res.data?.memory ?? []).map((m) => ({ key: `m:${m.repo}/${m.key}`, group: "Team memory", title: m.text || m.key,
      sub: m.repo, go: go("memory", { repo: m.repo }) })),
    ...(res.data?.steps ?? []).map((s) => ({ key: `t:${s.run_id}/${s.seq}`, group: "Steps", title: s.what || s.tool,
      sub: `${s.node_id} · ${s.tool}`, go: go(`explain/${s.run_id}`, { seq: s.seq ?? "", node: s.node_id }) })),
  ];
  const groups = [...new Set(hits.map((h) => h.group))];
  // a hosted plane signed out answers nothing: no box that only says so
  if (signedOut) return null;
  return (
    // a phone's header has no room for it: Inbox and the sections are a tap away
    <div ref={box} className="hide-narrow" style={{ position: "relative", flex: "0 1 320px", minWidth: 0 }}
      onBlur={(e) => { if (!box.current?.contains(e.relatedTarget as Node | null)) setOpen(false); }}>
      <label style={{
        display: "flex", alignItems: "center", gap: 8, height: 36, padding: "0 10px", borderRadius: 8,
        border: `1px solid ${C.line}`, background: C.panel, color: C.dim,
      }}>
        <Search size={15} aria-hidden />
        <input data-testid="global-search" value={text} placeholder="Search" aria-label="Search"
          onChange={(e) => { setText(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)}
          onKeyDown={(e) => { if (e.key === "Escape") setOpen(false); if (e.key === "Enter" && !res.isFetching && hits[0]) hits[0].go(); }}
          style={{ flex: 1, minWidth: 0, border: "none", outline: "none", background: "none",
            fontFamily: SANS, fontSize: 14, color: C.text }} />
      </label>
      {open && q.length >= 2 && (
        <div data-testid="search-results" style={{
          position: "absolute", left: 0, right: 0, top: 42, minWidth: 300, maxHeight: 440, overflowY: "auto",
          background: C.panel, border: `1px solid ${C.line}`, borderRadius: 12, zIndex: 40,
          boxShadow: "0 8px 24px var(--axor-shadow)", fontFamily: SANS,
        }}>
          {hits.length === 0 && (
            <div data-testid="search-empty" style={{ padding: 14, fontSize: 13, color: C.mut }}>
              {res.isFetching ? "Searching…" : res.isError ? "Search is not available right now." : `Nothing found for “${q}”.`}
            </div>
          )}
          {groups.map((g) => (
            <div key={g}>
              <div style={{ padding: "8px 14px 4px", fontSize: 12, fontWeight: 600, color: C.dim }}>{g}</div>
              {hits.filter((h) => h.group === g).map((h) => (
                <button key={h.key} data-testid="search-hit" onClick={h.go} style={{
                  display: "block", width: "100%", textAlign: "left", padding: "6px 14px", border: "none",
                  background: "none", cursor: "pointer",
                }}>
                  <div style={{ fontSize: 14, color: C.text, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{h.title}</div>
                  {h.sub && <div style={{ fontSize: 12, color: C.mut, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{h.sub}</div>}
                </button>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
