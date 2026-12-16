const LinkScanner = (() => {
  const MAX_URL_LENGTH = 8192;
  const commonJS = typeof require === 'function' && typeof module === 'object' && module.exports;
  const boundaries = commonJS ? require('./domain-boundaries.js') : globalThis.DomainBoundaries;
  const authorityMatcher = commonJS ? require('./authority-identity.js') : globalThis.AuthorityIdentity;
  const registry = commonJS ? require('./authority-registry.js') : globalThis.AuthorityRegistry;
  const domainBoundary = boundaries?.domainBoundary || (() => null);
  const decodeDnsLabel = authorityMatcher?.decodeDnsLabel || ((label) => label);
  const visualSkeleton = authorityMatcher?.visualSkeleton || ((label) => label);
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
  const SENSITIVE_ACTIONS = terms('activate activation approve approval authorize claim confirm confirmation enter login logon password reauthenticate reconnect recover recovery redeem redemption release renew renewal reset restore resume signin submit unlock update validate validation verification verify تفعيل تفعل اكد اكدوا اكمال استلام استعاده استرجاع استرداد تجديد تحديث تحقق التحقق تاكيد تسجيل توثيق سداد تسديد دفع ادفع سدّد ادخل وافق دخول الدخول');
  const SENSITIVE_SUBJECTS = terms('access account award benefit billing bonus card credential details disbursement entitlement fee identity invoice member otp payout payment pin prize profile refund reward session settlement transfer wallet حساب الحساب حسابك هويه الهويه هويتك بيانات بياناتك رمز الرمز تحقق المرور بطاقه البطاقه بطاقتك فاتوره الفاتوره رسوم الرسوم مبلغ المبلغ جائزه الجائزه مكافاه المكافاه مستحقات دفع سداد');
  const CONTEXT_TERMS = terms('address appointment delivery dispatch membership notification package parcel pending record shipment status tracking transaction urgent عنوان العنوان شحن الشحن شحنه الشحنه طرد الطرد توصيل التوصيل معلق عاجل الحين');
  const REFERENCE_PATHS = terms('about api article articles blog catalog catalogue collections docs documentation download downloads faq glossary guide guides handbook help kb knowledge learning library manual notes reference releases research sample samples syllabus technical training tutorial tutorials ارشادات الارشادات تعليم تعليمات دليل الدليل توعويه التوعيه مكتبه امثله');
  const INFORMATIONAL_SECTIONS = terms('contact contacts helpcenter newsroom news policy policies privacy review reviews status support terms media اخبار الاخبار تواصل الخصوصيه الدعم الاسئله');
  const REQUEST_ACTIONS = terms('activate approve authenticate authorize claim confirm login logon pay reauthenticate recover redeem renew reset signin submit unlock update validate verification verify تفعيل تاكيد تحقق التحقق توثيق استرجاع استرداد تحديث تجديد ادخل ادفع سداد تسديد دفع وافق');
  const AUTHORITY_REQUEST_SUBJECTS = terms('account billing card credential fee identity invoice otp password payment pin refund session settlement transfer wallet حساب الحساب حسابك هويه الهويه هويتك بطاقه البطاقه بطاقتك فاتوره الفاتوره رمز الرمز رسوم الرسوم محفظه المحفظه تحويل التحويل مستحقات');
  const REQUEST_ROUTES = new Set([
    'authenticate', 'login', 'log in', 'logon', 'otp', 'pay', 'reauthenticate',
    'reset password', 'sign in', 'signin', 'تسجيل الدخول', 'ادفع', 'سداد', 'تسديد', 'دفع'
  ]);
  const CREDENTIAL_ROUTES = new Set([
    'authenticate', 'login', 'log in', 'logon', 'otp', 'reauthenticate',
    'reset password', 'sign in', 'signin', 'تسجيل الدخول', 'ادخال رمز التحقق', 'اعاده تعيين كلمه المرور'
  ]);
  const HOST_QUALIFIED_ROUTES = terms('activate confirm reset unlock validate verify تفعيل تاكيد تحقق التحقق توثيق');
  const authorityAliases = collectAuthorityAliases(registry);
  const referenceHosts = Array.isArray(registry) ? registry.flatMap(({ domains }) =>
    domains.map(({ host }) => canonicalHostname(host))) : [];
  const hasInternationalReference = referenceHosts.some((host) => host.includes('xn--'));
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
    'near-reference': 'يشبه تهجّي اسم المضيف نطاقاً مسجلاً للجهة، مع اختلاف حرف أو ترتيب حرفين.',
    'off-domain-brand': 'يظهر اسم جهة مدرجة في السجل ضمن المضيف، بينما يشير مسار الرابط إلى إجراء حساس. تحقّق من المضيف عبر قناة الجهة.',
    'paired-actions': 'يتضمن المسار خطوات متعددة مرتبطة بإجراءات حساسة. تحقق من أن الطلب صادر من القناة التي تستخدمها عادةً.',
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
    'redirect-authority-conflict': 'تتضمن وجهة انتقال محتملة عنواناً يقلّد مضيف جهة موثّقة أو يضمّه داخل نطاق آخر. لم يحاول الفاحص فتحه.',
    'download-file': 'ينتهي المسار بامتداد قد يفتح برنامجاً أو مثبتاً أو صورة قرص. لم يُنزّل أي ملف.',
    'disguised-file': 'يظهر امتداد مستند أو صورة قبل امتداد ملف قابل للتشغيل أو التثبيت.',
    'sensitive-action': 'تجتمع في المسار أو اسم المضيف إشارات إلى إجراء حساس، مثل تجديد حساب أو تأكيد هوية أو دفع مبلغ.',
    'opaque-host-action': 'يقع الإجراء الحساس على مضيف يصعب ربط هويته بالجهة من الرابط وحده.',
    'hosted-credential-route': 'يشير المسار إلى تسجيل دخول أو خطوة تحقق ضمن مساحة نشر يمكن أن يديرها طرف آخر. افتح تطبيق الجهة أو موقعها المعروف قبل إدخال بياناتك.'
  };

  function terms(list) {
    return new Set(list.split(' '));
  }

  function resultBase() {
    return {
      protocol: '', hostname: '', registrableDomain: null, publicSuffix: null,
      subdomain: null, paramCount: 0, shareableUrl: '', reputation: NO_REPUTATION, identity: null
    };
  }

  function invalidResult(reason, suspiciousFormat = false) {
    return {
      ...resultBase(),
      valid: false, riskLevel: 'unassessable', suspiciousFormat,
      findings: [reason], notes: [], evidence: []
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

  function decodeUrlText(value) {
    return value.replace(/(?:%[\da-f]{2})+/gi, (sequence) => {
      try {
        return decodeURIComponent(sequence);
      } catch {
        return sequence.replace(/%[0-7][\da-f]/gi, (byte) => String.fromCharCode(parseInt(byte.slice(1), 16)));
      }
    });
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

  function collectAuthorityAliases(entries) {
    if (!Array.isArray(entries)) return [];
    return entries.flatMap(({ aliases, domains }) => {
      const registered = new Set(domains.map(({ host }) => domainBoundary(host)?.registrableDomain).filter(Boolean));
      if (!registered.size) return [];

      return aliases.flatMap((alias) => {
        const words = lexicalWords(alias);
        const joined = words.join('');
        const minimum = /^\p{Script=Arabic}+$/u.test(joined) ? 3 : 4;
        return [...joined].length >= minimum ? [{ words, joined, registered }] : [];
      });
    });
  }

  function hasForeignBrandRequest(wordsByLabel, registrableDomain, path) {
    let request;
    return authorityAliases.some(({ words, joined, registered }) => !registered.has(registrableDomain) &&
      wordsByLabel.some((label) => {
        if (!containsAuthorityAlias(label, words, joined)) return false;
        if (request === undefined) request = requestEvidence(path);
        return request === 'direct' || (request === 'qualified' && label.some((word) =>
          word !== joined && !words.includes(word) && AUTHORITY_REQUEST_SUBJECTS.has(word)));
      }));
  }

  function containsAuthorityAlias(label, words, joined) {
    return label.includes(joined) || label.some((_, start) =>
      words.every((word, offset) => word === label[start + offset]));
  }

  function routeSegments(path) {
    const segments = path.split('/').filter(Boolean);
    if (/^(?:ar|en)(?:-[a-z]{2})?$/i.test(segments[0])) segments.shift();
    return segments;
  }

  function informationalRoute(segment) {
    const label = lexicalWords(segment);
    return hasTerm(label, REFERENCE_PATHS) || hasTerm(label, INFORMATIONAL_SECTIONS) || label.join('-') === 'open-data';
  }

  function terminalRoute(segments) {
    return lexicalWords((segments.at(-1) || '').replace(/\.(?:aspx?|html?|php)$/i, '')).join(' ');
  }

  function requestEvidence(path) {
    const segments = routeSegments(path);
    // Information sections may describe sensitive workflows without making a request.
    if (informationalRoute(segments[0] || '')) return null;
    const route = terminalRoute(segments);
    if (REQUEST_ROUTES.has(route)) return 'direct';

    const words = segments.flatMap(lexicalWords);
    const subjects = new Set(words.filter((word) => AUTHORITY_REQUEST_SUBJECTS.has(word)));
    if (subjects.size && words.some((action) => REQUEST_ACTIONS.has(action) &&
        (subjects.size > 1 || !subjects.has(action)))) return 'direct';
    return HOST_QUALIFIED_ROUTES.has(route) ? 'qualified' : null;
  }

  function hasHostedCredentialRoute(hostname, boundary, path) {
    const privateSuffixTenant = Boolean(boundary?.isPrivate && boundary.registrableDomain);
    if (!privateSuffixTenant && hostname !== 'sites.google.com') return false;
    const segments = routeSegments(path);
    if (segments.length < 2 || !CREDENTIAL_ROUTES.has(terminalRoute(segments)) ||
        segments.slice(0, -1).some(informationalRoute)) return false;
    if (privateSuffixTenant) return true;

    // Google Sites assigns a publication space in the path, without a new PSL boundary.
    if (segments.length < 3 || !['view', 'site'].includes(segments[0])) return false;
    const siteName = lexicalWords(segments[1]);
    return authorityAliases.some(({ words, joined }) => containsAuthorityAlias(siteName, words, joined));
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

  function shortener(hostname) {
    return SHORTENERS.has(hostname.replace(/^www\./, ''));
  }

  function parameterKey(name) {
    return name.toLowerCase().replace(/[_-]/g, '');
  }

  function redirectIdentityConflict(hostname) {
    const dotted = `.${hostname}.`;
    if (!hasInternationalReference && !hostname.includes('xn--') &&
        !referenceHosts.some((host) => dotted.includes(`.${host}.`))) return false;
    const status = authorityMatcher?.inspectHost(hostname, registry)?.status;
    return status === 'embedded' || status === 'homograph';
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
            identityConflict: !sameSite && redirectIdentityConflict(hostname),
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
      redirects.every(({ key, depth, downgrade, unsafeForm, workflow, nested, identityConflict }) =>
        (key === 'redirecturi' || key === 'callback') && depth === 0 && !downgrade && !unsafeForm && !workflow &&
        !nested && !identityConflict) &&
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
        has('redirect-action') || has('redirect-authority-conflict') || has('hosted-credential-route') ||
        (has('redirect') && !context.oauth && context.contextual &&
          (has('redirect-encoded') || has('redirect-downgrade') || has('redirect-nested') || context.workflow)) ||
        has('opaque-host-action')) return 'medium';

    return 'unknown';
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
    const identity = authorityMatcher?.inspectHost(hostname, registry) ?? null;
    const rawHostname = authority.slice(authority.lastIndexOf('@') + 1).replace(/:\d+$/, '');
    const readableLabels = ipv4 || ipv6 ? [] : labels.map(decodeDnsLabel);
    const wordsByLabel = readableLabels.map(lexicalWords);
    const sourceLocal = isNonPublicHost(hostname, ipv4, ipv6) || isDocumentationAddress(hostname);
    const path = decodeLayers(parsed.pathname);
    const context = pathContext(path, wordsByLabel.flat());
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

    if (identity?.evidence) add(identity.evidence);
    if (identity?.status === 'none' && hasForeignBrandRequest(wordsByLabel, boundary?.registrableDomain, path)) {
      add('off-domain-brand');
    }
    if (readableLabels.some(looksMixed)) {
      add('mixed-script');
      context.visualMix = readableLabels.some((label) => looksMixed(label) && /^[a-z\d-]+$/.test(visualSkeleton(label)));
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
    if (redirects.some(({ identityConflict }) => identityConflict)) add('redirect-authority-conflict');
    if ([...parameterNames].some((key) => SENSITIVE_KEYS.has(key))) {
      notes.push('تشير أسماء بعض المعاملات إلى بيانات دخول أو جلسة. احمِ تلك البيانات واكتفِ بعنوان الموقع عند المشاركة.');
    }

    if (context.workflow) add('sensitive-action');
    if (context.pairedActions) add('paired-actions');
    const nestedHost = boundary
      ? (boundary.subdomain || '').split('.').filter(Boolean).length >= 2
      : !ipv4 && !ipv6 && labels.length >= 4;
    if (context.workflow && context.pathAction && context.pathSubject &&
        (boundary?.isPrivate || nestedHost)) add('opaque-host-action');
    if (!context.oauth && hasHostedCredentialRoute(hostname, boundary, path)) add('hosted-credential-route');

    if (identity?.status === 'exact' || identity?.status === 'scoped-subdomain') {
      notes.push('يطابق المضيف نطاقاً موثّقاً في سجل الجهات. افحص المسار والطلب حتى على نطاق تعرفه.');
    } else if (identity?.status === 'unlisted-subdomain') {
      notes.push('هذا مضيف فرعي يحتاج إلى تحقق مستقل لدى الجهة المذكورة.');
    }
    if (!boundary?.registrableDomain && !ipv4 && !ipv6) {
      notes.push('لا يمكن تحديد نطاق قابل للتسجيل لهذا المضيف من نسخة قائمة اللواحق المتاحة.');
    }

    return {
      ...resultBase(),
      valid: true, riskLevel: verdict(signals, context), suspiciousFormat: false,
      findings: [...signals].map((code) => evidenceText[code]), notes, evidence: [...signals], identity,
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
