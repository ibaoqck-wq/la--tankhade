const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const test = require('node:test');
const vm = require('node:vm');

const source = readFileSync(require.resolve('../app.js'), 'utf8');
const oldKey = 'la_tankhade_anon_records_v1';
const newKey = 'la_tankhade_anon_records_v2';

function createDashboard({storage = new Map(), fetch} = {}) {
  const elements = new Map();
  const get = (id) => {
    if (!elements.has(id)) elements.set(id, {hidden: false, textContent: '', maxLength: 8000});
    return elements.get(id);
  };
  const script = vm.createContext({
    document: {getElementById: get, querySelector: () => Boolean(fetch), addEventListener() {}},
    localStorage: {getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value)},
    fetch, AbortController, setTimeout, clearTimeout
  });
  vm.runInContext(source, script);
  return {
    get,
    refresh: () => vm.runInContext('refreshMetrics()', script),
    save: () => vm.runInContext(`saveAnonymousAssessment({
      pre_score: 0, post_score: 80, retention_score: 60, challenge_score: 70, senior_mode: 0
    })`, script)
  };
}

test('current local attempts start empty while preserving older unclassified records', async () => {
  const legacy = JSON.stringify([
    {pre_score: 60, post_score: 75, retention_score: 74, challenge_score: 80, senior_mode: 0},
    {pre_score: 55, post_score: 75, retention_score: 72, challenge_score: 80, senior_mode: 0}
  ]);
  const storage = new Map([[oldKey, legacy]]);
  const dashboard = createDashboard({storage});
  await dashboard.refresh();
  assert.equal(dashboard.get('statParticipants').textContent, 0);
  assert.match(dashboard.get('trainingMetricsStatus').textContent, /لعدم وجود محاولات مسجّلة/);
  assert.equal(dashboard.get('trainingMetricsArchive').hidden, false);
  assert.match(dashboard.get('trainingMetricsArchiveValues').textContent, /عدد السجلات القديمة 2/);

  assert.equal(await dashboard.save(), 'local');
  assert.equal(dashboard.get('statParticipants').textContent, 1);
  assert.equal(dashboard.get('statPreScore').textContent, '0%');
  assert.equal(dashboard.get('statPostScore').textContent, '80%');
  assert.equal(dashboard.get('statRetentionScore').textContent, '60%');
  assert.match(dashboard.get('trainingMetricsStatus').textContent, /هذا المتصفح/);
  assert.equal(storage.get(oldKey), legacy);
  assert.equal(JSON.parse(storage.get(newKey)).length, 1);
});

test('server outage has a distinct status and retains a previously loaded summary', async () => {
  const results = [
    {ok: false},
    {ok: true, json: async () => ({
      total_participants: 1, avg_pre: 25, avg_post: 50, avg_retention: 45, avg_challenge: 55
    })},
    {ok: false},
  ];
  const dashboard = createDashboard({fetch: async () => results.shift()});
  await dashboard.refresh();
  assert.match(dashboard.get('trainingMetricsStatus').textContent, /تعذّر الوصول إلى خادم التقييم/);
  await dashboard.refresh();
  assert.equal(dashboard.get('statParticipants').textContent, 1);
  assert.match(dashboard.get('trainingMetricsStatus').textContent, /خادم التقييم/);
  await dashboard.refresh();
  assert.equal(dashboard.get('statParticipants').textContent, 1);
  assert.match(dashboard.get('trainingMetricsStatus').textContent, /آخر نتائج وصلت/);
});
