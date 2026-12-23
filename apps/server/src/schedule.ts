/** What the server does each hour: the backup first, so there is always a copy from before the day's bank rows. */
export async function hourlyRun(o: { syncHour: number; autoSync: boolean; backup: () => Promise<unknown>; sync: () => Promise<any[]>; now?: Date }): Promise<any[]> {
  if ((o.now ?? new Date()).getHours() < o.syncHour) return [];
  await o.backup();
  return o.autoSync ? o.sync() : [];
}
