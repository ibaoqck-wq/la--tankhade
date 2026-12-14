const LatenkhadeVoiceCommands = (() => {
  const MAX_TEXT = 80;
  const UNSAFE = /(?:^|\s)(?:لا|ما|مو|مب|مش|ماني|مابي|ماابي|مابغي|ماابغي|لاتفحص\p{L}*|لاتشيك\p{L}*|لاتبحث\p{L}*|لاتفتح\p{L}*|لاتقرا\p{L}*|لاتوقف\p{L}*|افتح|افتحي|فتح|ارسل|ارسلي|ارسال|شارك|شاركي|مشاركه|حمل|حملي|تحميل)(?=\s|$)/u;
  const INTENTS = [
    ['scan', /^(?:(?:افحص|افحصي|فحص|شيك|شيكي|ابحث|ابحثي|بحث|تاكد|تاكدي|تحقق|تحققي)(?: لي)?(?: (?:عن|علي|على|من))?(?: (?:هذا|هاذا))? (?:(?:ال)?(?:رابط|لينك|موقع)|هالرابط|هالموقع)|افحص|افحصي|هل (?:(?:هذا|هاذا) )?(?:الرابط|الموقع) امن)$/u],
    ['read', /^(?:(?:اقرا|اقري|قول|قولي|اسمع|اسمعني|سمعني|اعد|اعيدي|عيد|عيدي|وش|ايش|شنو)(?: لي)? (?:ال)?(?:نتيجه|قراءه)|وش طلعت النتيجه)$/u],
    ['help', /^(?:ساعد(?:ني|يني|ونا)|مساعده|احتاج مساعده|كيف (?:استخدم|استعمل) (?:الموقع|هالموقع)|(?:وش|ايش|شنو) اسوي)$/u],
    ['stop', /^(?:اسكت|اسكتي|(?:اوقف|اوقفي|وقف|وقفي|وقفوا)(?: لي)? (?:ال)?(?:صوت|قراءه))$/u]
  ];

  function normalize(raw) {
    if (typeof raw !== 'string' || raw.length > MAX_TEXT || /[\p{Cc}\p{Cf}]/u.test(raw)) return '';
    return raw.normalize('NFKC').replace(/[\p{M}\u0640]/gu, '')
      .replace(/[أإآٱ]/gu, 'ا').replace(/ى/gu, 'ي').replace(/ة/gu, 'ه')
      .replace(/[.,!?؟،؛:…]+/gu, ' ').replace(/\s+/gu, ' ').trim();
  }

  function intentFor(text) {
    if (!text || UNSAFE.test(text)) return '';
    const command = text
      .replace(/^(?:(?:ممكن|طيب|ياليت|يا ليت|لو سمحت|لو سمحتي|تكفي|تكفين|ابي|ابغي|ابغا|اريد|بغيت|بالله) ){1,3}/u, '')
      .replace(/ (?:لو سمحت|لو سمحتي|تكفي|تكفين|بالله|الحين|دحين|الان)$/u, '');
    return INTENTS.find(([, pattern]) => pattern.test(command))?.[0] || '';
  }

  function choose(alternatives) {
    const raw = Array.isArray(alternatives) ? alternatives.slice(0, 3) : [];
    const heard = raw.find((text) => typeof text === 'string' && text.trim()) || '';
    const normalized = raw.map(normalize);
    const primary = intentFor(normalize(heard));
    const blocked = normalized.some((text) => UNSAFE.test(text));
    const disagreement = primary && normalized.some((text) => {
      const candidate = intentFor(text);
      return candidate && candidate !== primary;
    });
    return { intent: blocked || disagreement ? '' : primary, heard: heard.slice(0, MAX_TEXT) };
  }

  return Object.freeze({ choose });
})();

if (typeof module === 'object' && module.exports) module.exports = LatenkhadeVoiceCommands;
