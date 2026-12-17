(() => {
  const $ = (id) => document.getElementById(id);
  // Use the white interface regardless of saved or system color scheme.
  document.documentElement.dataset.theme = 'light';
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', '#ffffff');

  // Keep the packaged app's allowlist intact while updating official web references.
  if (!document.querySelector('script[src="native-bridge.js"]')) {
    for (const link of document.querySelectorAll('a[data-web-route]')) {
      link.href = link.dataset.webRoute;
      if (link.dataset.webLabel) link.textContent = link.dataset.webLabel;
      const websiteReference = link.closest('[data-web-only]');
      if (websiteReference) websiteReference.hidden = false;
    }
  }

  const loadNote = $('site-load-note');
  const scannerMissing = typeof LinkScanner === 'undefined' || typeof LinkIntelligence === 'undefined' ||
    typeof handleUrlAnalysis !== 'function';
  const styleMissing = [...document.querySelectorAll('link[rel="stylesheet"]')].some((link) => {
    try {
      return !link.sheet?.cssRules.length;
    } catch (_) {
      return true;
    }
  });
  if (loadNote && (scannerMissing || styleMissing)) {
    loadNote.textContent = scannerMissing
      ? 'تعذّر تحميل أداة فحص الروابط. أعد تحميل الصفحة، أو تحقّق من الجهة عبر قناة تعرفها.'
      : 'تعذّر تحميل بعض ملفات التنسيق. يمكنك استخدام الفاحص وقراءة الإرشادات.';
    loadNote.hidden = false;
  }

  const menu = $('site-menu-toggle');
  const navigation = $('site-navigation');
  const compact = matchMedia('(max-width: 56rem)');

  function updateMenu(expanded) {
    menu.setAttribute('aria-expanded', String(expanded));
    navigation.classList.toggle('navigation-open', expanded);
    navigation.hidden = compact.matches && !expanded;
  }

  function resetMenu() {
    menu.hidden = !compact.matches;
    updateMenu(false);
  }

  resetMenu();
  if (compact.addEventListener) compact.addEventListener('change', resetMenu);
  else compact.addListener(resetMenu);

  menu.addEventListener('click', () => updateMenu(menu.getAttribute('aria-expanded') !== 'true'));
  menu.addEventListener('keydown', closeMenuWithEscape);
  navigation.addEventListener('keydown', closeMenuWithEscape);
  navigation.addEventListener('click', (event) => {
    const item = event.target.closest('a[href^="#"]');
    if (!item || !compact.matches) return;
    const destination = $(item.hash.slice(1));
    if (destination && !destination.hasAttribute('tabindex')) destination.tabIndex = -1;
    updateMenu(false);
    destination?.focus({preventScroll: true});
  });

  function closeMenuWithEscape(event) {
    if (event.key !== 'Escape' || !compact.matches || navigation.hidden) return;
    updateMenu(false);
    menu.focus();
  }

  const tour = $('welcome-tour');
  const start = $('start-tour');
  if (!tour?.showModal) return;

  const steps = [
    ['ابدأ بالرابط', 'انسخ الرابط من الرسالة والصقه في الفاحص. يعرض لك الموقع ما رصده في الرابط.'],
    ['اقرأ المؤشرات', 'افتح تفاصيل النتيجة لتعرف سبب التنبيه. تحقّق من الجهة عبر قناة تعرفها حتى إذا لم تجد مؤشرات واضحة.'],
    ['جرّب الواجهة المبسّطة', 'في الواجهة المبسّطة أزرار أكبر. يمكنك سماع النتيجة إذا كان جهازك يحتوي على صوت عربي.']
  ];
  const heading = $('tour-title');
  const next = $('tour-next');
  const back = $('tour-back');
  let step = 0;

  function renderStep() {
    const [title, description] = steps[step];
    $('tour-position').textContent = `الخطوة ${step + 1} من ${steps.length}`;
    heading.textContent = title;
    $('tour-description').textContent = description;
    back.hidden = step === 0;
    next.textContent = step === steps.length - 1 ? 'انتقل إلى الفحص' : 'التالي';
    heading.focus();
  }

  start.hidden = false;
  start.addEventListener('click', () => {
    step = 0;
    tour.showModal();
    renderStep();
  });
  $('tour-close').addEventListener('click', () => tour.close());
  next.addEventListener('click', () => {
    if (step === steps.length - 1) {
      tour.close('scan');
      $('urlInput').focus();
      return;
    }
    step += 1;
    renderStep();
  });
  back.addEventListener('click', () => {
    step -= 1;
    renderStep();
  });
})();
