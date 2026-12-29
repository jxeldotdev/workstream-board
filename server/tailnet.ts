import { run } from "./run.ts";

const CLOUD_TAG = "tag:board-cloud";
const PROGRAMS = ["tailscale", "/Applications/Tailscale.app/Contents/MacOS/Tailscale"];

type Device = { name: string; host: string; cloud: boolean };
type Node = { UserID?: number; DNSName?: string; Online?: boolean; Tags?: string[]; OS?: string };

// The online computers of the same person, and tagged cloud machines. Other people's devices are never asked.
export async function devices(): Promise<Device[] | null> {
  for (const program of PROGRAMS) {
    try {
      const status = JSON.parse((await run(program, ["status", "--json"], 5000)).out);
      if (status?.BackendState !== "Running") continue;
      const nodes = Object.values((status.Peer ?? {}) as Record<string, Node>);
      return nodes.flatMap((n) => {
        const host = (n.DNSName ?? "").toLowerCase().replace(/\.$/, "");
        const ours = n.Tags?.length ? n.Tags.includes(CLOUD_TAG) : n.UserID === status.Self?.UserID;
        if (!n.Online || !ours || /^(ios|android|tvos)$/i.test(n.OS ?? "") || !/^[a-z0-9][a-z0-9.-]{0,250}$/.test(host)) return [];
        return [{ name: host.split(".")[0], host, cloud: !!n.Tags?.length }];
      });
    } catch {}
  }
  return null;
}
