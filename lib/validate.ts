export function isHttpUrl(v: string): string | null {
  try {
    const u = new URL(v);
    if (!/^https?:$/.test(u.protocol)) return null;
    return u.toString();
  } catch {
    return null;
  }
}

export function isIsoDate(v: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));
}

/** "YYYY-MM-DDTHH:mm" (datetime-local) -> timestamptz string, stored as wall-clock time (UTC offset +00). */
export function wallClockToTimestamptz(v: string): string | null {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::\d{2})?$/.exec(v);
  if (!m || Number.isNaN(Date.parse(`${m[1]}T${m[2]}:00Z`))) return null;
  return `${m[1]}T${m[2]}:00+00:00`;
}
