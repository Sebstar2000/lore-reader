// SPDX-License-Identifier: AGPL-3.0-only
// The client address and scheme, trusting forwarded headers only from configured proxies (SRV-8).
import { BlockList, isIP } from "node:net";

export function trustedProxyList(entries: string[]): BlockList {
  const list = new BlockList();
  for (const entry of entries) {
    const [addr, bits] = entry.split("/") as [string, string | undefined];
    const family = isIP(addr) === 6 ? "ipv6" : "ipv4";
    if (bits === undefined) list.addAddress(addr, family);
    else list.addSubnet(addr, Number(bits), family);
  }
  return list;
}

function normalise(addr: string): { addr: string; family: "ipv4" | "ipv6" } {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(addr);
  if (mapped) return { addr: mapped[1]!, family: "ipv4" };
  return { addr, family: isIP(addr) === 6 ? "ipv6" : "ipv4" };
}

export function trusted(list: BlockList, addr: string): boolean {
  if (isIP(normalise(addr).addr) === 0) return false;
  const n = normalise(addr);
  return list.check(n.addr, n.family);
}

/**
 * Walk X-Forwarded-For from the right while each hop is a trusted proxy; the first untrusted hop is
 * the client. With an untrusted peer, forwarded headers are ignored.
 */
export function clientAddress(peer: string | undefined, forwardedFor: string | undefined, list: BlockList): string {
  const socketAddr = normalise(peer ?? "").addr || "unknown";
  if (!peer || !trusted(list, peer) || !forwardedFor) return socketAddr;
  const hops = forwardedFor
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  for (let i = hops.length - 1; i >= 0; i--) {
    const hop = hops[i]!;
    if (!trusted(list, hop) || i === 0) return isIP(normalise(hop).addr) ? normalise(hop).addr : socketAddr;
  }
  return socketAddr;
}

/**
 * The address limits count by. An IPv6 client usually holds a whole /64 and can send each request from a
 * new address in it, so the /64 is what is counted; an IPv4 address counts as itself.
 */
export function limitAddress(address: string): string {
  if (isIP(address) !== 6) return address;
  const [head = "", tail] = address.split("%")[0]!.toLowerCase().split("::") as [string, string?];
  const left = head.split(":").filter(Boolean);
  const right = tail?.split(":").filter(Boolean) ?? [];
  // A dotted IPv4 tail stands for two groups.
  const width = left.length + right.length + (right.at(-1)?.includes(".") ? 1 : 0);
  const groups = [...left, ...Array.from({ length: Math.max(0, 8 - width) }, () => "0"), ...right];
  return `${groups
    .slice(0, 4)
    .map((g) => g.replace(/^0+(?=.)/, ""))
    .join(":")}::/64`;
}
