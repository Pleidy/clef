const SUMMARIES = {
  quota_exceeded: "额度已用尽", signed_out: "登录已失效", open_elsewhere: "会话正被其他窗口占用",
  context_full: "上下文已满", network: "网络连接失败", refused: "请求被拒绝",
};

function clockInZone(now, hour, minute, zone) {
  const aliases = { UTC: "UTC", GMT: "UTC", CST: "Asia/Shanghai", PST: "America/Los_Angeles", PDT: "America/Los_Angeles",
    EST: "America/New_York", EDT: "America/New_York" };
  const timeZone = aliases[zone] || zone;
  try {
    const fmt = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
    const parts = (ms) => Object.fromEntries(fmt.formatToParts(ms).map((p) => [p.type, p.value]));
    const p = parts(now);
    let wall = Date.UTC(+p.year, +p.month - 1, +p.day, hour, minute);
    const convert = () => {
      let candidate = wall;
      for (let i = 0; i < 3; i++) {
        const c = parts(candidate);
        candidate += wall - Date.UTC(+c.year, +c.month - 1, +c.day, +c.hour, +c.minute, +c.second);
      }
      return candidate;
    };
    let candidate = convert();
    if (candidate <= now) { wall += 86400_000; candidate = convert(); }
    return new Date(candidate).toISOString();
  } catch { return null; }
}

export function parseResetTime(text, now = Date.now()) {
  const relative = text.match(/\b(?:in|after)\s+((?:\d+(?:\.\d+)?\s*(?:[dhm](?!s)|s)\s*)+)/i);
  if (relative) {
    let ms = 0;
    for (const [, amount, unit] of relative[1].matchAll(/(\d+(?:\.\d+)?)\s*([dhms])/gi)) ms += Number(amount) * ({ d: 86400, h: 3600, m: 60, s: 1 }[unit.toLowerCase()]) * 1000;
    if (ms) return new Date(now + ms).toISOString();
  }
  const timestamp = text.match(/(?:try again at|resets?(?: at)?)\s+([^\n]+)/i)?.[1];
  if (!timestamp) return null;
  const iso = timestamp.match(/\d{4}-\d\d-\d\d[T ][\d:.]+(?:Z|[+-]\d\d:?\d\d)?/i)?.[0];
  if (iso && Number.isFinite(Date.parse(iso))) return new Date(iso).toISOString();
  const datedClock = timestamp.match(/^(\d{1,2}(?::\d{2})?\s*[ap]m)\s+(?:on\s+)?([A-Za-z]+\s+\d{1,2})(?:st|nd|rd|th)?(,?\s*\d{4})?/i);
  if (datedClock) {
    const date = `${datedClock[2]}${datedClock[3] || ` ${new Date(now).getFullYear()}`} ${datedClock[1]}`;
    if (Number.isFinite(Date.parse(date))) return new Date(date).toISOString();
  }
  const clock = timestamp.match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\s*\(([^)]+)\)/i);
  if (clock) {
    const h = Number(clock[1]);
    const hour = clock[3] ? h % 12 + (/pm/i.test(clock[3]) ? 12 : 0) : h;
    return clockInZone(now, hour, Number(clock[2] || 0), clock[4]);
  }
  const localClock = timestamp.match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/i);
  if (localClock) return clockInZone(now, Number(localClock[1]) % 12 + (/pm/i.test(localClock[3]) ? 12 : 0), Number(localClock[2] || 0), Intl.DateTimeFormat().resolvedOptions().timeZone);
  const parsed = Date.parse(timestamp.replace(/[.!]$/, "").trim());
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

/** Pure failure classification; no credentials, network or cache access. */
export function classifyStopCause({ errorMessage = "", stderrTail = "", finalMessage = "", provider = "", now = Date.now() } = {}) {
  const text = [errorMessage, stderrTail, finalMessage].filter(Boolean).join("\n");
  void provider;
  let cause;
  if (/invalid_grant|OAuth token has expired|Please run\s+\/?login|Not logged in|authentication.*(?:expired|failed)|unauthenticated|token.*(?:revoked|expired)/i.test(text)) cause = "signed_out";
  else if (/already has an active writer/i.test(text)) cause = "open_elsewhere";
  else if (/quota.{0,30}(?:exceed|exhaust)|(?:usage|rate|credit).{0,30}limit|(?:hit|reached|exceeded).{0,30}(?:limit|quota)|insufficient.{0,10}(?:quota|credit)|resource_exhausted|too many requests/i.test(text)) cause = "quota_exceeded";
  else if (/context.{0,20}(?:full|length|window|exceed)|too many tokens|prompt.{0,10}too long|maximum.*tokens/i.test(text)) cause = "context_full";
  else if (/ECONNRESET|ECONNREFUSED|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|fetch failed|network|socket hang up|connection.{0,20}(?:reset|refused|closed)|timed? out/i.test(text)) cause = "network";
  else if (/refus(?:ed|al)|cannot (?:assist|comply|help)|unable to comply|content policy|safety policy|request.{0,15}denied/i.test(text)) cause = "refused";
  return cause ? { cause, summary: SUMMARIES[cause], resetsAt: cause === "quota_exceeded" ? parseResetTime(text, now) : null } : null;
}
