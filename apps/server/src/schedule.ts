/** What the server does each hour: the backup first, so there is always a copy from before the day's bank rows. */
export async function hourlyRun(o: { syncHour: number; autoSync: boolean; backup: () => Promise<unknown>; sync: () => Promise<any[]>; fill?: () => Promise<void>; now?: Date }): Promise<any[]> {
  if ((o.now ?? new Date()).getHours() < o.syncHour) return [];
  await o.backup();
  const results = o.autoSync ? await o.sync() : [];
  await o.fill?.();
  return results;
}
