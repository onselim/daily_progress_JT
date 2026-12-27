import assert from 'node:assert/strict';
import { test } from 'node:test';
import { computeGroupStatus } from '../src/lib/groupStatus.ts';
import { OVERALL_WEIGHTS, computeOverallPercent } from '../src/lib/overallProgress.ts';
import { constructionItemPercents, progressPerAsset, supplyItemPercent, weightedPercent } from '../src/lib/progressMath.ts';
import { legsSummary, supplyFromAssets } from '../src/lib/supplyStatus.ts';
import { getTowerWeightForAsset, parseTowerType } from '../src/lib/useTowerWeightsConfig.ts';

const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} is not ${b}`);

test('weighted percent: by weight, not a plain average', () => {
  near(weightedPercent([{ weight: 15, percentComplete: 100 }, { weight: 5, percentComplete: 0 }]), 75);
  near(weightedPercent([{ weight: 15, percentComplete: 50 }, { weight: 5, percentComplete: 10 }]), 40);
  assert.equal(weightedPercent([]), 0);
  assert.equal(weightedPercent([{ weight: 0, percentComplete: 100 }]), 0);
});

test('construction: share of towers where the item is finished', () => {
  const p = constructionItemPercents(['ex', 'ex', 'co', 'old_item'], ['ex', 'co', 'er'], 8);
  assert.deepEqual(p, { ex: 25, co: 12.5, er: 0 });
  assert.deepEqual(constructionItemPercents(['ex'], ['ex'], 0), { ex: 0 });
});

test('supply: manufactured counts 2/3, delivered 1/3', () => {
  near(supplyItemPercent(100, 0), 200 / 3);
  near(supplyItemPercent(100, 100), 100);
  near(supplyItemPercent(60, 30), 50);
});

test('overall: parts add up to 100 %', () => {
  near(OVERALL_WEIGHTS.design + OVERALL_WEIGHTS.construction + OVERALL_WEIGHTS.supply, 1);
  near(computeOverallPercent(100, 100, 100), 100);
  near(computeOverallPercent(100, 0, 0), 5);
  near(computeOverallPercent(80, 20, 40), 4 + 7.5 + 23);
});

test('tower percent: weighted, and removed items do not count', () => {
  const items = [{ key: 'a', weight: 3 }, { key: 'b', weight: 1 }];
  const { progressByAsset, percentByAssetAndKey } = progressPerAsset(
    [
      { asset_id: 'T1', work_item_key: 'a', percent_complete: 100 },
      { asset_id: 'T1', work_item_key: 'b', percent_complete: 50 },
      { asset_id: 'T1', work_item_key: 'removed', percent_complete: 100 },
      { asset_id: 'T2', work_item_key: 'removed', percent_complete: 100 },
    ],
    items,
  );
  assert.equal(progressByAsset.T1, 88); // (300 + 50) / 4 = 87.5
  assert.equal(progressByAsset.T2, undefined);
  assert.equal(percentByAssetAndKey.T1.removed, 100);
});

test('group status', () => {
  assert.equal(computeGroupStatus(['a', 'b'], { a: 100, b: 100 }), 'completed');
  assert.equal(computeGroupStatus(['a', 'b'], { a: 100 }), 'active');
  assert.equal(computeGroupStatus(['a', 'b'], { b: 50 }), 'active');
  assert.equal(computeGroupStatus(['a', 'b'], undefined), 'not_started');
  assert.equal(computeGroupStatus([], { a: 100 }), 'not_started');
});

const weights = [
  { type: 'B30', stubWeightKg: 400, bodyExtensions: { '0': 10000, '3': 12000 }, legAdjustments: { '0': 0 } },
  { type: 'BNS', stubWeightKg: 200, bodyExtensions: { '0': 4000 }, legAdjustments: { '0': 0 } },
];

test('tower type names', () => {
  assert.deepEqual(parseTowerType('BNS+9 (Part-3)'), { type: 'BNS', bodyExtM: 9 });
  assert.deepEqual(parseTowerType('B90C'), { type: 'B90C', bodyExtM: 0 });
  assert.deepEqual(parseTowerType('B30-3'), { type: 'B30', bodyExtM: -3 });
  assert.equal(parseTowerType('Gantry'), null);
});

test('supply from tower stages: by weight, gantries left out', () => {
  const assets = [
    { id: '1', asset_type: 'B30+0' },
    { id: '2', asset_type: 'BNS+0' },
    { id: '3', asset_type: 'Gantry' },
  ];
  const w1 = getTowerWeightForAsset('B30+0', weights);
  const w2 = getTowerWeightForAsset('BNS+0', weights);
  assert.ok(w1 && w2, 'sample weights are readable');
  const r = supplyFromAssets(assets, weights, { '1': { tower: 'delivered' }, '2': { tower: 'manufacturing' } }, 'tower');
  assert.equal(r.total, 2);
  assert.equal(r.tracked, 2);
  near(r.delPercent, (w1 / (w1 + w2)) * 100);
  near(r.mfgPercent, ((w1 + w2 / 2) / (w1 + w2)) * 100);
  const stub = supplyFromAssets(assets, weights, { '2': { stub: 'shipped' } }, 'stub');
  near(stub.mfgPercent, (200 / 600) * 100);
  assert.equal(stub.delPercent, 0);
});

test('leg extensions still missing', () => {
  assert.deepEqual(legsSummary({ leg1: 'delivered', leg2: 'manufacturing', leg4: 'shipped' }).missing, [2, 3]);
});
