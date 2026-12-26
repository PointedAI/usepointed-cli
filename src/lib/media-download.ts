import { lookup } from "node:dns";
import type { IncomingMessage } from "node:http";
import { get } from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { writePrivateMedia } from "./private-files.js";

// Allow the largest Mux source supported by import. Share the aggregate cap
// across all responses in one command, including bytes from incomplete files.
export function mediaBudget() {
  return { fileBytes: 2 * 1024 ** 3, remaining: 16 * 1024 ** 3, timeoutMs: 30 * 60_000 };
}

const special = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
  ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
  ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24],
  ["203.0.113.0", 24], ["224.0.0.0", 3],
] as const) special.addSubnet(network, prefix);
const globalV6 = new BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");
special.addSubnet("2001::", 23, "ipv6");
special.addSubnet("2001:db8::", 32, "ipv6");
special.addSubnet("2002::", 16, "ipv6");

// Resolve on the socket itself so a second DNS answer cannot change the
// destination. HTTPS still verifies the certificate against the original host.
const publicLookup: LookupFunction = (hostname, options, callback) => {
  lookup(hostname, { ...options, all: true }, (error, answers) => {
    if (error) return callback(error, "");
    const allowed = answers.filter(({ address, family }) => family === 4
      ? !special.check(address)
      : family === 6 && globalV6.check(address, "ipv6") && !special.check(address, "ipv6"));
    if (!allowed.length) return callback(new Error("Non-public media destination."), "");
    if (options.all) callback(null, allowed);
    else callback(null, allowed[0].address, allowed[0].family);
  });
};

function mediaUrl(value: string, base?: URL): URL {
  let url: URL;
  try { url = new URL(value, base); }
  catch { throw new Error("Invalid media URL."); }
  // IP literals bypass Node's lookup hook.
  const host = url.hostname.replace(/\.$/, "");
  if (url.protocol !== "https:" || url.username || url.password || url.port ||
      !host.includes(".") || host.startsWith("[") || isIP(host) || /\.(localhost|local|internal|lan|corp|home|arpa)$/.test(host)) {
    throw new Error("Untrusted media destination.");
  }
  return url;
}

export async function downloadMediaFile(outputPath: string, value: string, budget: ReturnType<typeof mediaBudget>) {
  if (budget.remaining <= 0) throw new Error("Export media byte limit reached.");
  const signal = AbortSignal.timeout(budget.timeoutMs);
  let url = mediaUrl(value);
  for (let hop = 0; hop <= 5; hop++) {
    const response = await new Promise<IncomingMessage>((resolve, reject) => {
      get(url, { lookup: publicLookup, agent: false, signal }, resolve).on("error", reject);
    });
    try {
      const status = response.statusCode;
      if (status && [301, 302, 303, 307, 308].includes(status) && response.headers.location) {
        url = mediaUrl(response.headers.location, url);
        continue;
      }
      if (status !== 200) throw new Error(`Media download failed with status ${status}`);
      const declared = Number(response.headers["content-length"] ?? 0);
      const fileLimit = Math.min(budget.fileBytes, budget.remaining);
      if (!Number.isSafeInteger(declared) || declared < 0 || declared > fileLimit) throw new Error("Media exceeds the download size limit.");
      let bytes = 0;
      await writePrivateMedia(outputPath, response, signal, size => {
        budget.remaining -= size;
        bytes += size;
        if (bytes > fileLimit) throw new Error("Media exceeds the download size limit.");
      });
      return;
    } finally {
      response.destroy();
    }
  }
  throw new Error("Too many media redirects.");
}
