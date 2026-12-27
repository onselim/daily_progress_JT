/** Pure calculations behind every percentage shown in the app and the report. Kept free of React / Supabase so they can be tested. */

export interface WeightedItem {
  key: string;
  weight: number;
}

export const MANUFACTURED_SHARE = 2 / 3;
export const DELIVERED_SHARE = 1 / 3;

/** Weighted average (0-100) of items that each carry a 0-100 percentage. 0 when there is no weight at all. */
export function weightedPercent(items: { weight: number; percentComplete: number }[]): number {
  const totalWeight = items.reduce((sum, item) => sum + item.weight, 0);
  if (totalWeight <= 0) return 0;
  return (items.reduce((sum, item) => sum + (item.percentComplete / 100) * item.weight, 0) / totalWeight) * 100;
}

/** Construction: an item's percentage is the share of towers where that item is finished. */
export function constructionItemPercents(completedKeys: string[], itemKeys: string[], totalAssets: number): Record<string, number> {
  const completedByKey: Record<string, number> = {};
  for (const key of completedKeys) completedByKey[key] = (completedByKey[key] ?? 0) + 1;
  return Object.fromEntries(itemKeys.map((k) => [k, totalAssets > 0 ? ((completedByKey[k] ?? 0) / totalAssets) * 100 : 0]));
}

/** Supply: manufactured is worth 2/3 of an item, delivered 1/3. */
export function supplyItemPercent(manufacturedPercent: number, deliveredPercent: number): number {
  return manufacturedPercent * MANUFACTURED_SHARE + deliveredPercent * DELIVERED_SHARE;
}

export interface AssetWorkItemRow {
  asset_id: string;
  work_item_key: string;
  percent_complete: number;
}

/** Weighted overall % of each tower. Rows of items that are no longer in the config do not count. */
export function progressPerAsset(rows: AssetWorkItemRow[], workItems: WeightedItem[]) {
  const weightByKey: Record<string, number> = {};
  let totalWeight = 0;
  for (const item of workItems) {
    weightByKey[item.key] = item.weight;
    totalWeight += item.weight;
  }
  const weightedSums: Record<string, number> = {};
  const percentByAssetAndKey: Record<string, Record<string, number>> = {};
  for (const row of rows) {
    const weight = weightByKey[row.work_item_key];
    if (weight != null) weightedSums[row.asset_id] = (weightedSums[row.asset_id] ?? 0) + Number(row.percent_complete) * weight;
    (percentByAssetAndKey[row.asset_id] ??= {})[row.work_item_key] = Number(row.percent_complete);
  }
  const progressByAsset: Record<string, number> = {};
  for (const [assetId, weightedTotal] of Object.entries(weightedSums)) {
    progressByAsset[assetId] = totalWeight > 0 ? Math.round(weightedTotal / totalWeight) : 0;
  }
  return { progressByAsset, percentByAssetAndKey };
}
