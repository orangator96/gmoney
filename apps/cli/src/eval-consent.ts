import { classify, type Lookup } from "@gmoney/ai";
import type { ProviderStore } from "@gmoney/core";

/**
 * A test on your own transactions from the command line: a cloud provider takes a yes (`--allow-cloud`) for each run,
 * whatever the app was told. Gives the runner that run's permission, nothing for a provider on your network, and throws
 * before anything is sent without the flag.
 */
export async function historyAllowance(store: ProviderStore, providerId: string, allowFlag: boolean, lookup?: Lookup): Promise<{ providerId: string; epoch: number } | undefined> {
  const p = store.get(providerId)!;
  const location = await classify(p.base_url as string, lookup);
  if (location !== p.location) store.refreshLocation(providerId, location);
  if (location !== "cloud") return undefined;
  if (!allowFlag) throw new Error(`This sends your transactions (bank descriptions, payees and amounts, with category names) to ${p.name}. Add --allow-cloud to allow it for this run.`);
  return { providerId, epoch: store.get(providerId)!.consent_epoch as number };
}
