const assert = require('node:assert/strict');
const test = require('node:test');
const { deckFor, remainingSeconds } = require('../training.js');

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
