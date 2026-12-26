// Start a swarm's or a program's name over: what was signed under it is
// forgotten, and with it the org whose keys its versions must be signed by.
// For a name another org's keys took, or one that changes hands. Shown to an
// owner or admin of the workspace; the plane asks for one too.
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { errorWords } from "../refusal";
import { useCanAdmin } from "../team";
import { C, btnSecondary } from "../theme";
import { askConfirm } from "./Ask";

export function ResetName({ name, what, reset }: {
  name: string; what: "swarm" | "program"; reset: (name: string) => Promise<void> }) {
  const admin = useCanAdmin();
  const qc = useQueryClient();
  const [error, setError] = useState("");
  if (!admin) return null;
  const run = async () => {
    setError("");
    if (!await askConfirm(`Reset ${name}? What runs under it ends, and everything signed for it is forgotten here. `
      + "The next version signed for it starts it again, under the keys that sign it.")) return;
    try {
      await reset(name);
      await qc.invalidateQueries({ queryKey: [what, name] });
    } catch (e) {
      setError(errorWords((e as Error).message));
    }
  };
  return (
    <details data-testid={`${what}-reset-more`} style={{ marginTop: 18, fontSize: 14, color: C.mut }}>
      <summary style={{ cursor: "pointer", padding: "6px 4px" }}>It must be signed by other keys</summary>
      <p style={{ margin: "8px 0" }}>Its versions are taken only from the org whose keys signed the first one.
        Reset it when that was not yours, or when it goes to someone else.</p>
      <button data-testid={`${what}-reset`} style={btnSecondary()} onClick={() => void run()}>Reset {name}</button>
      {error && <p style={{ color: C.red }}>{error}</p>}
    </details>
  );
}
