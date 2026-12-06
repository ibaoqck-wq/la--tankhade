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
  const NEED_FIELDS = {
    topic: ['موضوع التدريب', { impersonation: 'انتحال الهوية', banking: 'الاحتيال المالي', shopping: 'التسوق', jobs: 'الوظائف الوهمية', privacy: 'الخصوصية والحسابات', unsure: 'غير متأكد' }],
    barrier: ['أصعب خطوة', { identify: 'تمييز الإشارات', verify: 'التحقق المستقل', report: 'الإبلاغ', account: 'تأمين الحساب', unsure: 'غير متأكد' }],
    format: ['طريقة التعلّم', { examples: 'أمثلة تفاعلية', workshop: 'ورشة', family: 'نشاط أسري', guide: 'دليل مختصر', unsure: 'غير متأكد' }],
    exposure: ['محاولات الاحتيال خلال 30 يوماً', { none: 'لا توجد', one: 'مرة واحدة', multiple: 'أكثر من مرة', unsure: 'غير متأكد' }]
  };
  const ERRORS = {
    invalid: 'أكمل الحقول المطلوبة واختر الموافقة قبل إرسال المشاركة.',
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
    return record && typeof record === 'object'
      && Object.keys(record).length === Object.keys(NEED_FIELDS).length
      && Object.entries(NEED_FIELDS).every(([key, [, options]]) => Object.hasOwn(options, record[key]));
  }

  function validStage(record, phase) {
    return record && typeof record === 'object'
      && Object.keys(record).length === 3
      && Number.isSafeInteger(record.day) && record.day >= 0 && record.day < 100000
      && Number.isInteger(record.score) && record.score >= 0 && record.score <= 3
      && (phase === 'pre' ? record.twoFactor === null : TWO_FACTOR.includes(record.twoFactor));
  }

  function validTimeline(stages) {
    if (!stages || typeof stages !== 'object' || !validStage(stages.pre, 'pre')) return false;
    if (!Object.entries(stages).every(([phase, record]) => Object.hasOwn(PHASES, phase) && validStage(record, phase))) return false;
    if (stages.post && stages.post.day < stages.pre.day) return false;
    if (!stages.followup) return true;
    return stages.post && stages.followup.day >= stages.post.day + 21 && stages.followup.day <= stages.post.day + 28;
  }

  function readStorage() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw === null) return { stages: {}, needs: {} };
      if (raw.length > 240000) throw new Error('storage');
      const { stages, needs } = JSON.parse(raw);
      const timelines = Object.entries(stages);
      const surveys = Object.entries(needs);
      if (timelines.length > MAX_PARTICIPANTS || surveys.length > MAX_PARTICIPANTS
          || !timelines.every(([key, row]) => isDigest(key) && validTimeline(row))
          || !surveys.every(([key, row]) => isDigest(key) && validNeeds(row))) throw new Error('storage');
      return { stages, needs };
    } catch (_) {
      throw new Error('storage');
    }
  }

  function storeLocally(change) {
    const persist = () => {
      const state = readStorage();
      const result = change(state);
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      } catch (_) {
        throw new Error('storage');
      }
      return result;
    };
    return navigator.locks ? navigator.locks.request(STORAGE_KEY, persist) : persist();
  }

  function addStage(state, codeHash, phase, choices, twoFactor, day) {
    const score = choices.reduce((sum, choice, index) => sum + Number(choice === CORRECT_CHOICES[index]), 0);
    const stages = state.stages[codeHash] || {};
    const followup = stages.post ? followupDates(stages.post.day) : null;
    const existing = stages[phase];
    if (existing) {
      return existing.score === score && existing.twoFactor === twoFactor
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
    return { asOf: iso(day), minimumGroup: MIN_GROUP, phases, postPair: summarize('post'), followupPair: summarize('followup'), twoFactor, needs };
  }

  if (typeof module === 'object' && module.exports) {
    module.exports = { normalizeCode, codeDigest, addStage, addNeeds, collectMetrics };
  }
  if (typeof document === 'undefined') return;

  document.addEventListener('DOMContentLoaded', () => {
    const section = document.getElementById('impact-study');
    if (!section) return;
    const get = (id) => section.querySelector(`#impact-${id}`);
    const shared = Boolean(document.querySelector('meta[name="impact-api"][content="enabled"]'));
    const codeField = get('code');
    const phaseField = get('phase');
    const assessmentStatus = get('assessment-status');
    const surveyStatus = get('needs-status');
    const dashboardStatus = get('dashboard-status');
    const download = get('export');
    let exportRows = [];
    let dashboardVersion = 0;

    get('context').textContent = shared
      ? 'يحفظ خادم الدراسة درجات التقييم وإفادات التحقق بخطوتين واختيارات الاستبيان. يربط مراحل التقييم ببصمة مشتقة من الرمز، ويعرض مؤشرات مجمّعة. يمكنك المتابعة من أي جهاز بالرمز نفسه.'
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
        return await response.json();
      } catch (_) {
        throw new Error('connection');
      }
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
        const codeHash = await codeDigest(codeField.value, 'stages');
        const result = shared
          ? await post('stage', { codeHash, phase, choices, twoFactor, consent })
          : await storeLocally((state) => addStage(state, codeHash, phase, choices, twoFactor, today()));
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
        const display = `من ${pair.pre} إلى ${finalScore} من 3 · التغير ${change} · ${pair.n} مشاركاً مطابقاً`;
        show(metrics, 'سلوك', label, pair.n, change, display, 'درجة من 3');
        rows.push(['سلوك', `${label} — المتوسط القبلي`, pair.n, pair.pre, 'درجة من 3']);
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
      dashboardStatus.textContent = `${basis} حتى ${data.asOf} بتوقيت الرياض. يبدأ العرض من ${data.minimumGroup} مشاركات وفق قواعد الخصوصية. بيانات الدراسة مستقلة عن الأرقام التوضيحية في لوحة الأثر.`;
      exportRows = rows.map((row) => [basis, data.asOf, ...row]);
      download.disabled = exportRows.length === 0;
    }

    async function refreshDashboard() {
      const version = ++dashboardVersion;
      try {
        let data;
        if (shared) {
          const response = await fetch('api/impact/metrics', { cache: 'no-store', redirect: 'error' });
          if (!response.ok) throw new Error('connection');
          data = await response.json();
        } else {
          data = collectMetrics(readStorage(), today());
        }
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
