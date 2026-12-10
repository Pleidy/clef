/** Apply before persisting live frames; metrics and protocol IDs stay intact. */
export function sanitizeNativeRecording(value, { secrets = [], roots = [], home = '', username = '', hostname = '' } = {}) {
  const mappings = [...roots, ...(home ? [[home, '<HOME>']] : [])].sort((a, b) => b[0].length - a[0].length);
  const text = (value) => {
    for (const secret of secrets.filter(Boolean)) value = value.split(secret).join('[REDACTED]');
    // macOS can append a numeric suffix after a hostname collision. Normalize
    // those aliases before replacing the username (including older <USER> tapes).
    value = value.replace(/(?:<USER>|[\p{L}\p{N}_-]+)(?:[-.][\p{L}\p{N}_-]+)*\.local\b/giu, 'host.local');
    if (hostname && !hostname.endsWith('.local')) value = value.split(hostname).join('host.local');
    for (const [from, to] of mappings) if (from) value = value.split(from).join(to);
    return username ? value.split(username).join('<USER>') : value;
  };
  const scrub = (item, key = '') => typeof item === 'string'
    ? /api.?key|authorization|password|access.?token|refresh.?token|installation.?id|account|email/i.test(key) ? '[REDACTED]' : /host.?name/i.test(key) ? 'host.local' : text(item)
    : Array.isArray(item) ? item.map(value => scrub(value, key)) : item && typeof item === 'object' ? Object.fromEntries(Object.entries(item).map(([k, value]) => [k, scrub(value, k)])) : item;
  return scrub(value);
}
