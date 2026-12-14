const assert = require('node:assert/strict');
const { test } = require('node:test');
const { choose } = require('../voice-commands.js');

test('the Arabic command grammar handles Saudi wording and the documented iPhone substitute', () => {
  const cases = {
    scan: ['افحص الرابط', 'ابحث الرابط', 'شيكي الرابط', 'تأكّد من الرابط', 'هل هذا الرابط آمن؟', 'أَفْحَصْ لِي هٰذَا الْمَوْقِعَ', 'لو سمحتي تحققي من هالرابط دحين'],
    read: ['اسمعني النتيجة', 'اقرأ النتيجة', 'وش النتيجة؟', 'قولي النتيجة', 'عيدي القراءة'],
    help: ['ساعديني', 'أبغى مساعدة', 'كيف أستخدم الموقع؟', 'وش أسوي؟', 'شنو اسوي'],
    stop: ['وقفي الصوت', 'اسكتي', 'أوقفي القراءة']
  };
  for (const [intent, phrases] of Object.entries(cases)) {
    for (const phrase of phrases) assert.equal(choose([phrase]).intent, intent, phrase);
  }
});

test('the engine rejects negation, competing actions, and an unsafe higher or lower alternative', () => {
  for (const input of [
    ['ما أبي افحص الرابط'], ['افتح الرابط'], ['افتح الرابط', 'افحص الرابط'], ['افحص الرابط', 'لاتفحص الرابط'],
    ['افحص الرابط', 'اقرأ النتيجة'], ['ارسل الرابط'], ['شارك الرابط', 'افحص الرابط'],
    ['افحص الرابط او ارسل الرابط'], ['افحص الموقع https://example.org/'], ['الرابط اذا سمحت'],
    ['الرابط', 'افحص الرابط'], ['افحص الرابط\u202e'], ['افحص الرابط '.repeat(20)]
  ]) assert.equal(choose(input).intent, '', input.join(' / '));
  assert.deepEqual(choose(['ابحث الرابط', 'افحص الرابط']), { intent: 'scan', heard: 'ابحث الرابط' });
});

test('repeated Safari transcription runs one scan intent without loosening unsafe commands', () => {
  const repeated = 'افحص الرابط افحص الرابط افحص الرابط ابحث الرابط';
  assert.equal(choose([repeated]).intent, 'scan');
  assert.equal(choose([repeated]).heard, repeated);
  for (const phrase of [
    'افحص الرابط ابحث الرابط', 'شيكي الرابط افحص الرابط شيك الرابط',
    'اسمعني النتيجة اقرا النتيجة', 'ساعديني مساعده', 'وقفي الصوت اوقفي القراءه'
  ]) assert.notEqual(choose([phrase]).intent, '', phrase);
  for (const phrase of [
    'افحص الرابط لا تفحص الرابط',
    'افحص الرابط افتح الرابط',
    'افحص الرابط شارك الرابط',
    'افحص الرابط اقرأ النتيجة',
    'ابحث الرابط لا ابحث الرابط',
    'افحص الرابط افتح الرابط افحص الرابط',
    'افحص الرابط '.repeat(20)
  ]) assert.equal(choose([phrase]).intent, '', phrase);
});
