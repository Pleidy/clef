/** A single POSIX shell word. Never interpolate paths inside double quotes. */
export function quoteShell(value) {
  return `'${String(value).replaceAll("'", "'\\''")}'`;
}
