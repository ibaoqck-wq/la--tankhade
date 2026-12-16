const assert = require('node:assert/strict');
const test = require('node:test');
const {
  normalizeCode, codeDigest, addStage, addNeeds, collectMetrics, parseStoredStudy, checkedReceipt, validPublicMetrics
} = require('../impact.js');

const DAY = 20500;
const correct = ['b', 'c', 'a'];
const mixed = ['a', 'c', 'b'];
const sample = () => ({ stages: {}, needs: {} });
const digest = (index) => index.toString(16).padStart(64, '0');

const needs = { topic: 'impersonation', barrier: 'identify', format: 'examples', exposure: 'none' };

test('participation code is normalized and digests are purpose-separated', async () => {
  const code = '112233445566778899aabbccddeeff00';
  assert.equal(normalizeCode('11223344-55667788-99AABBCC-DDEEFF00'), code);
  assert.equal(normalizeCode('not a code'), null);
  const stage = await codeDigest(code, 'stages');
  const survey = await codeDigest(code, 'needs');
  assert.match(stage, /^[a-f0-9]{64}$/);
  assert.match(survey, /^[a-f0-9]{64}$/);
  assert.notEqual(stage, survey);
});

test('local stages require correct order and inclusive follow-up period', () => {
  const state = sample();
  const code = digest(1);
  assert.equal(addStage(state, code, 'post', correct, 'activated', DAY).error, 'pre_required');
  assert.equal(addStage(state, code, 'pre', mixed, null, DAY).score, 1);
  assert.equal(addStage(state, code, 'followup', correct, 'activated', DAY + 21).error, 'post_required');
  assert.equal(addStage(state, code, 'post', correct, 'activated', DAY - 1).error, 'calendar');
  assert.ok(addStage(state, code, 'post', correct, 'activated', DAY).followup);
  assert.equal(addStage(state, code, 'followup', correct, 'activated', DAY + 20).error, 'followup_window');
  assert.equal(addStage(state, code, 'followup', correct, 'activated', DAY + 29).error, 'followup_window');
  assert.equal(addStage(state, code, 'followup', correct, 'activated', DAY + 21).score, 3);
  assert.equal(addStage(state, code, 'followup', mixed, 'activated', DAY + 21).error, 'already_recorded');
});

test('local aggregates pair phases and suppress small or revealing groups', () => {
  const state = sample();
  for (let index = 0; index < 10; index += 1) {
    const code = digest(index);
    const isActivated = index < 5;
    addStage(state, code, 'pre', mixed, null, DAY);
    addStage(state, code, 'post', correct, isActivated ? 'activated' : 'inactive', DAY);
    if (index < 4) addStage(state, code, 'followup', mixed, 'activated', DAY + 28);
    addNeeds(state, digest(index + 100), { ...needs, topic: isActivated ? 'impersonation' : 'banking' });
  }
  const result = collectMetrics(state, DAY + 28);
  assert.deepEqual(result.phases, { pre: 10, post: 10, followup: null });
  assert.deepEqual(result.postPair, { n: 10, pre: 1, post: 3 });
  assert.equal(result.followupPair, null);
  assert.deepEqual(result.twoFactor.post, { n: 10, activated: 5 });
  assert.equal(result.twoFactor.followup, null);
  assert.equal(result.needs.topic.banking, 5);
  assert.equal(result.needs.format, null);
  assert.equal(result.needs.exposure, null);
  assert.equal(addNeeds(state, digest(100), { ...needs, format: 'guide' }).error, 'already_recorded');
});


test('malformed storage containers and coerced values are rejected', () => {
  assert.deepEqual(parseStoredStudy(null), sample());
  const invalid = [
    { stages: [], needs: [] },
    { stages: {}, needs: { [digest(1)]: { ...needs, topic: ['impersonation'] } } },
    { stages: { [digest(1)]: { pre: { day: DAY, score: 0, twoFactor: null, extra: 'example' } } }, needs: {} },
  ];
  for (const store of invalid) assert.throws(() => parseStoredStudy(JSON.stringify(store)), /storage/);
});

test('only verified write receipts and valid calendar windows confirm a save', () => {
  assert.deepEqual(checkedReceipt(201, { status: 'recorded' }, null), {});
  assert.deepEqual(checkedReceipt(429, { error: 'rate' }, null), { error: 'rate' });
  for (const [status, payload, phase] of [
    [503, { status: 'recorded' }, null],
    [201, {}, null],
    [201, { status: 'recorded', score: 4, followup: null }, 'pre'],
    [201, { status: 'recorded', score: 2, followup: null }, 'post'],
    [201, { status: 'recorded', score: 2, followup: { start: '2028-02-30', end: '2028-03-08' } }, 'post'],
  ]) assert.throws(() => checkedReceipt(status, payload, phase), /connection/);
  const leapPeriod = { start: '2028-02-27', end: '2028-03-05' };
  assert.deepEqual(checkedReceipt(201, { status: 'recorded', score: 2, followup: leapPeriod }, 'post').followup, leapPeriod);
});

test('metrics validation rejects small complements and malformed public export values', () => {
  const state = sample();
  for (let index = 0; index < 6; index += 1) {
    const code = digest(index);
    addStage(state, code, 'pre', mixed, null, DAY);
    addStage(state, code, 'post', correct, 'activated', DAY);
    if (index < 5) addStage(state, code, 'followup', mixed, 'activated', DAY + 21);
  }
  const summary = collectMetrics(state, DAY + 28);
  assert.equal(summary.postPair, null);
  assert.equal(summary.followupPair.n, 5);
  assert.equal(validPublicMetrics(summary), true);
  assert.equal(validPublicMetrics({ ...summary, asOf: '=example' }), false);
  assert.equal(validPublicMetrics({ ...summary, asOf: null }), false);
  assert.equal(validPublicMetrics({ ...summary, postPair: { n: 6, pre: 1, post: 3 } }), false);
  assert.equal(validPublicMetrics({ ...summary, twoFactor: { post: { n: 6, activated: 5 }, followup: null } }), false);
});

test('pilot reports paired recognition and reporting with separately thresholded ratings', () => {
  const state = sample();
  for (let index = 0; index < 6; index += 1) {
    const code = digest(index);
    const pre = { detection: index === 0 ? 'b' : 'a', reporting: 'b', ease: null, satisfaction: null };
    const post = { detection: 'b', reporting: 'a', ease: 3, satisfaction: index < 4 ? 2 : null };
    assert.equal(addStage(state, code, 'pre', mixed, null, DAY, pre).score, 1);
    assert.equal(addStage(state, code, 'post', correct, 'skip', DAY, index < 5 ? post : undefined).score, 3);
    if (index === 0) {
      assert.equal(addStage(state, code, 'post', correct, 'skip', DAY).score, 3);
      assert.equal(addStage(state, code, 'post', correct, 'skip', DAY, { ...post, ease: 2 }).error, 'already_recorded');
      assert.equal(addStage(state, code, 'followup', correct, 'skip', DAY + 21, post).error, 'invalid');
    }
  }
  const summary = collectMetrics(parseStoredStudy(JSON.stringify(state)), DAY);
  assert.deepEqual(summary.pilot, {
    knowledge: { n: 5, detectionPre: 20, detectionPost: 100, reportingPre: 0, reportingPost: 100 },
    ease: { n: 5, average: 3 },
    satisfaction: null
  });
  assert.equal(validPublicMetrics(summary), true);
  assert.equal(validPublicMetrics({ ...summary, pilot: { ...summary.pilot, ease: { n: 7, average: 3 } } }), false);
  assert.equal(validPublicMetrics({ ...summary, pilot: { ...summary.pilot, ease: { n: 5, average: 0 } } }), false);
  assert.equal(addStage(sample(), digest(44), 'pre', correct, null, DAY,
    { detection: 'a', reporting: null, ease: null, satisfaction: null }).error, 'invalid');
});
