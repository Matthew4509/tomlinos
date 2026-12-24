export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} byte${bytes === 1 ? '' : 's'}`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  // Rounded as it will be shown before the unit is chosen: 1023.9 KB is "1.0 MB", not "1024 KB", and 9.97 KB is
  // "10 KB", not "10.0 KB".
  const shown = (v: number) => (v < 9.95 ? Math.round(v * 10) / 10 : Math.round(v));
  let value = bytes / 1024;
  let unit = 0;
  while (shown(value) >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  const rounded = shown(value);
  return `${rounded < 10 ? rounded.toFixed(1) : rounded} ${units[unit]}`;
}

export function formatDate(ms: number): string {
  return new Date(ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

export function plural(n: number, one: string, many: string = one + 's'): string {
  return `${n} ${n === 1 ? one : many}`;
}
