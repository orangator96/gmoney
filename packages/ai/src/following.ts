import { FOLLOWS_ASK, listAiFeatures, type Ledger } from "@gmoney/core";

export interface FeatureModel {
  providerId: string | null;
  model: string | null;
  /** It has no provider or model of its own, so these are Ask Glen's as they are now. */
  follows: boolean;
}

/**
 * The provider and model a feature uses now. Category guesses with none of its own follows Ask Glen's, even while Ask
 * Glen is off. Following is not consent: permission stays on each feature's own row.
 */
export function featureModel(ledger: Ledger, featureId: string): FeatureModel {
  const rows = listAiFeatures(ledger);
  const own = rows.find((r) => r.feature === featureId);
  const follows = featureId === FOLLOWS_ASK && !own?.provider_id && !own?.model;
  const from = follows ? rows.find((r) => r.feature === "ask") : own;
  return { providerId: (from?.provider_id as string | null) ?? null, model: (from?.model as string | null) ?? null, follows };
}
