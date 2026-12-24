/** Bounded, allowlisted fetching for the maintainer command. */
import dns from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import net from "node:net";

export class FetchRefused extends Error {}

const V4_BLOCK: [string, number][] = [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
  ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
];
const blocked = new net.BlockList();
for (const [a, p] of V4_BLOCK) blocked.addSubnet(a, p, "ipv4");
/** Only global unicast IPv6 (2000::/3) is allowed, minus ranges that embed or stand for other addresses. */
const v6Global = new net.BlockList();
v6Global.addSubnet("2000::", 3, "ipv6");
for (const [a, p] of [["2001::", 23], ["2001:db8::", 32], ["2002::", 16]] as const) blocked.addSubnet(a, p, "ipv6");

export function isPublicAddress(ip: string): boolean {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped) return isPublicAddress(mapped[1]!);
  const v = net.isIP(ip);
  if (v === 4) return !blocked.check(ip, "ipv4");
  if (v === 6) return v6Global.check(ip, "ipv6") && !blocked.check(ip, "ipv6");
  return false;
}

export interface FetchOptions {
  allowedHosts: string[];
  maxBytes?: number;
  timeoutMs?: number;
  maxRedirects?: number;
  /** Tests only: resolve names and permit plain HTTP to a local fixture server. */
  testing?: { resolve: (host: string) => Promise<string[]>; connectTo: { host: string; port: number } };
}
export interface Fetched {
  url: string;
  status: number;
  contentType: string;
  body: Buffer;
}

export function checkUrl(raw: string, allowedHosts: string[], allowHttp = false): URL {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new FetchRefused("That is not a valid address.");
  }
  if (u.protocol !== "https:" && !(allowHttp && u.protocol === "http:")) throw new FetchRefused("Only https addresses are allowed.");
  if (u.username || u.password) throw new FetchRefused("Addresses with a user name or password are not allowed.");
  if (u.port && u.port !== "443" && !allowHttp) throw new FetchRefused("Only the standard https port is allowed.");
  if (net.isIP(u.hostname.replace(/^\[|\]$/g, ""))) throw new FetchRefused("Use a host name, not an IP address.");
  if (!allowedHosts.includes(u.hostname.toLowerCase())) throw new FetchRefused(`${u.hostname} is not on the list of allowed sources (sources.json).`);
  return u;
}

export async function fetchBounded(raw: string, o: FetchOptions): Promise<Fetched> {
  const maxBytes = o.maxBytes ?? 8 * 1024 * 1024;
  let current = raw;
  for (let hop = 0; hop <= (o.maxRedirects ?? 3); hop++) {
    // Every hop is checked again, and the connection goes to the address that was checked.
    const u = checkUrl(current, o.allowedHosts, Boolean(o.testing));
    const addresses = o.testing ? await o.testing.resolve(u.hostname) : (await dns.lookup(u.hostname, { all: true })).map((a) => a.address);
    if (!addresses.length || !addresses.every(isPublicAddress)) throw new FetchRefused(`${u.hostname} points to a private or reserved network address.`);
    const res = await request(u, addresses[0]!, maxBytes, o);
    if (res.status >= 300 && res.status < 400 && res.location) {
      current = new URL(res.location, u).toString();
      continue;
    }
    return { url: u.toString(), status: res.status, contentType: res.contentType, body: res.body };
  }
  throw new FetchRefused("Too many redirects.");
}

function request(u: URL, address: string, maxBytes: number, o: FetchOptions): Promise<{ status: number; location: string | null; contentType: string; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const target = o.testing?.connectTo;
    const options: https.RequestOptions = {
      method: "GET",
      host: target?.host ?? address,
      port: target?.port ?? 443,
      servername: u.hostname,
      path: u.pathname + u.search,
      headers: { Host: u.host, "User-Agent": "james-boat-catalogue/0.1 (maintainer tool; single page)", Accept: "text/html,application/pdf,image/*;q=0.8,*/*;q=0.1" },
    };
    const timer = setTimeout(() => req.destroy(new FetchRefused("The source took too long to answer.")), o.timeoutMs ?? 20_000);
    const done = (f: () => void) => {
      clearTimeout(timer);
      f();
    };
    const req = (o.testing ? http : https).request(options, (res) => {
      const status = res.statusCode ?? 0;
      const location = typeof res.headers.location === "string" ? res.headers.location : null;
      const contentType = String(res.headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase();
      if (status >= 300 && status < 400) {
        res.resume();
        return done(() => resolve({ status, location, contentType, body: Buffer.alloc(0) }));
      }
      if (Number(res.headers["content-length"] ?? 0) > maxBytes) {
        req.destroy();
        return done(() => reject(new FetchRefused("The file is larger than the limit.")));
      }
      const chunks: Buffer[] = [];
      let size = 0;
      res.on("data", (c: Buffer) => {
        size += c.length;
        if (size > maxBytes) req.destroy(new FetchRefused("The file is larger than the limit."));
        else chunks.push(c);
      });
      res.on("end", () => done(() => resolve({ status, location, contentType, body: Buffer.concat(chunks) })));
      res.on("error", (e) => done(() => reject(e)));
    });
    req.on("error", (e) => done(() => reject(e)));
    req.end();
  });
}

/** Minimal robots.txt check for our user agent and "*". */
export function robotsAllows(robots: string, path: string): boolean {
  let applies = false;
  let grouping = false;
  const rules: { allow: boolean; path: string }[] = [];
  for (const line of robots.split(/\r?\n/)) {
    const m = /^\s*(user-agent|allow|disallow)\s*:\s*([^#]*)/i.exec(line);
    if (!m) continue;
    const key = m[1]!.toLowerCase();
    const value = m[2]!.trim();
    if (key === "user-agent") {
      if (!grouping) applies = false;
      grouping = true;
      if (value === "*" || "james-boat-catalogue".includes(value.toLowerCase())) applies = true;
    } else {
      grouping = false;
      if (applies && value) rules.push({ allow: key === "allow", path: value });
    }
  }
  const matches = rules
    .filter((r) => new RegExp("^" + r.path.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\\\$$/, "$")).test(path))
    .sort((a, b) => b.path.length - a.path.length || Number(b.allow) - Number(a.allow));
  return matches[0]?.allow ?? true;
}
