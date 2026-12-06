const LinkScanner = (() => {
  const MAX_URL_LENGTH = 8192;
  const INVALID_CHARACTERS = /[\s\\\u0000-\u001F\u007F]/u;
  const INVISIBLE_FORMATTING = /[\u061C\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/u;
  const DNS_LABEL = /^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/;
  const SHORTENERS = new Set([
    'bit.ly', 'cutt.ly', 'goo.gl', 'is.gd', 'ow.ly', 'rb.gy', 'rebrand.ly', 't.co', 'tinyurl.com'
  ]);
  const REDIRECT_KEYS = new Set([
    'continue', 'destination', 'next', 'redirect', 'redirectto', 'redirecturi',
    'redirecturl', 'return', 'returnto', 'returnurl', 'target', 'url'
  ]);
  const SENSITIVE_KEYS = new Set([
    'accesstoken', 'authcode', 'idtoken', 'invitecode', 'key', 'otp', 'password', 'refreshtoken',
    'resettoken', 'secret', 'session', 'sessionid', 'token', 'verificationcode'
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
      words: ['track', 'tracking', 'parcel', 'delivery', 'شحن', 'شحنة', 'توصيل'],
      finding: 'ظهرت كلمات مرتبطة بالشحن أو التتبع. تحقق من الرابط عبر شركة الشحن.',
      weight: 6
    }
  ];

  function invalidResult(reason) {
    return {
      valid: false,
      riskScore: null,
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

  function pointsToDifferentHost(value, origin, hostname) {
    try {
      const target = new URL(value, origin);
      return ['http:', 'https:'].includes(target.protocol) && canonicalHostname(target.hostname) !== hostname;
    } catch {
      return false;
    }
  }

  function inspectUrl(rawInput) {
    if (typeof rawInput !== 'string' || rawInput.length > MAX_URL_LENGTH) {
      return invalidResult(`أدخل رابطاً نصياً لا يتجاوز ${MAX_URL_LENGTH} حرفاً.`);
    }

    const input = rawInput.trim();
    if (!input) {
      return invalidResult('أدخل أو الصق رابطاً أولاً.');
    }
    if (INVALID_CHARACTERS.test(input) || INVISIBLE_FORMATTING.test(rawInput)) {
      return invalidResult('يحتوي الرابط على مسافات داخلية أو محارف غير مرئية أو غير صالحة.');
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
    if (hasMixedScriptLabel(decodedHostname)) {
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
    if (!officialSuffix && /(?:^|\.)(?:gov|edu)\.sa\./.test(hostname)) {
      addFinding(40, 'يظهر امتداد حكومي أو تعليمي سعودي داخل الاسم، بينما ينتهي المضيف بامتداد مختلف.');
    } else if (officialSuffix) {
      notes.push('ينتهي اسم المضيف بامتداد حكومي أو تعليمي سعودي. تحقق من اسم الجهة والمسار عبر قناة رسمية.');
    }

    let paramCount = 0;
    let externalRedirect = false;
    let sensitiveParameter = false;
    const parameterNames = [];
    for (const [name, value] of parsed.searchParams) {
      paramCount += 1;
      parameterNames.push(name);
      const parameterKey = name.toLowerCase().replace(/[_-]/g, '');
      if (!externalRedirect && REDIRECT_KEYS.has(parameterKey) && pointsToDifferentHost(value, parsed.origin, hostname)) {
        externalRedirect = true;
      }
      if (SENSITIVE_KEYS.has(parameterKey)) sensitiveParameter = true;
    }
    if (externalRedirect) {
      addFinding(18, 'يتضمن عنوان الرابط معاملاً قد يشير إلى مضيف آخر. تحقّق من الوجهة عبر الجهة الرسمية.');
    }
    if (paramCount >= 8 || input.length > 250) {
      notes.push('الرابط طويل أو يحتوي على معاملات كثيرة. راجع المضيف والمسار مع الجهة المعنية.');
    }
    if (sensitiveParameter) {
      notes.push('تشير أسماء بعض المعاملات إلى بيانات دخول أو جلسة. شارك عنوان الموقع وحده لحماية تلك البيانات.');
    }

    const text = `${decodedHostname} ${decodeUrlText(parsed.pathname)} ${parameterNames.join(' ')}`;
    const words = new Set(text.normalize('NFKC').toLowerCase().replace(/\p{Mark}/gu, '').match(/[\p{L}\p{N}]+/gu));
    for (const group of WORD_GROUPS) {
      if (group.words.some((word) => words.has(word))) {
        addFinding(group.weight, group.finding);
      }
    }

    return {
      valid: true,
      riskScore: Math.min(100, riskScore),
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
