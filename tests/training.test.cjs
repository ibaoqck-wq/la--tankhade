const assert = require('node:assert/strict');
const { statSync } = require('node:fs');
const { resolve } = require('node:path');
const test = require('node:test');
const { deckFor, remainingSeconds, restoredCompletions } = require('../training.js');

test('six training activities have the expected playable decks', () => {
  const lengths = { signs: 3, passport: 5, call: 1, cards: 6, escape: 3, weekly: 3 };
  for (const [game, size] of Object.entries(lengths)) {
    const deck = deckFor(game);
    assert.equal(deck.length, size);
    for (const entry of deck) {
      assert.equal(entry.answers.length, 3);
      assert.ok(entry.answers[entry.correct]);
      assert.ok(entry.explanation);
      assert.doesNotMatch(entry.body, /https?:\/\/|\d{6}/);
    }
  }
});

test('weekly rotation changes on Monday in Riyadh and stays stable during a week', () => {
  const justBefore = deckFor('weekly', new Date('2026-12-06T20:59:59Z'));
  const justAfter = deckFor('weekly', new Date('2026-12-06T21:00:00Z'));
  assert.notDeepEqual(justBefore, justAfter);
  assert.deepEqual(justAfter, deckFor('weekly', new Date('2026-12-10T08:00:00Z')));
});

test('escape timer is ten minutes, rounds up partial seconds, and never goes below zero', () => {
  assert.equal(remainingSeconds(700000, 100000), 600);
  assert.equal(remainingSeconds(700000, 699999), 1);
  assert.equal(remainingSeconds(700000, 700002), 0);
});

test('every game has two contextual levels with distinct playable situations', () => {
  const date = new Date('2026-12-07T12:00:00Z');
  for (const game of ['signs', 'passport', 'call', 'cards', 'escape', 'weekly']) {
    const levels = ['basic', 'applied', 'expert'].map((level) => deckFor(game, date, level));
    const allCases = levels.flat();
    assert.equal(new Set(allCases.map(({ title }) => title)).size, allCases.length);
    for (const deck of levels.slice(1)) {
      assert.ok(deck.length > 0);
      for (const scenario of deck) {
        assert.equal(scenario.answers.length, 3);
        assert.ok(scenario.answers[scenario.correct]);
        assert.ok(scenario.hint);
        assert.ok(scenario.explanation);
        assert.doesNotMatch(scenario.body, /https?:\/\/|\d{6}/);
      }
    }
  }
});

test('contextual drills distinguish an expected verified action from a new request', () => {
  for (const level of ['applied', 'expert']) {
    const safeContinuation = deckFor('signs', new Date(), level).find(({ title }) =>
      ['مهلة في الحساب المعتاد', 'تنبيه رسمي ضمن خطوة متوقعة'].includes(title));
    assert.ok(safeContinuation);
    assert.match(safeContinuation.answers[safeContinuation.correct], /متابعة|إكمال/);
  }
});

test('every contextual call is paired with a distinct local synthetic audio file', () => {
  const scenarios = ['applied', 'expert'].flatMap((level) => deckFor('call', new Date(), level));
  assert.equal(scenarios.length, 3);
  assert.equal(new Set(scenarios.map(({ audio }) => audio)).size, scenarios.length);
  for (const { audio } of scenarios) {
    assert.match(audio, /^assets\/training\/call-(applied|expert|expert-followup)\.mp3$/);
    assert.ok(statSync(resolve(__dirname, '..', audio)).size > 1000);
  }
});

test('each contextual weekly level rotates separately at the Riyadh week boundary', () => {
  for (const level of ['applied', 'expert']) {
    const prior = deckFor('weekly', new Date('2026-12-06T20:59:59Z'), level);
    const current = deckFor('weekly', new Date('2026-12-06T21:00:00Z'), level);
    assert.notDeepEqual(prior, current);
    assert.deepEqual(current, deckFor('weekly', new Date('2026-12-10T08:00:00Z'), level));
  }
});

test('saved progress accepts only completed game and level markers for the current week', () => {
  const date = new Date('1970-01-05T12:00:00Z');
  const raw = JSON.stringify(['cards:expert', 'weekly:basic:0', 'weekly:expert:-1', 'other:id', {}, 'cards:expert']);
  assert.deepEqual([...restoredCompletions(raw, date)], ['cards:expert', 'weekly:basic:0']);
  assert.deepEqual([...restoredCompletions(raw, new Date('1970-01-12T12:00:00Z'))], ['cards:expert']);
  assert.deepEqual([...restoredCompletions('malformed JSON', date)], []);
  assert.deepEqual([...restoredCompletions('{"cards:expert":true}', date)], []);
  assert.deepEqual([...restoredCompletions('x'.repeat(1025), date)], []);
});
