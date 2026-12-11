// nodeNames.ts with what a screen holds: the plane's nodes and this device's
// laptop sessions — for a card or a list that names an agent by its id.
import { useQuery } from "@tanstack/react-query";
import { api } from "./api";
import { describeNode, nodeName, type NodeLabel } from "./nodeNames";
import { useRemote } from "./remoteStore";
import { isGuestToken, useApp } from "./store";

/** `name(id, title)`: the node in one line; `title`, what the card carries,
 *  stands in for a node the plane's list does not hold (a production agent
 *  gone from it). */
export function useNodeNames(): { name: (id: string, title?: string | null) => string;
                                  describe: (id: string) => NodeLabel } {
  const guest = isGuestToken(useApp((s) => s.apiToken));
  const nodes = useQuery({ queryKey: ["nodes"], queryFn: api.nodes, enabled: !guest });
  const hosts = useRemote((s) => s.hosts);
  const byId = new Map((nodes.data ?? []).map((n) => [n.node_id, n]));
  return {
    name: (id: string, title?: string | null) => {
      const n = byId.get(id);
      return !n && title ? title : nodeName(id, n, hosts);
    },
    describe: (id: string) => describeNode(id, byId.get(id), hosts),
  };
}
