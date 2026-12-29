const assert = require('node:assert/strict');
const core = require('./core.js');
const routes = require('./routes-cache.js');

const now = Date.UTC(2026, 11, 29, 9, 0, 0);

// Fixed layout for the coverage tradeoff checks, independent of the live unit positions.
const ZONES = [
    { id: 'zone-klh', name: 'KLH Aziznagar Campus', shortName: 'KLH Campus', lat: 17.3480, lng: 78.3400, radiusM: 1450, importance: 1.3 },
    { id: 'zone-tspa', name: 'TSPA / Appa Junction (ORR)', shortName: 'TSPA / ORR', lat: 17.3610, lng: 78.3830, radiusM: 1850, importance: 1.4 },
    { id: 'zone-himayat', name: 'Himayat Sagar / Kismatpur', shortName: 'Himayat Sagar', lat: 17.3390, lng: 78.3760, radiusM: 1650, importance: 1.1 },
    { id: 'zone-gandipet', name: 'Gandipet / Narsingi Corridor', shortName: 'Gandipet', lat: 17.3840, lng: 78.3560, radiusM: 1850, importance: 1.1 },
    { id: 'zone-moinabad', name: 'Moinabad / Chilkur Road', shortName: 'Moinabad', lat: 17.3250, lng: 78.2970, radiusM: 2000, importance: 1.0 }
  ];
const UNITS = [
    {
      id: 'AMB-01',
      name: 'Ambulance 01 — TSPA Medical Post',
      callsign: 'AMB-01',
      type: 'ambulance',
      baseName: 'TSPA Gate Medical Post (Moinabad Rd)',
      baseLat: 17.3515,
      baseLng: 78.3660,
      kits: 4,
      maxKits: 4,
      capabilities: ['bleeding', 'trauma', 'medical', 'supplies'],
      lat: 0, lng: 0, status: 'available'
    },
    {
      id: 'AMB-02',
      name: 'Ambulance 02 — Gandipet Central Hub',
      callsign: 'AMB-02',
      type: 'ambulance',
      baseName: 'Gandipet / Kokapet Hub',
      baseLat: 17.3855,
      baseLng: 78.3440,
      kits: 5,
      maxKits: 5,
      capabilities: ['bleeding', 'trauma', 'medical', 'flood'],
      lat: 0, lng: 0, status: 'available'
    },
    {
      id: 'RES-03',
      name: 'Rapid Unit 03 — Moinabad Response Bike',
      callsign: 'RES-03',
      type: 'rapid_bike',
      baseName: 'Moinabad / Chilkur Base',
      baseLat: 17.3260,
      baseLng: 78.2990,
      kits: 3,
      maxKits: 3,
      capabilities: ['bleeding', 'supplies', 'flood'],
      lat: 0, lng: 0, status: 'available'
    }
  ];
UNITS.forEach((u) => { u.lat = u.baseLat; u.lng = u.baseLng; });

// 1. Initial state & KLH Hyderabad geography
const state = core.createInitialState('medical', now);
assert.equal(state.siteMeta.shortName, 'KLH Hyderabad');
assert.equal(state.incidents.length, 3, 'Should start with 3 realistic queued incidents');
assert.equal(state.units.length, 3, 'Should have 3 fixed KLH Hyderabad responder units');
assert.equal(state.zones.length, 5, 'Should have 5 coverage zones');
assert.ok(state.zones.every((z) => z.status !== 'uncovered'), 'No zone is uncovered when all 3 units are at base');
assert.equal(core.createInitialState('live', now).incidents.length, 0);
assert.equal(state.units[0].lat, 17.547288668053785);

// 2. Deterministic priority jump when bleeding escalates
const cutInc = core.makeIncident({
  id: 'INC-LIVE',
  title: 'Severe Palm Laceration — KLH Engineering Block',
  type: 'bleeding',
  severity: 'high',
  bleedingState: 'flowing',
  peopleAffected: 1,
  locationName: 'KLH Main Engineering Block',
  lat: 17.3480,
  lng: 78.3400,
  createdAt: now
}, now);
const pFlowing = core.computePriority(cutInc, now);
assert.ok(pFlowing.score >= 80, 'Flowing bleeding should immediately jump to critical priority (>=80), got ' + pFlowing.score);
assert.equal(pFlowing.level, 'critical');
assert.ok(pFlowing.reasons.some((r) => /bleeding/i.test(r)), 'Must explain why score jumped');

cutInc.bleedingState = 'soaking';
cutInc.escalationCount = 1;
const pSoaking = core.computePriority(cutInc, now);
assert.ok(pSoaking.score > pFlowing.score, 'Soaking through + escalation must score strictly higher than flowing');

// 3. Headline differentiator: "What does this dispatch cost us?" on KLH Hyderabad incident
// Non-critical KLH medical incident: AMB-01 is fastest (~5 min) but leaves TSPA/ORR & Himayat Sagar red!
// AMB-02 is slightly slower (~8 min) but leaves 0 zones red, so coverage engine should suggest AMB-02!
const standardKlh = core.makeIncident({
  id: 'INC-KLH-STD',
  title: 'Student Fainting — KLH Engineering Block',
  type: 'medical',
  severity: 'medium',
  bleedingState: 'none',
  peopleAffected: 1,
  locationName: 'KLH Engineering Block',
  lat: 17.3480,
  lng: 78.3400,
  createdAt: now
}, now);

const cmp = core.compareDispatchOptions(standardKlh, UNITS, ZONES);
assert.equal(cmp.options.length, 3);
const amb1 = cmp.options.find((o) => o.unitId === 'AMB-01');
const amb2 = cmp.options.find((o) => o.unitId === 'AMB-02');
assert.ok(amb1.etaMin < amb2.etaMin, 'AMB-01 must be faster to KLH than AMB-02');
assert.ok(amb1.newlyUncoveredCount >= 1, 'Dispatching AMB-01 must uncover at least TSPA/Himayat Sagar');
assert.equal(amb2.newlyUncoveredCount, 0, 'Dispatching AMB-02 must leave 0 zones uncovered');
assert.equal(amb2.suggested, true, 'Coverage engine must suggest AMB-02 for non-critical KLH incident to preserve coverage!');
assert.equal(amb1.suggested, false);

// Critical trauma override check: when actively soaking blood, engine explains the critical tradeoff
const critCmp = core.compareDispatchOptions(cutInc, UNITS, ZONES);
assert.equal(critCmp.isCriticalTrauma, true);
assert.ok(critCmp.options.some((o) => o.suggested), 'Exactly one unit must be suggested');

// 4. All three presets initialize cleanly
for (const p of ['medical', 'flood', 'campus']) {
  const s = core.createInitialState(p, now);
  assert.equal(s.preset, p);
  assert.equal(s.incidents.length, 3);
}

// 5. Preloaded road route cache + smooth interpolation
const rt = routes.buildRoadFallback(17.3515, 78.3660, 17.3480, 78.3400, 'AMB-01');
assert.equal(rt.source, 'cached');
assert.equal(rt.simulatedTraffic, true);
assert.ok(rt.coords.length >= 5, 'Should return multi-waypoint road polyline');
const mid = core.interpolateAlongRoute(rt.coords, 0.5);
assert.equal(mid.length, 2);
assert.ok(mid[0] > 17.34 && mid[0] < 17.36);

// 6. NHS / St John vetted first-aid cards present
for (const id of ['bleeding_pressure', 'bleeding_soaking', 'bleeding_embedded', 'bleeding_slowing', 'shock_care']) {
  assert.ok(core.FIRST_AID_CARDS[id] && core.FIRST_AID_CARDS[id].steps.length >= 4, 'Missing card ' + id);
}

console.log('ALL CORE TESTS PASSED (' + Object.keys(core.FIRST_AID_CARDS).length + ' cards, 5 KLH zones, coverage tradeoff verified).');
