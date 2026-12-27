import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bearingDeg, haversineMeters, parseStationValue } from '../src/lib/lineGeometry.ts';
import { utmToLatLng, utmZoneToEpsg } from '../src/lib/utmToLatLng.ts';

test('UTM to latitude / longitude', () => {
  // On the central meridian of zone 38 (45 deg E); 4 429 529.03 m x 0.9996 scale = 40 deg N (WGS84 meridian arc)
  const [lat, lng] = utmToLatLng(500000, 4427757.2186, 'EPSG:32638');
  assert.ok(Math.abs(lat - 40) < 1e-6, String(lat));
  assert.ok(Math.abs(lng - 45) < 1e-9, String(lng));
  // 1000 m east on the grid is about 1000 m on the ground
  const [lat2, lng2] = utmToLatLng(501000, 4427757.2186, 'EPSG:32638');
  assert.ok(Math.abs(haversineMeters(lat, lng, lat2, lng2) - 1000) < 4);
  assert.throws(() => utmToLatLng(1, 1, 'EPSG:3857'));
});

test('UTM zone names', () => {
  assert.equal(utmZoneToEpsg('38N'), 'EPSG:32638');
  assert.equal(utmZoneToEpsg('38'), 'EPSG:32638');
  assert.equal(utmZoneToEpsg('38 s'), 'EPSG:32738');
  assert.throws(() => utmZoneToEpsg('61N'));
  assert.throws(() => utmZoneToEpsg('north'));
});

test('station and direction', () => {
  assert.equal(parseStationValue('Sta.2955m'), 2955);
  assert.equal(parseStationValue(null), null);
  assert.equal(Math.round(bearingDeg(42, 42, 43, 42)), 0);
  assert.equal(Math.round(bearingDeg(42, 42, 42, 43)), 90);
});
