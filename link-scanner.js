const LinkScanner = (() => {
  const MAX_URL_LENGTH = 8192;
  const MEDIUM_SCORE = 30;
  const HIGH_SCORE = 60;
  const INVALID_CHARACTERS = /[\s\\\u0000-\u001F\u007F]/u;
  const INVISIBLE_FORMATTING = /[\u061C\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/u;
  const MASKED_SCHEME = /^(?:hxxps?\s*[:：]|https?\s*[:：]\s*[/／]\s+[/／]|https?\s*：\s*[/／]{2}|https?:\s*／)/iu;
  const MASKED_HOST_SEPARATOR = /(?:\[\s*(?:[.。．]|dot|نقط[ةه])\s*\]|\(\s*(?:[.。．]|dot|نقط[ةه])\s*\)|\{\s*[.。．]\s*\})/iu;
  const DNS_LABEL = /^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/;
  const SHORTENERS = new Set([
    'bit.ly', 'cutt.ly', 'goo.gl', 'is.gd', 'ow.ly', 'rb.gy', 'rebrand.ly',
    's.id', 'shorturl.at', 't.co', 'tiny.one', 'tinyurl.com', 't.ly'
  ]);
  const REDIRECT_KEYS = new Set([
    'continue', 'destination', 'next', 'redirect', 'redirectto', 'redirecturi',
    'redirecturl', 'return', 'returnto', 'returnurl', 'target', 'url', 'callback', 'goto', 'out', 'forward'
  ]);
  const SENSITIVE_KEYS = new Set([
    'accesstoken', 'authcode', 'idtoken', 'invitecode', 'key', 'otp', 'password', 'refreshtoken',
    'resettoken', 'secret', 'session', 'sessionid', 'token', 'verificationcode'
  ]);
  const REFERENCE_HOSTS = [
    { label: 'haseen', host: 'haseen.gov.sa' },
    { label: 'sama', host: 'sama.gov.sa' },
    { label: 'sdaia', host: 'sdaia.gov.sa' },
    { label: 'nca', host: 'nca.gov.sa' },
    { label: 'cst', host: 'cst.gov.sa' },
    { label: 'my', host: 'my.gov.sa' },
    { label: 'iam', host: 'iam.gov.sa' }
  ];
  const CONFUSABLES = {
    'а': 'a', 'α': 'a', 'в': 'b', 'с': 'c', 'ϲ': 'c', 'ԁ': 'd', 'е': 'e', 'ε': 'e',
    'ɡ': 'g', 'һ': 'h', 'і': 'i', 'ι': 'i', 'ј': 'j', 'κ': 'k', 'ӏ': 'l', 'ⅼ': 'l',
    'м': 'm', 'ո': 'n', 'о': 'o', 'ο': 'o', 'р': 'p', 'ρ': 'p', 'ѕ': 's', 'т': 't',
    'τ': 't', 'υ': 'u', 'ν': 'v', 'х': 'x', 'χ': 'x', 'у': 'y', 'γ': 'y', 'ԝ': 'w',
    '0': 'o', '1': 'l', '3': 'e', '5': 's', '7': 't'
  };
  const SERVICE_TERMS = new Set([
    'account', 'auth', 'confirmation', 'gov', 'login', 'payment', 'portal', 'sso', 'secure',
    'signin', 'update', 'verification', 'verify', 'دخول', 'التحقق', 'تحقق', 'حساب', 'دفع', 'سداد'
  ]);
  const WORD_GROUPS = [
    {
      words: ['login', 'signin', 'verify', 'otp', 'password', 'secure', 'دخول', 'تحقق', 'التحقق', 'حساب'],
      finding: 'ظهرت كلمات مرتبطة بتسجيل الدخول أو التحقق. انتبه إذا طلب المصدر منك إدخال بيانات.',
      weight: 8
    },
    {
      words: ['claim', 'reward', 'prize', 'bonus', 'جائزة', 'مكافأة', 'هدية'],
      finding: 'ظهرت كلمات مرتبطة بالجوائز أو المكافآت. تحقق من مصدر العرض.',
      weight: 8
    },
    {
      words: ['billing', 'checkout', 'payment', 'wallet', 'refund', 'دفع', 'سداد', 'محفظة', 'فاتورة'],
      finding: 'توجد كلمات مرتبطة بالدفع أو الفواتير. تحقق من أن الطلب موجود في حسابك المعتاد.',
      weight: 7
    },
    {
      words: ['track', 'tracking', 'parcel', 'delivery', 'شحن', 'شحنة', 'توصيل'],
      finding: 'ظهرت كلمات مرتبطة بالشحن أو التتبع. تحقق من الرابط عبر شركة الشحن.',
      weight: 6
    }
  ];

  function invalidResult(reason, suspiciousFormat = false) {
    return {
      valid: false,
      riskLevel: 'unassessable',
      riskScore: null,
      suspiciousFormat,
      findings: [reason],
      notes: [],
      protocol: '',
      hostname: '',
      paramCount: 0,
      shareableUrl: ''
    };
  }

  function canonicalHostname(hostname) {
    return hostname.toLowerCase().replace(/\.$/, '');
  }

  function isNonPublicHost(hostname, ipv4, ipv6) {
    if (ipv4) {
      const [first, second] = hostname.split('.').map(Number);
      return first === 0 || first === 10 || first === 127 || first >= 224 ||
        (first === 100 && second >= 64 && second <= 127) ||
        (first === 169 && second === 254) ||
        (first === 172 && second >= 16 && second <= 31) ||
        (first === 192 && second === 168) ||
        (first === 198 && (second === 18 || second === 19));
    }

    if (ipv6) {
      return hostname === '[::]' || hostname === '[::1]' || /^\[(?:fc|fd|fe[89ab]|ff|::ffff:)/.test(hostname);
    }

    return hostname === 'localhost' || /\.(?:localhost|local|internal|home\.arpa)$/.test(hostname);
  }

  function hasMixedScriptLabel(hostname) {
    const scripts = [
      /\p{Script=Latin}/u, /\p{Script=Cyrillic}/u, /\p{Script=Greek}/u,
      /\p{Script=Arabic}/u, /\p{Script=Hebrew}/u
    ];
    return hostname.split(/[.。．｡]/u).some((label) =>
      scripts.filter((script) => script.test(label)).length > 1
    );
  }

  function decodeUrlText(value) {
    try {
      return decodeURIComponent(value);
    } catch {
      return value;
    }
  }

  function hostWithin(hostname, base) {
    return hostname === base || hostname.endsWith(`.${base}`);
  }

  // Decode individual ASCII A-labels for analysis only. URL still supplies the canonical host.
  function decodeDnsLabel(label) {
    if (!label.startsWith('xn--')) return label;

    const encoded = label.slice(4);
    const delimiter = encoded.lastIndexOf('-');
    const codePoints = Array.from(encoded.slice(0, Math.max(0, delimiter)), (char) => char.codePointAt(0));
    let position = delimiter + 1;
    let index = 0;
    let point = 128;
    let bias = 72;

    while (position < encoded.length) {
      const initial = index;
      let weight = 1;
      for (let step = 36; ; step += 36) {
        if (position === encoded.length) return label;
        const char = encoded.charCodeAt(position++);
        const digit = char >= 97 && char <= 122 ? char - 97 : char >= 48 && char <= 57 ? char - 22 : 36;
        if (digit >= 36) return label;
        index += digit * weight;
        if (!Number.isSafeInteger(index)) return label;
        const limit = Math.min(26, Math.max(1, step - bias));
        if (digit < limit) break;
        weight *= 36 - limit;
        if (!Number.isSafeInteger(weight)) return label;
      }

      const count = codePoints.length + 1;
      let delta = Math.floor((index - initial) / (initial === 0 ? 700 : 2));
      delta += Math.floor(delta / count);
      bias = 0;
      while (delta > 455) {
        delta = Math.floor(delta / 35);
        bias += 36;
      }
      bias += Math.floor(36 * delta / (delta + 38));
      point += Math.floor(index / count);
      index %= count;
      if (point > 0x10ffff || (point >= 0xd800 && point <= 0xdfff)) return label;
      codePoints.splice(index++, 0, point);
    }
    return String.fromCodePoint(...codePoints);
  }

  function skeleton(label) {
    return [...label.normalize('NFKD').toLowerCase().replace(/\p{Mark}/gu, '')]
      .map((letter) => CONFUSABLES[letter] || letter)
      .join('');
  }

  function hasSingleEdit(value, reference) {
    if (value === reference || Math.abs(value.length - reference.length) > 1) return false;
    if (value.length === reference.length) {
      const differences = Array.from(value).reduce((count, char, index) => count + Number(char !== reference[index]), 0);
      return differences === 1;
    }
    const [longer, shorter] = value.length > reference.length ? [value, reference] : [reference, value];
    for (let offset = 0; offset < longer.length; offset += 1) {
      if (longer.slice(0, offset) + longer.slice(offset + 1) === shorter) return true;
    }
    return false;
  }

  function officialImitation(hostname, readableLabels, serviceContext) {
    const segments = readableLabels.flatMap((label) => label.split('-')).filter(Boolean);
    const skeletons = segments.map(skeleton);
    const alternatives = REFERENCE_HOSTS.filter((reference) => !hostWithin(hostname, reference.host));
    if (alternatives.some((reference) => `.${hostname}.`.includes(`.${reference.host}.`))) return 'embedded';
    if (alternatives.some((reference) =>
      segments.some((label, index) => label !== reference.label && skeletons[index] === reference.label)
    )) return 'confusable';
    if (serviceContext) {
      for (const reference of alternatives) {
        if (reference.label.length >= 4 && segments.includes(reference.label)) return 'off-host';
        if (reference.label.length >= 5 && segments.some((label) => hasSingleEdit(label, reference.label))) {
          return 'near-match';
        }
      }
    }
    return '';
  }

  function redirectSignal(value, source) {
    let target = value.trim();
    for (let depth = 0; depth <= 2; depth += 1) {
      if (/^(?:https?:\/\/|\/\/)/i.test(target) && !INVALID_CHARACTERS.test(target)) {
        try {
          const parsed = new URL(target, source.origin);
          if (canonicalHostname(parsed.hostname) !== canonicalHostname(source.hostname) ||
              parsed.protocol !== source.protocol || parsed.port !== source.port) return depth + 1;
        } catch {
          return 0;
        }
      }
      const decoded = decodeUrlText(target);
      if (decoded === target) return 0;
      target = decoded;
    }
    return 0;
  }

  function inspectUrl(rawInput) {
    if (typeof rawInput !== 'string' || rawInput.length > MAX_URL_LENGTH) {
      return invalidResult(`أدخل رابطاً نصياً لا يتجاوز ${MAX_URL_LENGTH} حرفاً.`);
    }

    const input = rawInput.trim();
    if (!input) {
      return invalidResult('أدخل أو الصق رابطاً أولاً.');
    }
    const hostText = input.replace(/^https?:\/\/|^\/\//iu, '').split(/[/?#]/u, 1)[0];
    if (MASKED_SCHEME.test(input) || MASKED_HOST_SEPARATOR.test(hostText)) {
      return invalidResult('يبدو أن صيغة عنوان الويب مموّهة. تحقّق من الجهة عبر عنوان تعرفه.', true);
    }
    if (INVALID_CHARACTERS.test(input) || INVISIBLE_FORMATTING.test(rawInput)) {
      return invalidResult('يحتوي الرابط على مسافات داخلية أو محارف غير مرئية أو غير صالحة.',
        INVISIBLE_FORMATTING.test(rawInput) || hostText.includes('\\'));
    }

    const explicitProtocol = input.match(/^(https?):\/\//i);
    const hasScheme = /^[a-z][a-z\d+.-]*:/i.test(input);
    const startsWithHostAndPort = /^(?:[^\s:/?#@]+\.[^\s:/?#@]+|localhost):\d+(?:[/?#]|$)/i.test(input);
    if (!explicitProtocol && hasScheme && !startsWithHostAndPort) {
      return invalidResult('استخدم رابط ويب يبدأ بـ HTTP أو HTTPS، أو أدخل اسم النطاق مباشرةً.');
    }

    const authorityAndPath = explicitProtocol ? input.slice(explicitProtocol[0].length) : input.replace(/^\/\//, '');
    const authority = authorityAndPath.split(/[/?#]/, 1)[0];
    if (!authority) {
      return invalidResult('اسم النطاق غير موجود في الرابط.');
    }

    let parsed;
    try {
      parsed = new URL(explicitProtocol ? input : `https://${authorityAndPath}`);
    } catch {
      return invalidResult('تعذر قراءة عنوان الرابط. تحقق من كتابة النطاق والبروتوكول.');
    }

    const hostname = canonicalHostname(parsed.hostname);
    const ipv4 = /^(?:\d{1,3}\.){3}\d{1,3}$/.test(hostname);
    const ipv6 = hostname.startsWith('[');
    const labels = hostname.split('.');
    const hostnameIsValid = hostname.length <= 253 && labels.every((label) => DNS_LABEL.test(label)) &&
      (labels.length > 1 || hostname === 'localhost');
    if (!ipv4 && !ipv6 && !hostnameIsValid) {
      return invalidResult('أدخل اسم نطاق كاملاً أو عنوان IP صالحاً لفحصه.');
    }

    const authorityHasUserInfo = authority.includes('@');
    const rawHostname = authority.slice(authority.lastIndexOf('@') + 1).replace(/:\d+$/, '');
    const decodedHostname = decodeUrlText(rawHostname);
    const readableLabels = ipv4 || ipv6 ? [] : labels.map(decodeDnsLabel);
    const readableHostname = readableLabels.join('.');
    const nonPublic = isNonPublicHost(hostname, ipv4, ipv6);
    const findings = [];
    const notes = [];
    let riskScore = 0;
    function addFinding(weight, finding) {
      riskScore += weight;
      findings.push(finding);
    }

    if (parsed.protocol === 'http:') {
      addFinding(20, 'يستخدم الرابط HTTP غير المشفر. تجنب إدخال أي بيانات حساسة.');
    } else if (explicitProtocol) {
      notes.push('يستخدم الرابط اتصال HTTPS المشفر. تحقّق من هوية الجهة عبر قناتها الرسمية.');
    } else {
      notes.push('لم يحدد الرابط بروتوكولاً. استُخدم HTTPS لقراءة بنيته محلياً.');
    }

    if (authorityHasUserInfo) {
      addFinding(60, 'توجد معلومات مستخدم قبل علامة @ في عنوان المضيف. الوجهة الفعلية هي المضيف المعروض.');
    }
    if (ipv4 || ipv6) {
      addFinding(32, 'يستخدم الرابط عنوان IP مباشراً عوضاً عن اسم نطاق.');
    }
    if (ipv4 && canonicalHostname(rawHostname) !== hostname) {
      addFinding(28, 'استُخدمت كتابة غير معتادة لعنوان IPv4. يظهر عنوانه المعياري في خانة المضيف.');
    }
    if (nonPublic) {
      addFinding(16, 'يشير العنوان إلى مضيف محلي أو نطاق يُستخدم عادةً داخل شبكة خاصة.');
    }
    if (/%|[。．｡]/u.test(rawHostname)) {
      addFinding(15, 'توجد أحرف مرمزة أو فواصل غير معتادة في عنوان المضيف.');
    }
    if (parsed.port) {
      addFinding(8, 'يستخدم الرابط منفذاً غير افتراضي. تحقق من أنه المنفذ المتوقع للجهة.');
    }
    if (hasMixedScriptLabel(decodedHostname) || hasMixedScriptLabel(readableHostname)) {
      addFinding(32, 'تجمع إحدى تسميات المضيف بين أنظمة كتابة مختلفة، وقد تتشابه بعض الأحرف بصرياً.');
    } else if (labels.some((label) => label.startsWith('xn--'))) {
      notes.push('اسم نطاق دولي. قارن اسم المضيف بالقناة الرسمية، فقد تتشابه بعض الأحرف بصرياً.');
    }
    if (SHORTENERS.has(hostname.replace(/^www\./, ''))) {
      addFinding(32, 'يستخدم الرابط خدمة اختصار وقد تكون الوجهة الفعلية مختلفة عن المضيف المعروض.');
    }
    if (!ipv4 && !ipv6 && labels.length >= 5) {
      addFinding(8, 'يحتوي اسم المضيف على عدة مستويات فرعية. اقرأه كاملاً للتحقق من الجهة.');
    }

    const officialSuffix = /\.(?:gov|edu)\.sa$/.test(hostname);
    if (!officialSuffix && /(?:^|[.-])(?:gov|edu)[.-]sa(?:[.-]|$)/.test(hostname)) {
      addFinding(40, 'يظهر امتداد حكومي أو تعليمي سعودي داخل الاسم، بينما ينتهي المضيف بامتداد مختلف.');
    } else if (officialSuffix) {
      notes.push('ينتهي اسم المضيف بامتداد حكومي أو تعليمي سعودي. تحقق من اسم الجهة والمسار عبر قناة رسمية.');
    }

    let paramCount = 0;
    let externalRedirect = 0;
    let sensitiveParameter = false;
    const parameterNames = [];
    for (const [name, value] of parsed.searchParams) {
      paramCount += 1;
      parameterNames.push(name);
      const parameterKey = name.toLowerCase().replace(/[_-]/g, '');
      if (REDIRECT_KEYS.has(parameterKey)) {
        externalRedirect = Math.max(externalRedirect, redirectSignal(value, parsed));
      }
      if (SENSITIVE_KEYS.has(parameterKey)) sensitiveParameter = true;
    }
    if (externalRedirect) {
      addFinding(18, 'يتضمن عنوان الرابط معاملاً يشير إلى أصل آخر. تحقّق من الوجهة عبر الجهة الرسمية.');
      if (externalRedirect > 1) {
        addFinding(15, 'ظهرت الوجهة البديلة بعد فك ترميز إضافي. لم يفتحها الفاحص.');
      }
    }
    if (paramCount >= 8 || input.length > 250) {
      notes.push('الرابط طويل أو يحتوي على معاملات كثيرة. راجع المضيف والمسار مع الجهة المعنية.');
    }
    if (sensitiveParameter) {
      notes.push('تشير أسماء بعض المعاملات إلى بيانات دخول أو جلسة. شارك عنوان الموقع وحده لحماية تلك البيانات.');
    }

    const text = `${readableHostname || decodedHostname} ${decodeUrlText(parsed.pathname)} ${parameterNames.join(' ')}`;
    const words = new Set(text.normalize('NFKC').toLowerCase().replace(/\p{Mark}/gu, '').match(/[\p{L}\p{N}]+/gu));
    const serviceContext = [...words].some((word) => SERVICE_TERMS.has(word));
    const imitation = officialImitation(hostname, readableLabels, serviceContext);
    if (imitation === 'embedded') {
      addFinding(42, 'يظهر عنوان جهة معروفة داخل اسم المضيف، لكن المقصد خارج نطاق الجهة.');
    } else if (imitation === 'confusable' || imitation === 'near-match') {
      addFinding(38, 'يشبه جزء من اسم المضيف اسم جهة سعودية مرجعية. افتح قناتها من عنوان تحفظه.');
    } else if (imitation === 'off-host') {
      addFinding(30, 'يجمع عنوان المضيف اسماً لجهة سعودية مع طلب مرتبط بخدمة أو حساب، على نطاق مختلف.');
    }
    if (externalRedirect && serviceContext && !parameterNames.some((name) => ['client_id', 'code_challenge'].includes(name))) {
      addFinding(12, 'اجتمع طلب خدمة أو تسجيل دخول مع إشارة انتقال إلى أصل آخر.');
    }
    for (const group of WORD_GROUPS) {
      if (group.words.some((word) => words.has(word))) {
        addFinding(group.weight, group.finding);
      }
    }

    return {
      valid: true,
      riskLevel: riskScore >= HIGH_SCORE ? 'high' : riskScore >= MEDIUM_SCORE ? 'medium' : 'low',
      riskScore: Math.min(100, riskScore),
      suspiciousFormat: false,
      findings,
      notes,
      protocol: parsed.protocol.slice(0, -1).toUpperCase(),
      hostname,
      paramCount,
      shareableUrl: nonPublic ? '' : parsed.origin
    };
  }

  return Object.freeze({ inspectUrl, MAX_URL_LENGTH });
})();

if (typeof module === 'object' && module.exports) {
  module.exports = LinkScanner;
}
