import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync } from "node:fs";
import { isIP } from "node:net";
import { createHash } from "node:crypto";
import { get } from "node:http";
import { join } from "node:path";

// The issuer publishes a separate, listener-scoped credential into a private
// directory. Only consult the record for the Desktop profile we actually found.
export function localGatewayGrant(home, baseUrl) {
  if (typeof process.geteuid !== "function") return "";
  const url = new URL(baseUrl);
  const host = url.hostname;
  if (url.protocol !== "http:" || !(host === "localhost" || host === "[::1]" || (isIP(host) === 4 && host.startsWith("127.")))) return "";
  const directory = join(home, ".cc-switch-clients");
  let fd;
  try {
    const dir = lstatSync(directory), uid = process.geteuid();
    if (!dir.isDirectory() || dir.uid !== uid || (dir.mode & 0o077)) return "";
    const id = createHash("sha256").update(baseUrl).digest("hex");
    fd = openSync(join(directory, `clef-${id}.json`), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.uid !== uid || (stat.mode & 0o077) || stat.size > 4096) return "";
    const grant = JSON.parse(readFileSync(fd, "utf8"));
    if (grant.version === 1 && grant.client === "clef" && grant.scope === "claude-desktop:inference" &&
        grant.baseUrl === baseUrl && typeof grant.token === "string" && /^ccsl1_[0-9a-f]{64}$/.test(grant.token)) return grant.token;
  } catch {
    // Stock gateways and listeners that have stopped do not publish a grant.
  } finally { if (fd !== undefined) closeSync(fd); }
  return "";
}

// Use the local socket directly even if the desktop login shell sets HTTP_PROXY.
export function checkGatewayGrant(route) {
  return new Promise((resolve, reject) => {
    const req = get(route.baseUrl + "/v1/models", { headers: route.headers, agent: false,
      signal: AbortSignal.timeout(4000) }, res => {
      resolve(res.statusCode);
      res.destroy();
    });
    req.on("error", reject);
  });
}
