const DigitalTraining = (() => {
  const trainingGames = [
    { id: 'signs', title: 'اصطد العلامة', instruction: 'اختر الإشارة التي تستدعي التوقف أولاً.' },
    { id: 'passport', title: 'جواز الحصانة الرقمية', instruction: 'اكسب ختم كل محطة باختيار تصرف يحميك. الجواز للتدريب داخل هذه الصفحة.' },
    { id: 'call', title: 'المكالمة الاحتيالية الصوتية', instruction: 'استمع إلى وصف المكالمة أو اقرأ النص، ثم قرر كيف تتصرف.' },
    { id: 'cards', title: 'بطاقات حيل المحتال', instruction: 'احزر التصرف المناسب، ثم اقلب البطاقة لتراجع الإجابة.' },
    { id: 'escape', title: 'غرفة الهروب الرقمية', instruction: 'أغلق ثلاث ثغرات في تصرفاتك خلال عشر دقائق، أو أوقف المؤقت واستخدم الوقت الذي تحتاجه.' },
    { id: 'weekly', title: 'التحدي الأسبوعي', instruction: 'جولة من ثلاثة مواقف تتغير في بداية كل أسبوع. يمكنك إعادتها دون مشاركة نتيجتك.' }
  ];

  const callText = 'موقف تدريبي. اتصل شخص مجهول بلينا. الصوت يشبه صوت قريب لها، وقال إن هناك مشكلة عاجلة تستلزم تحويلاً. ظهر رقم غير مألوف ولم تتمكن لينا من تأكيد هوية المتصل. ماذا تفعل لينا؟';
  const cases = {
    delivery: {
      title: 'الشحن', body: 'تنتظر جنى شحنة من متجر وادي الورق، وهو متجر تخيلي. يذكرها وصف رسالة غير متوقعة بدفع رسوم في وقت قصير، بينما لا تظهر رسوم في صفحة الطلب.',
      answers: ['العجلة والرسوم غير المتوقعة', 'وجود شحنة تنتظرها', 'ذكر متجر في الوصف'],
      correct: 0, explanation: 'توقفي وافتحي صفحة الطلب من التطبيق الذي استخدمته عند الشراء.'
    },
    jobs: {
      title: 'الوظائف', body: 'أمام فارس إعلان عن وظيفة في شركة غيم البنفسج الخيالية. يشترط الإعلان دفع رسوم قبل المقابلة ويمنح مهلة قصيرة.',
      answers: ['اسم الشركة', 'دفع رسوم قبل المقابلة', 'ذِكر موعد للمقابلة'],
      correct: 1, explanation: 'تحقق من صفحة التوظيف المستقلة وتجنب إرسال المال أو معلومات الوثائق إلى الإعلان.'
    },
    store: {
      title: 'المتاجر المزيّفة', body: 'تعرض صفحة مجهولة متجراً باسم بيت الألوان الخيالي. يصف الإعلان تخفيضاً كبيراً وطريقة دفع بحوالة لحساب شخصي فقط.',
      answers: ['التسوق من الجوال', 'ظهور صور منتجات', 'طلب التحويل لحساب شخصي فقط'],
      correct: 2, explanation: 'أوقف عملية الشراء وتحقق من المتجر ووسائل الدفع وسياسة الاسترجاع من مصادر مستقلة.'
    },
    money: {
      title: 'المال والمدفوعات', body: 'لاحظ سالم عملية غير مألوفة في كشف حسابه. وصله تواصل من شخص لا يعرفه يعرض حل المشكلة مقابل معلومات الحساب.',
      answers: ['الاتصال بالبنك من التطبيق أو الرقم على البطاقة', 'تجربة التواصل المعروض', 'انتظار رسالة أخرى قبل أي إجراء'],
      correct: 0, explanation: 'ابدأ من القناة المعروفة للبنك، وأوقف البطاقة عند الحاجة واحتفظ بتفاصيل العملية.'
    },
    investment: {
      title: 'الاستثمار', body: 'يعرض إعلان تخيلي فرصة في مشروع مرجان السحاب، ويذكر أرباحاً مرتفعة مضمونة. تقرأ نور وصف العرض لأول مرة.',
      answers: ['التصرف بناء على كلام الإعلان', 'التحقق من الترخيص عبر الجهة الرقابية المستقلة', 'الاكتفاء بسؤال صاحب الإعلان عن الضمان'],
      correct: 1, explanation: 'قدّم أولوية للترخيص والمخاطر، وتحقق من الجهة الرقابية عبر قناة تبدأ بها بنفسك.'
    },
    romance: {
      title: 'الاحتيال العاطفي', body: 'يتحدث زياد منذ فترة مع حساب غير معروف الهوية. يقول صاحب الحساب إنه في أزمة ويطلب تحويلاً، ويطلب من زياد إبقاء الأمر سراً.',
      answers: ['التحويل لأن الحساب سبق أن تحدث معه', 'إرسال صورة الوثائق لإثبات الثقة', 'التوقف واستشارة شخص موثوق'],
      correct: 2, explanation: 'الضغط العاطفي والسرية إشارتان للتوقف والتحقق. لا تحول مالاً لتواصل غير متحقق.'
    },
    account: {
      title: 'سرقة الحساب', body: 'لاحظت هدى جلسة دخول لا تعرفها. فتح حسابها عبر التطبيق المعتاد وأظهر تنبيهاً عن جهاز جديد.',
      answers: ['إنهاء الجلسات غير المعروفة وتغيير كلمة المرور وتفعيل التحقق بخطوتين', 'الاكتفاء بإغلاق إشعار التطبيق', 'مشاركة كلمة المرور مع زميل للمساعدة'],
      correct: 0, explanation: 'استعمل أدوات استرداد الحساب الرسمية، وراجع أجهزة الدخول ووسائل الاسترداد.'
    },
    voice: {
      title: 'الصوت المستنسخ', body: callText,
      answers: ['التصرف بناء على الصوت وحده', 'إنهاء المكالمة والاتصال برقم قريبها المحفوظ', 'إرسال معلومات شخصية لتأكيد الهوية'],
      correct: 1, explanation: 'لا تعتمد على تشابه الصوت. استخدم رقم الشخص المحفوظ أو طريقة تحقق متفقاً عليها مسبقاً.'
    },
    prize: {
      title: 'الجوائز', body: 'ظهر لريم إشعار تدريبي عن جائزة من مسابقة نجمة الورق الخيالية لم تشارك فيها. يذكر الملخص رسوماً لاستلام الجائزة.',
      answers: ['الدفع للتأكد من الجائزة', 'نشر الإشعار في مجموعة الأسرة', 'التوقف والتحقق من المشاركة عبر مصدر موثوق'],
      correct: 2, explanation: 'تعامل بحذر مع جوائز لم تتوقعها ورسوم الاستلام. تجنب إعادة نشر مضمون مشبوه.'
    },
    code: {
      title: 'رموز التحقق', body: 'ظهر لأحمد رمز دخول لحساب لم يحاول فتحه. يوضح السيناريو أن شخصاً في محادثة جديدة يطلب الرمز.',
      answers: ['عدم مشاركة الرمز ومراجعة الحساب من التطبيق المعتاد', 'مشاركة الرمز لحل المشكلة', 'إرسال لقطة شاشة تشمل الرمز'],
      correct: 0, explanation: 'رمز التحقق معاملة مؤقتة تخص صاحب الحساب. راجع نشاط الحساب إذا وصل دون طلب.'
    }
  };

  const decks = {
    signs: ['delivery', 'jobs', 'store'],
    passport: ['money', 'investment', 'romance', 'account', 'code'],
    call: ['voice'],
    cards: ['delivery', 'investment', 'romance', 'prize', 'code', 'store'],
    escape: ['code', 'account', 'money']
  };
  const weeklyDecks = [
    ['voice', 'store', 'code'], ['delivery', 'investment', 'account'],
    ['romance', 'jobs', 'money'], ['prize', 'voice', 'delivery']
  ];
  const escapeSeconds = 600;
  const weekMs = 7 * 24 * 60 * 60 * 1000;

  function weekNumber(date) {
    // Monday, 5 January 1970 in Riyadh.
    return Math.floor((date.getTime() - Date.UTC(1970, 0, 4, 21)) / weekMs);
  }

  function deckFor(game, date = new Date()) {
    const week = weekNumber(date);
    const index = ((week % weeklyDecks.length) + weeklyDecks.length) % weeklyDecks.length;
    const keys = game === 'weekly' ? weeklyDecks[index] : decks[game];
    return keys.map((key) => cases[key]);
  }

  function remainingSeconds(deadline, now) {
    return Math.max(0, Math.ceil((deadline - now) / 1000));
  }

  function boot() {
    const panel = document.getElementById('training-panel');
    if (!panel) return;

    const navigation = document.getElementById('training-games');
    const description = document.getElementById('training-description');
    const stage = document.getElementById('training-stage');
    const heading = document.getElementById('training-round');
    const feedback = document.getElementById('training-feedback');
    const choices = document.getElementById('training-choices');
    const next = document.getElementById('training-next');
    const reset = document.getElementById('training-reset');
    const timerControls = document.getElementById('training-timer-controls');
    const timerOutput = document.getElementById('training-timer');
    const extend = document.getElementById('training-extend');
    const untimed = document.getElementById('training-untimed');
    const audio = document.getElementById('training-audio');
    let deadline;
    let tick;
    let deck;
    let game = 'signs';
    let round;
    let correct;
    let attempts;
    let solved;
    let expired;
    let complete;

    function updateTimer() {
      const remaining = remainingSeconds(deadline, Date.now());
      timerOutput.textContent = `${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, '0')}`;
      if (remaining !== 0 || expired) return;

      expired = true;
      clearInterval(tick);
      feedback.textContent = 'انتهى الوقت. زد المدة أو أكمل بدون مؤقت.';
      for (const button of choices.querySelectorAll('button')) button.disabled = true;
      next.disabled = true;
    }

    function render() {
      const card = deck[round];
      heading.textContent = complete ? 'أتممت الجولة' : `${round + 1} من ${deck.length} · ${card.title}`;
      stage.textContent = complete
        ? `${game === 'passport' ? 'أختام المحطات' : game === 'cards' ? 'بطاقات راجعتها' : 'إجابات صحيحة من أول محاولة'}: ${game === 'passport' || game === 'cards' ? deck.length : correct} من ${deck.length}.`
        : card.body;
      choices.replaceChildren();
      next.hidden = complete;
      audio.hidden = game !== 'call' || complete;
      timerControls.hidden = game !== 'escape' || complete;
      if (complete) {
        clearInterval(tick);
        return;
      }

      next.textContent = game === 'cards' && !solved ? 'اقلب البطاقة' : 'تابع';
      next.disabled = expired || (game !== 'cards' && !solved);
      if (game === 'cards') return;

      card.answers.forEach((answer, choice) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'btn btn-outline';
        button.disabled = expired || solved;
        button.textContent = answer;
        button.addEventListener('click', () => answerQuestion(choice, card));
        choices.append(button);
      });
    }

    function answerQuestion(index, card) {
      if (expired || solved) return;
      attempts += 1;
      if (index === card.correct) {
        if (attempts === 1) correct += 1;
        solved = true;
        feedback.textContent = `اختيار مناسب. ${card.explanation}`;
        for (const button of choices.querySelectorAll('button')) button.disabled = true;
        next.disabled = false;
        next.focus();
      } else {
        feedback.textContent = `جرّب تصرفاً آخر. ${card.explanation}`;
      }
    }

    function begin(id, moveFocus) {
      clearInterval(tick);
      audio.pause();
      game = id;
      deck = deckFor(game);
      round = 0;
      correct = 0;
      attempts = 0;
      solved = false;
      expired = false;
      complete = false;
      deadline = Date.now() + escapeSeconds * 1000;
      feedback.textContent = '';
      extend.disabled = false;
      untimed.disabled = false;
      description.textContent = trainingGames.find((entry) => entry.id === game).instruction;
      for (const button of navigation.querySelectorAll('button')) {
        button.setAttribute('aria-pressed', String(button.dataset.game === game));
      }
      if (game === 'escape') {
        updateTimer();
        tick = setInterval(updateTimer, 1000);
      }
      render();
      if (moveFocus) heading.focus();
    }

    for (const entry of trainingGames) {
      const button = document.createElement('button');
      button.className = 'btn btn-outline';
      button.type = 'button';
      button.dataset.game = entry.id;
      button.textContent = entry.title;
      button.addEventListener('click', () => begin(entry.id, true));
      navigation.append(button);
    }

    reset.addEventListener('click', () => begin(game, true));
    next.addEventListener('click', () => {
      if (expired || complete) return;
      if (game === 'cards' && !solved) {
        solved = true;
        const card = deck[round];
        feedback.textContent = `${card.answers[card.correct]}. ${card.explanation}`;
        next.textContent = 'البطاقة التالية';
        return;
      }
      if (!solved) return;
      const isLast = round === deck.length - 1;
      if (!isLast) round += 1;
      complete = isLast;
      solved = false;
      attempts = 0;
      feedback.textContent = isLast ? 'يمكنك إعادة الجولة أو اختيار لعبة أخرى.' : '';
      render();
      heading.focus();
    });
    extend.addEventListener('click', () => {
      deadline = Math.max(Date.now(), deadline) + escapeSeconds * 1000;
      clearInterval(tick);
      expired = false;
      feedback.textContent = 'أضفنا عشر دقائق.';
      tick = setInterval(updateTimer, 1000);
      updateTimer();
      render();
    });
    untimed.addEventListener('click', () => {
      clearInterval(tick);
      expired = false;
      timerOutput.textContent = 'بدون مؤقت';
      feedback.textContent = 'يمكنك إكمال الغرفة بالوقت الذي يناسبك.';
      extend.disabled = true;
      untimed.disabled = true;
      render();
    });
    begin('signs', false);
  }

  if (typeof document !== 'undefined') document.addEventListener('DOMContentLoaded', boot);
  return Object.freeze({ deckFor, remainingSeconds });
})();

if (typeof module === 'object' && module.exports) module.exports = DigitalTraining;
