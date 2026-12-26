// When a file was last saved, as the Panel's lists use it (Recent files, the scratch pads). The time is the one the
// saving device's clock gave, which may be ahead: a time later than now sorts as now, so a file saved on a device a year
// fast does not stay on top for a year, and the year is shown whenever it is not this year, so a wrong date can be seen.
// Nothing stored is changed.

/** Newest first, with a time ahead of now counted as now (a tie keeps the order the list came in). */
export function newestFirst<T>(list: T[], modified: (item: T) => number, now = Date.now()): T[] {
  const at = (item: T) => Math.min(modified(item), now);
  return list.map((item, i) => ({ item, i })).sort((a, b) => at(b.item) - at(a.item) || a.i - b.i).map(x => x.item);
}

/** "16 Mar, 08:00", or "16 Mar 2027, 08:00" when it is not this year (ahead or behind). */
export function savedWhen(ms: number, now = new Date()): string {
  const when = new Date(ms);
  const year = when.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' as const };
  return when.toLocaleString([], { day: 'numeric', month: 'short', ...year, hour: '2-digit', minute: '2-digit' });
}
