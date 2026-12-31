(() => {
  const checklist = document.getElementById('ambassador-checklist');
  if (!checklist) return;

  const storageKey = 'la_tankhade_ambassador_steps_v1';
  const steps = [...checklist.querySelectorAll('input[type="checkbox"]')];
  const status = document.getElementById('ambassador-progress');
  let storageAvailable = true;

  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) || '[]');
    if (Array.isArray(saved)) {
      for (const step of steps) step.checked = saved.includes(step.id);
    }
  } catch (_) {
    storageAvailable = false;
  }

  function showProgress() {
    const count = steps.filter((step) => step.checked).length;
    status.textContent = `الخطوات المكتملة: ${count} من ${steps.length}. ${storageAvailable ? 'يُحفظ التقدم على هذا الجهاز.' : 'يبقى التقدّم حتى تغلق هذه الصفحة.'}`;
  }

  checklist.addEventListener('change', () => {
    const checked = steps.filter((step) => step.checked).map((step) => step.id);
    try {
      localStorage.setItem(storageKey, JSON.stringify(checked));
      storageAvailable = true;
    } catch (_) {
      storageAvailable = false;
    }
    showProgress();
  });
  showProgress();
})();

(() => {
  const get = (id) => document.getElementById(id);

  function bindFamilyShare() {
    const tool = get('family-share-tool');
    if (!tool) return;
    const reasons = new Map([
      ['pressure', 'كان الطلب مستعجلاً.'],
      ['payment', 'وصلني طلب دفع أو تحويل لم أتحقق منه.'],
      ['relative', 'يقول المرسل إنه شخص أعرفه، ولم أتأكد من هويته.'],
      ['code', 'طُلب مني مشاركة رمز تحقق.'],
      ['link', 'وصلني رابط لا أستطيع التحقق من وجهته.']
    ]);
    const reason = get('family-share-reason');
    const preview = get('family-share-preview');
    const share = get('family-share-open');
    const copy = get('family-share-copy');
    const fallback = get('family-share-fallback');
    const status = get('family-share-status');
    const summary = () => `أحتاج مشورتك قبل أن أتصرّف. ${reasons.get(reason.value) || reasons.get('pressure')} هل تساعدني على التحقق من القناة الرسمية؟`;

    function refresh() {
      preview.textContent = summary();
      fallback.value = '';
      fallback.hidden = true;
      status.textContent = '';
    }

    reason.addEventListener('change', refresh);
    share.addEventListener('click', async () => {
      try {
        await navigator.share({ text: summary() });
        status.textContent = 'انتهت المشاركة على جهازك.';
      } catch (error) {
        status.textContent = error.name === 'AbortError' ? 'أُغلقت قائمة المشاركة.' :
          'تعذّرت المشاركة. يمكنك نسخ الملخص.';
      }
    });
    copy.addEventListener('click', async () => {
      const text = summary();
      try {
        await navigator.clipboard.writeText(text);
        status.textContent = 'نُسخ الملخص. اختر الشخص الذي تود استشارته.';
      } catch (_) {
        fallback.value = text;
        fallback.hidden = false;
        fallback.focus();
        fallback.select();
        status.textContent = 'انسخ الملخص المحدّد ثم شاركه مع من تختار.';
      }
    });

    share.hidden = typeof navigator.share !== 'function';
    refresh();
    tool.hidden = false;
  }

  function bindCallPractice() {
    const tool = get('community-call-tool');
    if (!tool) return;
    const scenarios = new Map([
      ['bank', {
        prompt: 'في موقف تخيلي، قال متصل إنه موظف من بنك خيالي وطلب من رنا فتح شاشة حسابها أثناء المكالمة.',
        answers: ['تنهي المكالمة وتتصل بالبنك من تطبيقه.', 'تفتح بيانات الحساب أثناء الاتصال.'],
        correct: 0, tip: 'ابدأ الاتصال من تطبيق البنك أو الرقم المدوّن على بطاقتك.'
      }],
      ['authority', {
        prompt: 'في تمرين خيالي، ادّعى متصل أنه يمثل جهة حكومية وأصرّ على إجراء عاجل خارج البوابة المعتادة.',
        answers: ['تتابع الإجراء عبر المكالمة الحالية.', 'تنهي المكالمة وتراجع الطلب في البوابة المعروفة.'],
        correct: 1, tip: 'تحقق من الطلب عبر بوابة الجهة التي تفتحها بنفسك.'
      }],
      ['relative', {
        prompt: 'في تمرين، سمعت هدى صوتاً يشبه صوت قريبها من رقم جديد. طُلب منها تحويل مبلغ على وجه السرعة.',
        answers: ['تتصل بقريبها على الرقم المحفوظ لديها.', 'تعتمد على تشابه الصوت وتحوّل.'],
        correct: 0, tip: 'الرقم المحفوظ، أو شخص ثالث موثوق، يساعدك على تأكيد الهوية.'
      }],
      ['code', {
        prompt: 'في موقف تدريبي، ظهر رمز دخول لم يطلبه سالم. طلب منه المتصل قراءة الرمز.',
        answers: ['يدلي بما طلبه المتصل للتحقق.', 'يحتفظ بالرمز ويراجع الأجهزة في حسابه.'],
        correct: 1, tip: 'رمز الدخول يخصّك. راجع نشاط الحساب إذا ظهر رمز لم تطلبه.'
      }],
      ['account', {
        prompt: 'في هذا التدريب، ادّعى مجهول أن حساب اشتراك قيد الإيقاف وطلب متابعة الإجراء من رسالة أرسلها أثناء المكالمة.',
        answers: ['يفتح تطبيق الاشتراك الذي يستخدمه عادة ويتحقق من حالته.', 'يبدأ من الطلب الذي أرسله المتصل.'],
        correct: 0, tip: 'إذا كانت هناك مشكلة فعلية فستتمكن من مراجعتها عبر حسابك المعروف.'
      }],
      ['job', {
        prompt: 'في تمرين خيالي، اتصل شخص مدّعياً تمثيل شركة غير معروفة، وطلب رسوماً قبل مقابلة عمل.',
        answers: ['يحسم المقابلة بالدفع مقدّماً.', 'يؤجل الدفع ويتحقق من الوظيفة عبر قناة الشركة المعروفة.'],
        correct: 1, tip: 'تحقق من الإعلان والجهة عبر مصدر مستقل قبل تقديم بياناتك أو دفع أي مبلغ.'
      }]
    ]);
    const select = get('community-call-case');
    const prompt = get('community-call-prompt');
    const options = get('community-call-options');
    const feedback = get('community-call-feedback');

    function showCase() {
      const scenario = scenarios.get(select.value);
      if (!scenario) return;
      prompt.textContent = scenario.prompt;
      feedback.textContent = '';
      options.replaceChildren(...scenario.answers.map((answer, index) => {
        const choice = document.createElement('button');
        choice.type = 'button';
        choice.className = 'btn btn-outline';
        choice.textContent = answer;
        choice.addEventListener('click', () => {
          feedback.textContent = `${index === scenario.correct ? 'تصرف مناسب.' : 'راجع خيارك.'} ${scenario.tip}`;
        });
        return choice;
      }));
    }

    select.addEventListener('change', showCase);
    showCase();
    tool.hidden = false;
  }

  function bindLocalReading() {
    const audio = window.speechSynthesis;
    let reading;

    function finish(item, message) {
      if (reading !== item) return;
      clearTimeout(item.timeout);
      reading = undefined;
      item.stop.disabled = true;
      item.status.textContent = message;
    }

    function cancel(message) {
      if (!reading) return;
      finish(reading, message);
      audio?.cancel();
    }

    for (const controls of document.querySelectorAll('[data-community-audio]')) {
      const play = controls.querySelector('[data-community-speak]');
      const stop = controls.querySelector('[data-community-stop]');
      const status = controls.querySelector('[data-community-audio-status]');
      play.addEventListener('click', () => {
        cancel('توقفت القراءة.');
        const message = get(play.dataset.communitySpeak)?.textContent?.trim();
        if (!message || typeof speakArabicText !== 'function') {
          status.textContent = 'تحتاج القراءة إلى صوت عربي محلي. النص مكتوب أعلى زر القراءة.';
          return;
        }

        const item = { stop, status };
        reading = item;
        stop.disabled = false;
        status.textContent = 'بانتظار بدء القراءة…';
        item.timeout = setTimeout(() => {
          if (reading === item) cancel('لم تبدأ القراءة. يمكنك متابعة النص المكتوب.');
        }, 4000);
        const queued = speakArabicText(message, true, {
          onstart() {
            if (reading !== item) return;
            clearTimeout(item.timeout);
            status.textContent = 'تُقرأ التعليمات بصوت عربي محلي.';
          },
          onend() { finish(item, 'انتهت القراءة.'); },
          onerror() { finish(item, 'تعذّرت القراءة. يمكنك متابعة النص المكتوب.'); }
        });
        if (!queued) finish(item, 'تحتاج القراءة إلى صوت عربي محلي. النص مكتوب أعلى زر القراءة.');
      });
      stop.addEventListener('click', () => cancel('توقفت القراءة.'));
      controls.hidden = false;
    }
    get('community-call-case')?.addEventListener('change', () => cancel('توقفت القراءة.'));
    window.addEventListener('pagehide', () => cancel(''));
  }

  function bindShopReview() {
    const form = get('community-shop-form');
    if (!form || typeof LinkScanner === 'undefined') return;
    const url = get('community-shop-url');
    const result = get('community-shop-result');
    const reasons = get('community-shop-reasons');
    const checks = new Map([
      ['identity', 'بيانات التوثيق لا تطابق المتجر.'],
      ['contact', 'تعذّر تأكيد وسيلة التواصل.'],
      ['returns', 'شروط الاسترجاع تحتاج إلى مراجعة.'],
      ['price', 'السعر البعيد عن المعتاد يستدعي المقارنة قبل الدفع.']
    ]);

    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const finding = LinkScanner.inspectUrl(url.value);
      const selected = [...form.querySelectorAll('input[type="checkbox"]:checked')]
        .map(({ value }) => checks.get(value)).filter(Boolean);
      const hiddenDestination = finding.riskLevel === 'cannot-verify' || finding.evidence.includes('shortened');
      const caution = finding.riskLevel === 'high' || finding.riskLevel === 'medium' || selected.length > 0;
      const domain = finding.registrableDomain || finding.hostname;
      const notices = [];
      if (caution) notices.push('ظهرت مؤشرات تستدعي التحقق قبل الدفع.');
      if (hiddenDestination) notices.push('تعذّر التحقق من الوجهة النهائية. اطلب العنوان الكامل قبل الدفع.');
      result.textContent = finding.valid ? notices.join(' ') ||
        'لم نجد مؤشرات كافية للحكم. راجع بيانات المتجر من بوابة التوثيق.' :
        'تعذّر تقييم عنوان المتجر. راجع كتابة عنوان الويب.';
      if (finding.valid && domain) {
        const label = document.createElement('bdi');
        label.dir = 'ltr';
        label.textContent = domain;
        result.append(' النطاق الظاهر: ', label, '.');
      }
      result.hidden = false;
      const descriptions = [...new Set([...finding.findings, ...selected])];
      reasons.replaceChildren(...descriptions.map((reason) => {
        const item = document.createElement('li');
        item.textContent = reason;
        return item;
      }));
      reasons.hidden = descriptions.length === 0;
    });

    function clearResult() {
      result.textContent = '';
      result.hidden = true;
      reasons.replaceChildren();
      reasons.hidden = true;
    }

    function clearReview() {
      form.reset();
      clearResult();
    }

    form.addEventListener('input', clearResult);
    window.addEventListener('pagehide', clearReview);
    window.addEventListener('pageshow', (event) => {
      if (event.persisted) clearReview();
    });
    form.hidden = false;
  }

  function bindWorkshopPrint() {
    const print = get('community-print-workshop');
    if (!print || typeof window.print !== 'function') return;
    const printClass = 'community-workshop-print';
    const clear = () => document.documentElement.classList.remove(printClass);
    window.addEventListener('afterprint', clear);
    window.addEventListener('pagehide', clear);
    print.addEventListener('click', () => {
      document.documentElement.classList.add(printClass);
      try {
        window.print();
      } catch (_) {
        clear();
      }
    });
    print.hidden = false;
  }

  function openLinkedGuide() {
    const id = window.location.hash.slice(1);
    if (['family-shield', 'call-practice', 'shop-checklist', 'fraud-radar', 'ambassador-workshop'].includes(id)) {
      const details = get(id);
      if (details) details.open = true;
    }
  }

  bindFamilyShare();
  bindCallPractice();
  bindLocalReading();
  bindShopReview();
  bindWorkshopPrint();
  window.addEventListener('hashchange', openLinkedGuide);
  openLinkedGuide();
})();
