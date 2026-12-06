const LinkScanner = (() => {
  const MAX_URL_LENGTH = 8192;
  const domainBoundary = typeof require === 'function' && typeof module === 'object' && module.exports
    ? require('./domain-boundaries.js').domainBoundary
    : typeof DomainBoundaries === 'undefined' ? () => null : DomainBoundaries.domainBoundary;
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
    'continue', 'dest', 'destination', 'next', 'redirect', 'redirectto', 'redirecturi',
    'redirecturl', 'return', 'returnto', 'returnurl', 'target', 'url', 'callback', 'goto', 'out', 'forward', 'returnuri'
  ]);
  const SENSITIVE_KEYS = new Set([
    'accesstoken', 'authcode', 'idtoken', 'invitecode', 'key', 'otp', 'password', 'refreshtoken',
    'resettoken', 'secret', 'session', 'sessionid', 'token', 'verificationcode'
  ]);
  // Reference domains indicate identity boundaries only. They do not establish page or redirect safety.
  const REFERENCES = [
    ['haseen.gov.sa', 'haseen'], ['sama.gov.sa', 'sama'], ['sdaia.gov.sa', 'sdaia'],
    ['nca.gov.sa', 'nca'], ['cst.gov.sa', 'cst'], ['my.gov.sa', 'my'], ['iam.gov.sa', 'iam', 'nafath', 'نفاذ'],
    ['absher.sa', 'absher', 'ابشر'], ['splonline.com.sa', 'splonline', 'saudipost', 'سبل']
  ];
  const SENSITIVE_ACTIONS = terms('activate activation approve approval authorize claim confirm confirmation enter login logon password reauthenticate reconnect recover recovery redeem redemption release renew renewal reset restore resume signin submit unlock update validate validation verification verify تفعيل تفعل اكد اكدوا اكمال استلام استعاده استرجاع استرداد تجديد تحديث تحقق التحقق تاكيد تسجيل توثيق سداد تسديد دفع ادفع سدّد ادخل وافق دخول الدخول');
  const SENSITIVE_SUBJECTS = terms('access account award benefit billing bonus card credential details disbursement entitlement fee identity invoice member otp payout payment pin prize profile refund reward session settlement transfer wallet حساب الحساب حسابك هويه الهويه هويتك بيانات بياناتك رمز الرمز تحقق المرور بطاقه البطاقه بطاقتك فاتوره الفاتوره رسوم الرسوم مبلغ المبلغ جائزه الجائزه مكافاه المكافاه مستحقات دفع سداد');
  const CONTEXT_TERMS = terms('address appointment delivery dispatch membership notification package parcel pending record shipment status tracking transaction urgent عنوان العنوان شحن الشحن شحنه الشحنه طرد الطرد توصيل التوصيل معلق عاجل الحين');
  const REFERENCE_PATHS = terms('about api article articles blog catalog catalogue collections docs documentation download downloads faq glossary guide guides handbook help kb knowledge learning library manual notes reference releases research sample samples syllabus technical training tutorial tutorials ارشادات الارشادات تعليم تعليمات دليل الدليل توعويه التوعيه مكتبه امثله');
  const EXECUTABLE_FILE = /\.(?:apk|appimage|bat|cmd|com|dmg|exe|hta|iso|msi|msix|pkg|ps1|scr|vbs|xapk)$/i;
  const PATH_REDIRECT = /(?:^|\/)(?:go|out|redirect|forward)\/((?:https?:\/\/|\/\/).+)$/i;
  const DISGUISED_FILE = /\.(?:docx?|jpeg|jpe?g|pdf|png|txt|xlsx?)\.[a-z\d]+$/i;
  const CAMOUFLAGED_SUFFIX = /(?:^|[.-])(?:gov|edu|com|net|org)[.-]sa(?:[.-]|$)/i;
  const HOST_SEPARATORS = /[。．｡]/u;
  const SCRIPT_TESTS = [/\p{Script=Latin}/u, /\p{Script=Cyrillic}/u, /\p{Script=Greek}/u,
    /\p{Script=Arabic}/u, /\p{Script=Hebrew}/u];
  const NO_REPUTATION = Object.freeze({ status: 'not-checked' });

  const evidenceText = {
    'userinfo': 'توجد معلومات قبل علامة @. الوجهة هي اسم المضيف بعد العلامة، وقد تختلف عما يوحي به الجزء الأول.',
    'ip-literal': 'يستخدم الرابط عنوان IP مباشراً. لا يمكن استنتاج الجهة من اسم نطاق لهذا العنوان.',
    'obscured-ip': 'كُتب عنوان IP بطريقة تخفي صيغته المعتادة. يعرض الفاحص صيغة العنوان المعيارية.',
    'private-host': 'يشير العنوان إلى وجهة محلية أو خاصة أو مخصصة للتوثيق. لم يحاول الفاحص الاتصال بها.',
    'encoded-host': 'يحتوي اسم المضيف على ترميز أو فواصل بديلة. يعرض الفاحص اسم المضيف المعياري.',
    'unexpected-port': 'يستخدم الرابط منفذاً غير افتراضي. تحقّق من أن الجهة تتوقع استخدامه.',
    'http': 'يستخدم الرابط HTTP غير المشفّر. تجنّب إدخال البيانات حتى عند معرفة الجهة.',
    'embedded-reference': 'يظهر عنوان جهة معروفة داخل اسم المضيف، بينما يقع النطاق الفعلي خارج نطاق تلك الجهة.',
    'reference-lookalike': 'يشبه اسم المضيف اسماً لجهة مرجعية، مع اختلاف في الأحرف أو طريقة كتابتها.',
    'near-reference': 'يشبه تهجّي النطاق اسم جهة معروفة ويظهر بجانبه طلب خدمة أو حساب.',
    'paired-actions': 'يتضمن المسار خطوات متعددة مرتبطة بإجراءات حساسة. تحقق من أن الطلب صادر من القناة التي تستخدمها عادةً.',
    'off-domain-brand': 'يظهر اسم جهة مرجعية في المضيف على نطاق آخر، ويصاحبه سياق خدمة أو حساب.',
    'mixed-script': 'تستخدم إحدى تسميات المضيف أحرفاً متشابهة من أنظمة كتابة مختلفة.',
    'embedded-suffix': 'يظهر امتداد سعودي داخل اسم المضيف في موضع لا يحدد النطاق الفعلي.',
    'hidden-text': 'تظهر محارف غير مرئية أو مغيرة لاتجاه النص بعد فك ترميز جزء من الرابط.',
    'shortened': 'يبدو الرابط مختصراً. لا يمكن معرفة الوجهة النهائية من النص وحده.',
    'redirect': 'يتضمن المسار أو أحد معاملات الانتقال عنواناً يشير إلى أصل آخر. لم يفتحه الفاحص ولم يتأكد من حدوث انتقال.',
    'redirect-encoded': 'ظهرت وجهة انتقال محتملة بعد فك ترميز إضافي.',
    'redirect-action': 'تُظهر الوجهة البديلة المحتملة مؤشرات مرتبطة بإجراء حساس، مثل التحقق أو الدفع.',
    'redirect-downgrade': 'يشير معامل الانتقال إلى وجهة تستخدم HTTP غير المشفّر.',
    'redirect-nested': 'تشير معاملة الانتقال إلى رابط مختصر أو إلى عنوان يحوي معاملة انتقال أخرى. الوجهة النهائية غير مؤكدة.',
    'redirect-unsafe-form': 'تتضمن وجهة انتقال محتملة محارف مموّهة أو معلومات مستخدم أو بروتوكولاً غير مخصص لروابط الويب.',
    'download-file': 'ينتهي المسار بامتداد قد يفتح برنامجاً أو مثبتاً أو صورة قرص. لم يُنزّل أي ملف.',
    'disguised-file': 'يظهر امتداد مستند أو صورة قبل امتداد ملف قابل للتشغيل أو التثبيت.',
    'sensitive-action': 'تجتمع في المسار أو اسم المضيف إشارات إلى إجراء حساس، مثل تجديد حساب أو تأكيد هوية أو دفع مبلغ.',
    'opaque-host-action': 'يقع الإجراء الحساس على مضيف يصعب ربط هويته بالجهة من الرابط وحده.'
  };

  function terms(list) {
    return new Set(list.split(' '));
  }

  function resultBase() {
    return {
      protocol: '', hostname: '', registrableDomain: null, publicSuffix: null,
      subdomain: null, paramCount: 0, shareableUrl: '', reputation: NO_REPUTATION
    };
  }

  function invalidResult(reason, suspiciousFormat = false) {
    return {
      ...resultBase(),
      valid: false, riskLevel: 'unassessable', suspiciousFormat,
      findings: [reason], notes: [], evidence: []
    };
  }

  const CONFUSABLES = {
    'а': 'a', 'α': 'a', 'в': 'b', 'с': 'c', 'ϲ': 'c', 'ԁ': 'd', 'е': 'e', 'ε': 'e',
    'ɡ': 'g', 'һ': 'h', 'і': 'i', 'ι': 'i', 'ј': 'j', 'κ': 'k', 'ӏ': 'l', 'ⅼ': 'l',
    'м': 'm', 'ո': 'n', 'о': 'o', 'ο': 'o', 'р': 'p', 'ρ': 'p', 'ѕ': 's', 'т': 't',
    'τ': 't', 'υ': 'u', 'ν': 'v', 'х': 'x', 'χ': 'x', 'у': 'y', 'γ': 'y', 'ԝ': 'w',
    '0': 'o', '1': 'l', '3': 'e', '5': 's', '7': 't'
  };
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

  function decodeUrlText(value) {
    return value.replace(/(?:%[\da-f]{2})+/gi, (sequence) => {
      try {
        return decodeURIComponent(sequence);
      } catch {
        return sequence.replace(/%[0-7][\da-f]/gi, (byte) => String.fromCharCode(parseInt(byte.slice(1), 16)));
      }
    });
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

  function isDocumentationAddress(hostname) {
    return /^(?:192\.0\.2|198\.51\.100|203\.0\.113)\.\d{1,3}$/.test(hostname) ||
      /^\[2001:db8(?::|\])/i.test(hostname);
  }

  function lexicalWords(value) {
    return value.normalize('NFKC').toLowerCase().replace(/\p{Mark}/gu, '')
      .replace(/[أإآ]/gu, 'ا').replace(/ة/gu, 'ه').replace(/[ى]/gu, 'ي')
      .match(/[\p{L}\p{N}]+/gu) || [];
  }

  function decodeLayers(value) {
    for (let depth = 0; depth < 2; depth += 1) {
      const decoded = decodeUrlText(value);
      if (decoded === value) break;
      value = decoded;
    }
    return value;
  }

  function hasTerm(words, vocabulary) {
    return words.some((word) => vocabulary.has(word));
  }

  function pathContext(pathname, allHostWords) {
    const pathWords = lexicalWords(pathname);
    const firstSegment = pathname.split('/').find(Boolean) || '';
    const reference = hasTerm(lexicalWords(firstSegment), REFERENCE_PATHS) || /^open[-_]data$/i.test(firstSegment);
    const actionsInPath = new Set(pathWords.filter((word) => SENSITIVE_ACTIONS.has(word)));
    const subjectsInPath = new Set(pathWords.filter((word) => SENSITIVE_SUBJECTS.has(word)));
    const pathAction = actionsInPath.size > 0;
    const pathSubject = subjectsInPath.size > 0;
    const hostWords = allHostWords.filter((word) => !REFERENCE_PATHS.has(word));
    const hostSubject = hasTerm(hostWords, SENSITIVE_SUBJECTS);
    const hostAction = hasTerm(hostWords, SENSITIVE_ACTIONS);
    const action = pathAction || hostAction;
    const subject = pathSubject || hostSubject;
    const contextual = !reference && (action || subject || hasTerm(pathWords, CONTEXT_TERMS));
    const pairedActions = !reference && actionsInPath.size >= 2 && subjectsInPath.size >= 2;
    const workflow = !reference && ((action && subject) || actionsInPath.size >= 2);
    return { reference, pathAction, pathSubject, action, contextual, workflow, pairedActions };
  }

  function looksMixed(label) {
    return SCRIPT_TESTS.filter((script) => script.test(label)).length > 1;
  }

  function hasSingleEdit(value, reference) {
    if (value === reference || !/^[a-z\d]+$/i.test(value) || Math.abs(value.length - reference.length) > 1) return false;
    if (value.length === reference.length) {
      const misses = Array.from(value).flatMap((char, index) => char === reference[index] ? [] : [index]);
      return misses.length === 1 || (misses.length === 2 && misses[1] === misses[0] + 1 &&
        value[misses[0]] === reference[misses[1]] && value[misses[1]] === reference[misses[0]]);
    }
    const [longer, shorter] = value.length > reference.length ? [value, reference] : [reference, value];
    for (let offset = 0; offset < longer.length; offset += 1) {
      if (longer.slice(0, offset) + longer.slice(offset + 1) === shorter) return true;
    }
    return false;
  }

  function referenceSignal(hostname, readableLabels, context) {
    const segments = readableLabels.flatMap(lexicalWords);
    const skeletons = segments.map(skeleton);
    for (const [base, ...aliases] of REFERENCES) {
      if (hostWithin(hostname, base)) continue;
      if (`.${hostname}.`.includes(`.${base}.`)) return 'embedded-reference';
      for (const alias of aliases) {
        if (alias.length >= 3 && segments.some((label, index) =>
          label !== alias && skeletons[index] === alias)) return 'reference-lookalike';
        if (!context.contextual) continue;
        if (alias.length >= 5 && context.workflow && skeletons.some((label) => hasSingleEdit(label, alias))) return 'near-reference';
        if ((alias.length >= 4 || (alias === 'سبل' && context.workflow)) && segments.includes(alias)) {
          return 'off-domain-brand';
        }
      }
    }
    return '';
  }

  function shortener(hostname) {
    return SHORTENERS.has(hostname.replace(/^www\./, ''));
  }

  function parameterKey(name) {
    return name.toLowerCase().replace(/[_-]/g, '');
  }

  function redirectSignal(value, source, sourceBoundary) {
    let target = value.trim();
    for (let depth = 0; depth <= 2; depth += 1) {
      if (/^(?:https?:\/\/|\/\/)/i.test(target) && !INVALID_CHARACTERS.test(target)) {
        try {
          const parsed = new URL(target, source.origin);
          if (parsed.origin === source.origin && !parsed.username && !parsed.password) return null;
          const hostname = canonicalHostname(parsed.hostname);
          const targetBoundary = domainBoundary(hostname);
          const sameSite = hostname === canonicalHostname(source.hostname) ||
            Boolean(sourceBoundary?.registrableDomain &&
              sourceBoundary.registrableDomain === targetBoundary?.registrableDomain);
          const authority = target.replace(/^(?:https?:)?\/\//i, '').split(/[/?#]/, 1)[0];
          const path = decodeLayers(parsed.pathname);
          const context = pathContext(path, lexicalWords(hostname));
          return {
            depth, sameSite, workflow: context.workflow,
            downgrade: parsed.protocol === 'http:' && source.protocol === 'https:',
            nested: shortener(hostname) || [...parsed.searchParams.keys()].some((key) => REDIRECT_KEYS.has(parameterKey(key))),
            unsafeForm: authority.includes('@') || INVISIBLE_FORMATTING.test(path)
          };
        } catch {
          return null;
        }
      }
      if (/^(?:data|javascript|file|vbscript):/i.test(target) ||
          (target.startsWith('//') && INVALID_CHARACTERS.test(target))) {
        return { unsafeForm: true };
      }
      const decoded = decodeUrlText(target);
      if (decoded === target) break;
      target = decoded;
    }
    return null;
  }

  function compatibleOauth(parameterNames, redirects) {
    return redirects.length > 0 &&
      redirects.every(({ key, depth, downgrade, unsafeForm, workflow, nested }) =>
        (key === 'redirecturi' || key === 'callback') && depth === 0 && !downgrade && !unsafeForm && !workflow && !nested) &&
      parameterNames.has('clientid') &&
      ['codechallenge', 'responsetype', 'scope', 'state'].some((name) => parameterNames.has(name));
  }

  function verdict(signals, context) {
    const has = signals.has.bind(signals);
    if (has('userinfo') || has('obscured-ip') ||
        has('embedded-reference') || has('reference-lookalike') ||
        has('disguised-file') || has('redirect-unsafe-form')) return 'high';

    if (has('off-domain-brand') || has('near-reference') || has('paired-actions') ||
        (has('embedded-suffix') && context.contextual) ||
        (has('mixed-script') && (context.contextual || context.visualMix)) ||
        (has('hidden-text') && (!context.reference || context.workflow)) ||
        (has('download-file') && context.contextual) ||
        (has('ip-literal') && context.contextual) ||
        (has('http') && (context.workflow || (!context.reference && has('unexpected-port') && context.action))) ||
        has('redirect-action') ||
        (has('redirect') && !context.oauth && context.contextual &&
          (has('redirect-encoded') || has('redirect-downgrade') || has('redirect-nested') || context.workflow)) ||
        has('opaque-host-action')) return 'medium';

    if (has('shortened') || has('redirect') || has('hidden-text')) return 'unknown';
    return context.known && signals.size === 0 ? 'low' : 'unknown';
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

    const boundary = domainBoundary(hostname);
    const rawHostname = authority.slice(authority.lastIndexOf('@') + 1).replace(/:\d+$/, '');
    const readableLabels = ipv4 || ipv6 ? [] : labels.map(decodeDnsLabel);
    const sourceLocal = isNonPublicHost(hostname, ipv4, ipv6) || isDocumentationAddress(hostname);
    const path = decodeLayers(parsed.pathname);
    const context = pathContext(path, readableLabels.flatMap(lexicalWords));
    context.known = REFERENCES.some(([base]) => hostWithin(hostname, base));
    const signals = new Set();
    const notes = [];
    const add = signals.add.bind(signals);

    if (authority.includes('@')) add('userinfo');
    if (ipv4 || ipv6) add('ip-literal');
    if (ipv4 && canonicalHostname(rawHostname) !== hostname) add('obscured-ip');
    if (sourceLocal) add('private-host');
    if (/%/.test(rawHostname) || HOST_SEPARATORS.test(rawHostname)) add('encoded-host');
    if (parsed.port) add('unexpected-port');
    if (parsed.protocol === 'http:') add('http');
    if (!explicitProtocol) notes.push('لم يحدد الرابط بروتوكولاً. استُخدم HTTPS لقراءة بنيته محلياً.');

    const imitation = referenceSignal(hostname, readableLabels, context);
    if (imitation) add(imitation);
    if (readableLabels.some(looksMixed)) {
      add('mixed-script');
      context.visualMix = readableLabels.some((label) => looksMixed(label) && /^[a-z\d-]+$/.test(skeleton(label)));
    }
    if (labels.some((label) => label.startsWith('xn--'))) {
      notes.push('يحتوي الرابط على اسم نطاق دولي. يظهر اسم المضيف بصيغته المعيارية في تفاصيل النتيجة.');
    }
    if (CAMOUFLAGED_SUFFIX.test(hostname) && !/\.(?:gov|edu|com|net|org)\.sa$/.test(hostname)) {
      add('embedded-suffix');
    }
    if (shortener(hostname)) add('shortened');

    // Inspect the fragment as text only, without treating ordinary application routes as destinations.
    if ([path, decodeLayers(parsed.search), decodeLayers(parsed.hash)].some((part) => INVISIBLE_FORMATTING.test(part))) {
      add('hidden-text');
    }
    const lastSegment = path.split('/').filter(Boolean).at(-1)?.split(';', 1)[0] || '';
    if (EXECUTABLE_FILE.test(lastSegment)) {
      add('download-file');
      if (DISGUISED_FILE.test(lastSegment)) add('disguised-file');
    }

    const redirects = [];
    const appendRedirect = (key, value) => {
      const alternate = redirectSignal(value, parsed, boundary);
      if (alternate && (!alternate.sameSite || alternate.downgrade || alternate.unsafeForm || alternate.nested)) {
        redirects.push({ key, ...alternate });
      }
    };
    const pathTarget = PATH_REDIRECT.exec(path)?.[1];
    if (pathTarget) appendRedirect('path', pathTarget);
    const parameterNames = new Set();
    let paramCount = 0;
    for (const [name, value] of parsed.searchParams) {
      paramCount += 1;
      const key = parameterKey(name);
      parameterNames.add(key);
      if (REDIRECT_KEYS.has(key)) appendRedirect(key, value);
    }
    context.oauth = compatibleOauth(parameterNames, redirects);
    if (redirects.length) add('redirect');
    if (redirects.some(({ depth }) => depth > 0)) add('redirect-encoded');
    if (redirects.some(({ workflow }) => workflow)) add('redirect-action');
    if (redirects.some(({ downgrade }) => downgrade)) add('redirect-downgrade');
    if (redirects.some(({ nested }) => nested)) add('redirect-nested');
    if (redirects.some(({ unsafeForm }) => unsafeForm)) add('redirect-unsafe-form');
    if ([...parameterNames].some((key) => SENSITIVE_KEYS.has(key))) {
      notes.push('تشير أسماء بعض المعاملات إلى بيانات دخول أو جلسة. احمِ تلك البيانات واكتفِ بعنوان الموقع عند المشاركة.');
    }

    if (context.workflow) add('sensitive-action');
    if (!context.known && context.pairedActions) add('paired-actions');
    const nestedHost = boundary
      ? (boundary.subdomain || '').split('.').filter(Boolean).length >= 2
      : !ipv4 && !ipv6 && labels.length >= 4;
    if (!context.known && context.workflow && context.pathAction && context.pathSubject &&
        (boundary?.isPrivate || nestedHost)) add('opaque-host-action');

    if (context.known) notes.push('يتطابق نطاق المضيف مع مرجع للجهة. تحقق أيضاً من المسار والطلب عبر القناة الرسمية.');
    if (!boundary?.registrableDomain && !ipv4 && !ipv6) {
      notes.push('لا يمكن تحديد نطاق قابل للتسجيل لهذا المضيف من نسخة قائمة اللواحق المتاحة.');
    }

    return {
      ...resultBase(),
      valid: true, riskLevel: verdict(signals, context), suspiciousFormat: false,
      findings: [...signals].map((code) => evidenceText[code]), notes, evidence: [...signals],
      protocol: parsed.protocol.slice(0, -1).toUpperCase(), hostname,
      registrableDomain: boundary?.registrableDomain || null, publicSuffix: boundary?.publicSuffix || null,
      subdomain: boundary?.subdomain || null, paramCount,
      shareableUrl: sourceLocal ? '' : parsed.origin
    };
  }

  return Object.freeze({ inspectUrl, MAX_URL_LENGTH });
})();

if (typeof module === 'object' && module.exports) {
  module.exports = LinkScanner;
}
