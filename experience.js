(() => {
  const $ = (id) => document.getElementById(id);
  const themeButtons = document.querySelectorAll('[data-theme-toggle]');
  const systemTheme = matchMedia('(prefers-color-scheme: dark)');
  const themeKey = 'la_tankhade_theme_v1';
  let chosenTheme;

  function applyTheme(dark) {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    for (const button of themeButtons) button.setAttribute('aria-pressed', String(dark));
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#20172c' : '#f5effc');
    document.dispatchEvent(new Event('themechange'));
  }

  function followSystemTheme() {
    if (!['dark', 'light'].includes(chosenTheme)) applyTheme(systemTheme.matches);
  }

  try { chosenTheme = localStorage.getItem(themeKey); } catch (_) {}
  if (chosenTheme === 'dark' || chosenTheme === 'light') applyTheme(chosenTheme === 'dark');
  else followSystemTheme();
  if (systemTheme.addEventListener) systemTheme.addEventListener('change', followSystemTheme);
  else systemTheme.addListener(followSystemTheme);

  for (const button of themeButtons) {
    button.addEventListener('click', () => {
      const dark = button.getAttribute('aria-pressed') !== 'true';
      chosenTheme = dark ? 'dark' : 'light';
      try { localStorage.setItem(themeKey, chosenTheme); } catch (_) {}
      applyTheme(dark);
    });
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
    ['ابدأ بالرابط', 'انسخ الرابط من الرسالة والصقه في الفاحص. تظهر المؤشرات على جهازك.'],
    ['اقرأ المؤشرات', 'اطّلع على السبب من تفاصيل النتيجة. تحقّق من الجهة عبر قناة تعرفها حتى عند انخفاض المؤشرات.'],
    ['اختر طريقة المساعدة', 'تتيح الواجهة المبسّطة أزراراً أكبر وقراءة النتيجة عندما يتوفر صوت عربي محلي.']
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
