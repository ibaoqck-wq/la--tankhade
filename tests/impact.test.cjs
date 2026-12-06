const assert = require('node:assert/strict');
const test = require('node:test');
const { normalizeCode, codeDigest, addStage, addNeeds, collectMetrics } = require('../impact.js');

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
