(() => {
  'use strict';

  const STORAGE_KEY = 'la_tankhade_impact_study_v1';
  const MAX_PARTICIPANTS = 256;
  const MIN_GROUP = 5;
  const DAY_MS = 86400000;
  const RIYADH_OFFSET = 3 * 60 * 60 * 1000;
  const PHASES = { pre: 'قبلي', post: 'بعدي', followup: 'متابعة' };
  const CORRECT_CHOICES = ['b', 'c', 'a'];
  const REPORTABLE_2FA = ['activated', 'already-active', 'inactive'];
  const TWO_FACTOR = [...REPORTABLE_2FA, 'unsure', 'skip'];
  const PILOT_FIELDS = ['detection', 'reporting', 'ease', 'satisfaction'];
  const KNOWLEDGE_RESULTS = ['detectionPre', 'detectionPost', 'reportingPre', 'reportingPost'];
  const NEED_FIELDS = {
    topic: ['موضوع التدريب', { impersonation: 'انتحال الهوية', banking: 'الاحتيال المالي', shopping: 'التسوق', jobs: 'الوظائف الوهمية', privacy: 'الخصوصية والحسابات', unsure: 'غير متأكد' }],
    barrier: ['أصعب خطوة', { identify: 'تمييز الإشارات', verify: 'التحقق المستقل', report: 'الإبلاغ', account: 'تأمين الحساب', unsure: 'غير متأكد' }],
    format: ['طريقة التعلّم', { examples: 'أمثلة تفاعلية', workshop: 'ورشة', family: 'نشاط أسري', guide: 'دليل مختصر', unsure: 'غير متأكد' }],
    exposure: ['محاولات الاحتيال خلال 30 يوماً', { none: 'لا توجد', one: 'مرة واحدة', multiple: 'أكثر من مرة', unsure: 'غير متأكد' }]
  };
  const ERRORS = {
    invalid: 'أكمل الحقول المطلوبة واختر الموافقة قبل إرسال المشاركة.',
    pilot: 'أجب عن سؤالي التجربة معاً، أو اختر «تجاوز السؤال» في كليهما.',
    code: 'أنشئ رمز مشاركة أو أدخل رمزاً صحيحاً.',
    calendar: 'تحقّق من تاريخ الجهاز. تاريخ هذه المرحلة يسبق تاريخ التقييم القبلي.',
    already_recorded: 'سبق تسجيل إجابة لهذه المرحلة أو لهذا الاستبيان بالرمز نفسه.',
    pre_required: 'سجّل التقييم القبلي بهذا الرمز أولاً.',
    post_required: 'سجّل التقييم البعدي بهذا الرمز أولاً.',
    followup_window: 'متابعة هذا الرمز متاحة في فترة 21–28 يوماً بعد التقييم البعدي.',
    rate: 'تكررت المحاولات. انتظر قليلاً ثم أعد المحاولة.',
    storage: 'تعذّر استخدام تخزين هذا المتصفح للدراسة.',
    capacity: 'بلغ تخزين الدراسة في هذا المتصفح حده.',
    connection: 'تعذّر الاتصال بخادم الدراسة. أعد المحاولة بعد التحقق من الاتصال.',
    crypto: 'يتطلب إنشاء الرمز والتحقق منه متصفحاً حديثاً واتصالاً آمناً.'
  };

  const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
  const hasFields = (value, fields) => isRecord(value) && Object.keys(value).length === fields.length
    && fields.every((field) => Object.hasOwn(value, field));

  const normalizeCode = (text) => {
    const compact = String(text).replace(/[\s-]/g, '').toLowerCase();
    return /^[a-f0-9]{32}$/.test(compact) ? compact : null;
  };
  const hex = (bytes) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  const isDigest = (key) => /^[a-f0-9]{64}$/.test(key);
  const today = () => Math.floor((Date.now() + RIYADH_OFFSET) / DAY_MS);
  const iso = (day) => new Date(day * DAY_MS).toISOString().slice(0, 10);
  const followupDates = (postDay) => ({ start: iso(postDay + 21), end: iso(postDay + 28) });
  const laterNote = (range) => range ? ` متابعة هذا الرمز من ${range.start} إلى ${range.end} بتوقيت الرياض.` : '';
  const publicCount = (n) => n >= MIN_GROUP ? n : null;

  async function codeDigest(raw, purpose) {
    const code = normalizeCode(raw);
    if (!code) throw new Error('code');
    if (!globalThis.crypto?.subtle) throw new Error('crypto');
    const encoded = new TextEncoder().encode(`la-tankhade-impact:${purpose}:v1:${code}`);
    return hex(new Uint8Array(await crypto.subtle.digest('SHA-256', encoded)));
  }

  function validNeeds(record) {
    return hasFields(record, Object.keys(NEED_FIELDS))
      && Object.entries(NEED_FIELDS).every(([key, [, options]]) => typeof record[key] === 'string' && Object.hasOwn(options, record[key]));
  }

  function validStage(record, phase) {
    const fields = ['day', 'score', 'twoFactor'];
    return hasFields(record, Object.hasOwn(record ?? {}, 'pilot') ? [...fields, 'pilot'] : fields)
      && Number.isSafeInteger(record.day) && record.day >= 0 && record.day < 100000
      && Number.isInteger(record.score) && record.score >= 0 && record.score <= 3
      && (phase === 'pre' ? record.twoFactor === null : TWO_FACTOR.includes(record.twoFactor))
      && (record.pilot === undefined || validPilot(record.pilot, phase, [0, 1]));
  }

  function validPilot(value, phase, knowledgeValues) {
    return phase !== 'followup' && hasFields(value, PILOT_FIELDS)
      && ((value.detection === null && value.reporting === null)
        || (knowledgeValues.includes(value.detection) && knowledgeValues.includes(value.reporting)))
      && [value.ease, value.satisfaction].every((rating) => rating === null
        || (phase === 'post' && [1, 2, 3].includes(rating)));
  }

  function validTimeline(stages) {
    if (!isRecord(stages) || !Object.hasOwn(stages, 'pre') || !validStage(stages.pre, 'pre')) return false;
    if (!Object.entries(stages).every(([phase, record]) => Object.hasOwn(PHASES, phase) && validStage(record, phase))) return false;
    if (stages.post && stages.post.day < stages.pre.day) return false;
    if (!stages.followup) return true;
    return stages.post && stages.followup.day >= stages.post.day + 21 && stages.followup.day <= stages.post.day + 28;
  }

  function parseStoredStudy(raw) {
    if (raw === null) return { stages: {}, needs: {} };
    if (typeof raw !== 'string' || raw.length > 240000) throw new Error('storage');
    const state = JSON.parse(raw);
    if (!hasFields(state, ['stages', 'needs']) || !isRecord(state.stages) || !isRecord(state.needs)) throw new Error('storage');
    const timelines = Object.entries(state.stages);
    const surveys = Object.entries(state.needs);
    if (timelines.length > MAX_PARTICIPANTS || surveys.length > MAX_PARTICIPANTS
        || !timelines.every(([key, row]) => isDigest(key) && validTimeline(row))
        || !surveys.every(([key, row]) => isDigest(key) && validNeeds(row))) throw new Error('storage');
    return state;
  }

  function readStorage() {
    try {
      return parseStoredStudy(localStorage.getItem(STORAGE_KEY));
    } catch (_) {
      throw new Error('storage');
    }
  }

  function storeLocally(change) {
    const persist = () => {
      const state = readStorage();
      const result = change(state);
      if (result.error) return result;
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      } catch (_) {
        throw new Error('storage');
      }
      return result;
    };
    return navigator.locks ? navigator.locks.request(STORAGE_KEY, persist) : persist();
  }

  function addStage(state, codeHash, phase, choices, twoFactor, day, pilot) {
    const score = choices.reduce((sum, choice, index) => sum + Number(choice === CORRECT_CHOICES[index]), 0);
    let scoredPilot;
    if (pilot !== undefined) {
      if (!validPilot(pilot, phase, ['a', 'b', 'c'])) return { error: 'invalid' };
      scoredPilot = {
        ...pilot,
        detection: pilot.detection === null ? null : Number(pilot.detection === 'b'),
        reporting: pilot.reporting === null ? null : Number(pilot.reporting === 'a')
      };
    }
    const stages = state.stages[codeHash] || {};
    const followup = stages.post ? followupDates(stages.post.day) : null;
    const existing = stages[phase];
    if (existing) {
      const samePilot = !scoredPilot || PILOT_FIELDS.every((field) => (existing.pilot?.[field] ?? null) === scoredPilot[field]);
      return existing.score === score && existing.twoFactor === twoFactor && samePilot
        ? { score, followup } : { error: 'already_recorded', followup };
    }
    if (phase !== 'pre' && !stages.pre) return { error: 'pre_required' };
    if (phase !== 'pre' && day < stages.pre.day) return { error: 'calendar' };
    if (phase === 'followup') {
      if (!stages.post) return { error: 'post_required' };
      const interval = day - stages.post.day;
      if (interval < 21 || interval > 28) return { error: 'followup_window', followup };
    }
    if (!state.stages[codeHash] && Object.keys(state.stages).length >= MAX_PARTICIPANTS) return { error: 'capacity' };
    stages[phase] = { day, score, twoFactor };
    if (scoredPilot) stages[phase].pilot = scoredPilot;
    state.stages[codeHash] = stages;
    return { score, followup: phase === 'post' ? followupDates(day) : followup };
  }

  function addNeeds(state, codeHash, selections) {
    const existing = state.needs[codeHash];
    if (existing) {
      return Object.keys(NEED_FIELDS).every((key) => existing[key] === selections[key])
        ? {} : { error: 'already_recorded' };
    }
    if (Object.keys(state.needs).length >= MAX_PARTICIPANTS) return { error: 'capacity' };
    state.needs[codeHash] = selections;
    return {};
  }

  function collectMetrics(state, day) {
    const timelines = Object.values(state.stages);
    const survey = Object.values(state.needs);
    const phases = Object.fromEntries(Object.keys(PHASES).map((phase) => [phase, publicCount(timelines.filter((row) => row[phase]).length)]));
    const summarize = (last) => {
      const cohort = timelines.filter((row) => row[last]);
      if (!publicCount(cohort.length)) return null;
      const summary = { n: cohort.length };
      for (const phase of (last === 'post' ? ['pre', 'post'] : ['pre', 'post', 'followup'])) {
        summary[phase] = Math.round(cohort.reduce((sum, row) => sum + row[phase].score, 0) * 100 / cohort.length) / 100;
      }
      return summary;
    };
    const twoFactor = Object.fromEntries(['post', 'followup'].map((phase) => {
      const reports = timelines.map((row) => row[phase]?.twoFactor).filter((choice) => REPORTABLE_2FA.includes(choice));
      const activated = reports.filter((choice) => choice === 'activated').length;
      return [phase, publicCount(activated) && publicCount(reports.length - activated) ? { n: reports.length, activated } : null];
    }));
    const needs = publicCount(survey.length) ? { n: survey.length } : null;
    if (needs) {
      for (const [key, [, options]] of Object.entries(NEED_FIELDS)) {
        const counts = Object.fromEntries(Object.keys(options).map((option) => [option, 0]));
        for (const row of survey) counts[row[key]] += 1;
        const nonzero = Object.values(counts).filter(Boolean);
        needs[key] = nonzero.length >= 2 && nonzero.every(publicCount) ? counts : null;
      }
    }
    let postPair = summarize('post');
    const followupPair = summarize('followup');
    if (postPair && followupPair && postPair.n > followupPair.n && postPair.n - followupPair.n < MIN_GROUP) postPair = null;
    const metrics = { asOf: iso(day), minimumGroup: MIN_GROUP, phases, postPair, followupPair, twoFactor, needs };
    const pilot = collectPilotMetrics(timelines, day);
    if (Object.values(pilot).some((value) => value !== null)) metrics.pilot = pilot;
    return metrics;
  }

  function collectPilotMetrics(timelines, day) {
    const completed = timelines.filter((row) => row.post && row.post.day <= day);
    const paired = completed.filter((row) => Number.isInteger(row.pre.pilot?.detection) && Number.isInteger(row.post.pilot?.detection));
    const knowledge = publicCount(paired.length) ? { n: paired.length } : null;
    if (knowledge) {
      for (const field of ['detection', 'reporting']) {
        for (const [phase, label] of [['pre', 'Pre'], ['post', 'Post']]) {
          const total = paired.reduce((sum, row) => sum + row[phase].pilot[field], 0);
          knowledge[field + label] = Math.round(total * 1000 / paired.length) / 10;
        }
      }
    }
    const rating = (field) => {
      const values = completed.map((row) => row.post.pilot?.[field]).filter(Number.isInteger);
      if (!publicCount(values.length)) return null;
      const total = values.reduce((sum, value) => sum + value, 0);
      return { n: values.length, average: Math.round(total * 100 / values.length) / 100 };
    };
    return { knowledge, ease: rating('ease'), satisfaction: rating('satisfaction') };
  }

  function dateValue(text) {
    if (typeof text !== 'string' || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(text)) return NaN;
    const timestamp = Date.parse(text);
    return Number.isFinite(timestamp) && iso(timestamp / DAY_MS) === text ? timestamp : NaN;
  }

  function validFollowup(range) {
    return hasFields(range, ['start', 'end']) && dateValue(range.end) - dateValue(range.start) === 7 * DAY_MS;
  }

  function checkedReceipt(status, payload, phase) {
    if (!isRecord(payload)) throw new Error('connection');
    if (status !== 200 && status !== 201) {
      if (status === 429) return { error: 'rate' };
      if (status >= 400 && status < 500 && typeof payload.error === 'string' && Object.hasOwn(ERRORS, payload.error)) {
        return { error: payload.error, followup: validFollowup(payload.followup) ? payload.followup : null };
      }
      throw new Error('connection');
    }
    if (phase === null) {
      if (!hasFields(payload, ['status']) || payload.status !== 'recorded') throw new Error('connection');
      return {};
    }
    if (!hasFields(payload, ['status', 'score', 'followup']) || payload.status !== 'recorded'
        || !Number.isInteger(payload.score) || payload.score < 0 || payload.score > 3
        || ((phase !== 'pre' || payload.followup !== null) && !validFollowup(payload.followup))) throw new Error('connection');
    return payload;
  }

  function validPublicMetrics(data) {
    const count = (n) => Number.isSafeInteger(n) && n >= MIN_GROUP;
    const score = (n) => Number.isFinite(n) && n >= 0 && n <= 3;
    const isPair = (row, fields) => hasFields(row, ['n', ...fields]) && count(row.n) && fields.every((phase) => score(row[phase]));
    const validReports = (row) => hasFields(row, ['n', 'activated']) && count(row.n) && count(row.activated) && count(row.n - row.activated);
    const keys = ['asOf', 'minimumGroup', 'phases', 'postPair', 'followupPair', 'twoFactor', 'needs'];
    if (!hasFields(data, Object.hasOwn(data ?? {}, 'pilot') ? [...keys, 'pilot'] : keys)
        || data.minimumGroup !== MIN_GROUP || (data.asOf !== null && !Number.isFinite(dateValue(data.asOf)))
        || !hasFields(data.phases, Object.keys(PHASES)) || Object.values(data.phases).some((n) => n !== null && !count(n))
        || !hasFields(data.twoFactor, ['post', 'followup']) || Object.values(data.twoFactor).some((row) => row !== null && !validReports(row))) return false;
    if (data.postPair !== null && (!isPair(data.postPair, ['pre', 'post']) || data.postPair.n !== data.phases.post)) return false;
    if (data.followupPair !== null && (!isPair(data.followupPair, ['pre', 'post', 'followup']) || data.followupPair.n !== data.phases.followup)) return false;
    if (data.postPair && data.followupPair && data.postPair.n !== data.followupPair.n && data.postPair.n - data.followupPair.n < MIN_GROUP) return false;
    if (data.pilot !== undefined && !validPublicPilot(data.pilot, data.asOf, data.phases.post, count)) return false;
    if (data.asOf === null) {
      return [data.postPair, data.followupPair, data.needs, ...Object.values(data.phases), ...Object.values(data.twoFactor)].every((value) => value === null);
    }
    if (data.needs === null) return true;
    if (!hasFields(data.needs, ['n', ...Object.keys(NEED_FIELDS)]) || !count(data.needs.n)) return false;
    return Object.entries(NEED_FIELDS).every(([field, [, options]]) => {
      const groups = data.needs[field];
      if (groups === null) return true;
      if (!hasFields(groups, Object.keys(options))) return false;
      const sizes = Object.values(groups).filter((n) => n !== 0);
      return sizes.length >= 2 && sizes.every(count) && sizes.reduce((sum, n) => sum + n, 0) === data.needs.n;
    });
  }

  function validPublicPilot(pilot, date, maxCount, count) {
    if (date === null || !hasFields(pilot, ['knowledge', 'ease', 'satisfaction'])) return false;
    const { knowledge, ease, satisfaction } = pilot;
    const validCohort = (n) => count(n) && n <= maxCount;
    if (knowledge !== null && (!hasFields(knowledge, ['n', ...KNOWLEDGE_RESULTS]) || !validCohort(knowledge.n)
      || !KNOWLEDGE_RESULTS.every((key) => Number.isFinite(knowledge[key]) && knowledge[key] >= 0 && knowledge[key] <= 100))) return false;
    return [ease, satisfaction].every((rating) => rating === null || (hasFields(rating, ['n', 'average'])
      && validCohort(rating.n) && Number.isFinite(rating.average) && rating.average >= 1 && rating.average <= 3));
  }

  if (typeof module === 'object' && module.exports) {
    module.exports = { normalizeCode, codeDigest, addStage, addNeeds, collectMetrics, parseStoredStudy, checkedReceipt, validPublicMetrics };
  }
  if (typeof document === 'undefined') return;

  document.addEventListener('DOMContentLoaded', () => {
    const section = document.getElementById('impact-study');
    if (!section) return;
    const get = (id) => section.querySelector(`#impact-${id}`);
    const shared = Boolean(document.querySelector('meta[name="impact-api"][content="enabled"]'));
    const codeField = get('code');
    const phaseField = get('phase');
    const pilotField = get('pilot-field');
    const experienceField = get('pilot-experience');
    const assessmentStatus = get('assessment-status');
    const surveyStatus = get('needs-status');
    const dashboardStatus = get('dashboard-status');
    const download = get('export');
    let exportRows = [];
    let dashboardVersion = 0;

    get('context').textContent = shared
      ? 'يحفظ خادم الدراسة درجات التقييم وإفادات التحقق بخطوتين ومؤشرات التجربة واختيارات الاستبيان. يربط مراحل التقييم ببصمة مشتقة من الرمز، ويعرض مؤشرات مجمّعة. يمكنك المتابعة من أي جهاز بالرمز نفسه.'
      : 'تُحفظ الإجابات في هذا المتصفح فقط. استخدم المتصفح نفسه عند العودة. يؤدي مسح بيانات الموقع من المتصفح إلى فقد المشاركات المحلية.';

    get('new-code').addEventListener('click', () => {
      if (!globalThis.crypto?.subtle) {
        assessmentStatus.textContent = ERRORS.crypto;
        return;
      }
      codeField.value = hex(crypto.getRandomValues(new Uint8Array(16)));
      codeField.focus();
      codeField.select();
      assessmentStatus.textContent = 'احتفظ بنسخة خاصة من الرمز لاستخدامها في جميع المراحل.';
    });
    if (!shared) {
      const clear = document.createElement('button');
      clear.className = 'btn btn-outline';
      clear.type = 'button';
      clear.textContent = 'امسح بيانات هذا الرمز محلياً';
      get('copy-code').after(clear);
      clear.addEventListener('click', async () => {
        if (!normalizeCode(codeField.value)) {
          assessmentStatus.textContent = ERRORS.code;
          codeField.focus();
          return;
        }
        const submitButtons = [get('assessment-submit'), get('needs-submit')];
        if (submitButtons.some((button) => button.disabled)) {
          assessmentStatus.textContent = 'انتظر حتى يكتمل حفظ المشاركة ثم حاول مرة أخرى.';
          return;
        }
        if (!window.confirm('هل تريد مسح مراحل التقييم والاستبيان لهذا الرمز من هذا المتصفح؟')) return;
        clear.disabled = true;
        submitButtons.forEach((button) => { button.disabled = true; });
        try {
          const [stages, needs] = await Promise.all(['stages', 'needs'].map((purpose) => codeDigest(codeField.value, purpose)));
          await storeLocally((state) => {
            delete state.stages[stages];
            delete state.needs[needs];
            return {};
          });
          assessmentStatus.textContent = 'مُسحت بيانات هذا الرمز من هذا المتصفح.';
          surveyStatus.textContent = '';
          codeField.value = '';
          await refreshDashboard();
        } catch (error) {
          assessmentStatus.textContent = ERRORS[error.message] || ERRORS.storage;
        } finally {
          clear.disabled = false;
          submitButtons.forEach((button) => { button.disabled = false; });
        }
      });
    }

    get('copy-code').addEventListener('click', async () => {
      const code = normalizeCode(codeField.value);
      if (!code) {
        assessmentStatus.textContent = ERRORS.code;
        codeField.focus();
        return;
      }
      try {
        await navigator.clipboard.writeText(code);
        assessmentStatus.textContent = 'تم نسخ رمز المشاركة.';
      } catch (_) {
        codeField.focus();
        codeField.select();
        assessmentStatus.textContent = 'انسخ الرمز المحدّد واحفظه في مكان خاص.';
      }
    });

    phaseField.addEventListener('change', () => {
      get('2fa-field').hidden = phaseField.value === 'pre';
      if (pilotField && experienceField) {
        pilotField.hidden = phaseField.value === 'followup';
        experienceField.hidden = phaseField.value !== 'post';
        for (const field of PILOT_FIELDS) get(`pilot-${field}`).selectedIndex = 0;
      }
      const hints = {
        pre: 'أكمل هذه المرحلة قبل الاطلاع على مواد التدريب.',
        post: 'أكمل هذه المرحلة بعد الاطلاع على مواد التدريب وبالرمز نفسه.',
        followup: 'أكمل هذه المرحلة بالرمز نفسه بعد 21–28 يوماً من التقييم البعدي.'
      };
      get('stage-note').textContent = hints[phaseField.value];
    });

    async function post(endpoint, payload) {
      try {
        const response = await fetch(`api/impact/${endpoint}`, {
          method: 'POST', cache: 'no-store', redirect: 'error',
          headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload)
        });
        return checkedReceipt(response.status, await response.json(), payload.phase ?? null);
      } catch (_) {
        throw new Error('connection');
      }
    }

    function pilotChoices(phase) {
      if (!pilotField || phase === 'followup') return undefined;
      const pilot = {
        detection: get('pilot-detection').value || null,
        reporting: get('pilot-reporting').value || null,
        ease: null,
        satisfaction: null
      };
      if (phase === 'post') {
        for (const field of ['ease', 'satisfaction']) {
          const rating = get(`pilot-${field}`).value;
          pilot[field] = rating === 'skip' ? null : Number(rating);
        }
      }
      if (!validPilot(pilot, phase, ['a', 'b', 'c'])) throw new Error('pilot');
      return Object.values(pilot).some((value) => value !== null) ? pilot : undefined;
    }

    get('assessment-form').addEventListener('submit', async (event) => {
      event.preventDefault();
      const submit = get('assessment-submit');
      if (submit.disabled) return;
      submit.disabled = true;
      try {
        const phase = phaseField.value;
        const choices = [1, 2, 3].map((id) => get(`behavior-${id}`).value);
        const consent = get('consent').checked;
        const twoFactor = phase === 'pre' ? null : get('two-factor').value;
        if (!consent || !Object.hasOwn(PHASES, phase) || choices.some((choice) => !['a', 'b', 'c'].includes(choice))
            || (phase !== 'pre' && !TWO_FACTOR.includes(twoFactor))) throw new Error('invalid');
        const pilot = pilotChoices(phase);
        const codeHash = await codeDigest(codeField.value, 'stages');
        const result = shared
          ? await post('stage', { codeHash, phase, choices, twoFactor, consent, pilot })
          : await storeLocally((state) => addStage(state, codeHash, phase, choices, twoFactor, today(), pilot));
        if (result.error) {
          assessmentStatus.textContent = `${ERRORS[result.error] || ERRORS.invalid}${laterNote(result.followup)}`;
          return;
        }
        assessmentStatus.textContent = `سُجّلت المرحلة. اخترت الإجراء الوقائي في ${result.score} من 3 مواقف.${laterNote(result.followup)}`;
        if (phase === 'pre') assessmentStatus.textContent += ' انتقل إلى التدريب ثم عُد للتقييم البعدي بالرمز نفسه.';
        await refreshDashboard();
      } catch (error) {
        assessmentStatus.textContent = ERRORS[error.message] || ERRORS.invalid;
      } finally {
        submit.disabled = false;
      }
    });

    get('needs-form').addEventListener('submit', async (event) => {
      event.preventDefault();
      const submit = get('needs-submit');
      if (submit.disabled) return;
      submit.disabled = true;
      try {
        const consent = get('needs-consent').checked;
        const selections = Object.fromEntries(Object.keys(NEED_FIELDS).map((key) => [key, get(`need-${key}`).value]));
        if (!consent || !validNeeds(selections)) throw new Error('invalid');
        const codeHash = await codeDigest(codeField.value, 'needs');
        const result = shared
          ? await post('needs', { codeHash, consent, ...selections })
          : await storeLocally((state) => addNeeds(state, codeHash, selections));
        if (result.error) throw new Error(result.error);
        surveyStatus.textContent = 'سُجّلت إجابة الاستبيان. شكراً لمشاركتك.';
        await refreshDashboard();
      } catch (error) {
        surveyStatus.textContent = ERRORS[error.message] || ERRORS.invalid;
      } finally {
        submit.disabled = false;
      }
    });

    function renderDashboard(data) {
      const rows = [];
      const node = (tag, value) => Object.assign(document.createElement(tag), { textContent: value });
      const metrics = get('metrics');
      const needs = get('needs-metrics');
      metrics.replaceChildren(node('h4', 'السلوك في المواقف المحاكية'));
      needs.replaceChildren(node('h4', 'احتياجات التوعية'));
      const show = (parent, group, title, count, value, display, unit = 'عدد') => {
        parent.append(node('p', `${title} — ${display}`));
        rows.push([group, title, count, value, unit]);
      };
      for (const [phase, count] of Object.entries(data.phases)) {
        if (count !== null) show(metrics, 'سلوك', `التقييم ${PHASES[phase]}`, count, count, `${count} مشاركة`);
      }
      for (const [pair, label] of [[data.postPair, 'التغير القبلي إلى البعدي'], [data.followupPair, 'التغير القبلي إلى المتابعة']]) {
        if (!pair) continue;
        const finalScore = pair.followup ?? pair.post;
        const change = Math.round((finalScore - pair.pre) * 100) / 100;
        const postAverage = pair.followup === undefined ? '' : ` · المتوسط البعدي ${pair.post} من 3`;
        const display = `من ${pair.pre} إلى ${finalScore} من 3${postAverage} · التغير ${change} · ${pair.n} مشاركاً مطابقاً`;
        show(metrics, 'سلوك', label, pair.n, change, display, 'درجة من 3');
        rows.push(['سلوك', `${label} — المتوسط القبلي`, pair.n, pair.pre, 'درجة من 3']);
        if (pair.followup !== undefined) rows.push(['سلوك', `${label} — المتوسط البعدي`, pair.n, pair.post, 'درجة من 3']);
        rows.push(['سلوك', `${label} — المتوسط في المرحلة الأخيرة`, pair.n, finalScore, 'درجة من 3']);
      }
      if (!rows.length) metrics.append(node('p', 'البيانات المتاحة أقل من حد عرض النتائج.'));
      metrics.append(node('h4', 'التفعيل الفعلي للتحقق بخطوتين حسب إفادات المشاركين'));
      for (const [phase, report] of Object.entries(data.twoFactor)) {
        if (!report) continue;
        const rate = Math.round(100 * report.activated / report.n);
        const title = `أفادوا بتفعيل التحقق بعد التدريب في التقييم ${PHASES[phase]}`;
        show(metrics, 'إفادة ذاتية', title, report.n, rate, `${report.activated} من ${report.n} (${rate}٪)`, 'نسبة مئوية');
        rows.push(['إفادة ذاتية', title, report.n, report.activated, 'عدد']);
      }
      if (Object.values(data.twoFactor).every((report) => !report)) metrics.append(node('p', 'سيظهر المؤشر بعد توفر عدد كافٍ من الإفادات.'));
      if (pilotField) {
        metrics.append(node('h4', 'التجربة الميدانية'));
        const pilot = data.pilot;
        if (pilot?.knowledge) {
          for (const [field, label] of [['detection', 'تمييز علامة الاحتيال'], ['reporting', 'اختيار جهة الإبلاغ']]) {
            for (const [phase, period] of [['Pre', 'قبل التدريب'], ['Post', 'بعد التدريب']]) {
              const value = pilot.knowledge[field + phase];
              show(metrics, 'التجربة الميدانية', `${label} ${period}`, pilot.knowledge.n, value,
                `${value}٪ من ${pilot.knowledge.n} مشاركاً مطابقاً`, 'نسبة مئوية');
            }
          }
        }
        for (const [field, label] of [['ease', 'سهولة استخدام التدريب'], ['satisfaction', 'الرضا عن التدريب']]) {
          const score = pilot?.[field];
          if (score) show(metrics, 'التجربة الميدانية', label, score.n, score.average,
            `${score.average} من 3 · ${score.n} إجابة`, 'درجة من 3');
        }
        if (!pilot) metrics.append(node('p', 'تظهر مؤشرات التجربة بعد توفر عدد كافٍ من المشاركات.'));
      }
      if (!data.needs) {
        needs.append(node('p', 'عدد إجابات الاستبيان أقل من حد عرض النتائج.'));
      } else {
        show(needs, 'استبيان', 'إجابات الاستبيان', data.needs.n, data.needs.n, `${data.needs.n} إجابة`);
        for (const [key, [title, labels]] of Object.entries(NEED_FIELDS)) {
          needs.append(node('h5', title));
          const counts = data.needs[key];
          if (!counts) needs.append(node('p', 'يُحجب التفصيل حمايةً لخصوصية المشاركين.'));
          else for (const [choice, count] of Object.entries(counts)) {
            if (count > 0) show(needs, title, labels[choice], data.needs.n, count, `${count} إجابة`);
          }
        }
      }
      const basis = shared ? 'مشاركات خادم الدراسة' : 'المشاركات المحفوظة في هذا المتصفح';
      const period = data.asOf === null ? 'بانتظار اعتماد أول تقرير مجمّع.' : `حتى ${data.asOf} بتوقيت الرياض.`;
      dashboardStatus.textContent = `${basis}. ${period} يبدأ العرض من ${data.minimumGroup} مشاركات وفق قواعد الخصوصية. بيانات الدراسة مستقلة عن الأرقام التوضيحية في لوحة الأثر.`;
      exportRows = rows.map((row) => [basis, data.asOf, ...row]);
      download.disabled = exportRows.length === 0;
    }

    async function refreshDashboard() {
      const version = ++dashboardVersion;
      try {
        let data;
        if (shared) {
          const response = await fetch('api/impact/metrics?version=2', { cache: 'no-store', redirect: 'error' });
          if (!response.ok) throw new Error('connection');
          data = await response.json();
        } else {
          data = collectMetrics(readStorage(), today());
        }
        if (!validPublicMetrics(data)) throw new Error('connection');
        if (version === dashboardVersion) renderDashboard(data);
      } catch (error) {
        if (version !== dashboardVersion) return;
        dashboardStatus.textContent = ERRORS[error.message] || ERRORS.connection;
        exportRows = [];
        download.disabled = true;
      }
    }

    download.addEventListener('click', () => {
      if (!exportRows.length) return;
      const rows = [['أساس البيانات', 'حتى تاريخ', 'المجموعة', 'المؤشر', 'حجم العينة', 'القيمة', 'الوحدة'], ...exportRows];
      const csvCell = (value) => {
        const text = typeof value === 'string' && /^[=+@\t\r-]/.test(value) ? `'${value}` : String(value);
        return `"${text.replace(/"/g, '""')}"`;
      };
      const csv = rows.map((row) => row.map(csvCell).join(',')).join('\r\n');
      const link = document.createElement('a');
      link.href = URL.createObjectURL(new Blob(['\ufeff', csv], { type: 'text/csv;charset=utf-8' }));
      link.download = 'la-tankhade-impact-summary.csv';
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    });

    refreshDashboard();
  });
})();
