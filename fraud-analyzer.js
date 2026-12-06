const FraudAnalyzer = (() => {
  const MAX_MESSAGE_LENGTH = 8000;
  const MAX_HIGHLIGHTS = 80;
  const MEDIUM_SCORE = 25;
  const HIGH_SCORE = 60;
  const URL_PATTERN = /(?:https?:\/\/|www\.)[^\s<>«»؛،؟]+/giu;
  const MASKED_LINK = /(?:hxxps?\s*[:：]\s*[/／]\s*[/／][^\s<>«»]+|https?\s*[:：]\s*[/／]\s+[/／][^\s<>«»]+|(?<![\p{L}\p{N}])(?:[\p{L}\p{N}-]{1,63}\s*(?:\[\s*(?:[.。]|dot|نقطه)\s*\]|\(\s*(?:[.。]|dot|نقطه)\s*\)|\{\s*[.。]\s*\})\s*){1,5}[\p{L}]{2,24}(?![\p{L}\p{N}])[^\s<>«»؛،؟]*)/giu;
  const SENTENCE_PATTERN = /[^.!?؟؛\n]+/gu;
  const TURN_PATTERN = /(?:[،,]\s*|\s+)(?:لكن|ولكن|بس|بينما|مع ذلك|في المقابل|غير ان|بالمقابل)(?=\s)/gu;
  const WORD_PATTERN = /\p{L}+/gu;
  const LOCAL_PREFIXES = /^(?:[وف]?(?:بال|كال|لل|ال)|[وف][بكل]|[وفبكل]|[أاتني])/u;
  const LOCAL_SUFFIXES = /(?:اتكم|اتهم|اتها|تكم|تهم|تها|نا|كم|كن|هم|هن|ها|ات|ون|ين|ان|وا|ه|ك|ي|ت)$/u;
  const NEGATED_PREFIX = /(?:^|[\s،,])[وف]?(?:ما|لم|لن|لا|دون|بدون)\s+$/u;

  function fold(value) {
    return value.normalize('NFKC').toLowerCase()
      .replace(/[أإآٱ]/gu, 'ا').replace(/[ىئ]/gu, 'ي').replace(/ؤ/gu, 'و').replace(/ة/gu, 'ه')
      .replace(/[\p{M}\p{Cf}\u0640]/gu, '');
  }

  function phrasePattern(phrases, noun = false) {
    const alternatives = phrases.map((phrase) => {
      const spelling = fold(phrase).replace(/ /g, '\\s+');
      if (spelling.startsWith('ال')) return `(?:ال|لل)${spelling.slice(2)}`;
      return noun ? `(?:ال|لل)?${spelling}` : spelling;
    }).join('|');
    const suffix = noun ? '(?:ه|ها|هم|نا|ك|كم|ي)?' : '';
    return new RegExp(`(?<![\\p{L}\\p{N}])[وف]?[بل]?(?:${alternatives})${suffix}(?![\\p{L}\\p{N}])`, 'gu');
  }

  const CONCEPTS = {
    account: ['حساب', 'محفظ', 'جلس', 'دخول', 'استرداد', 'استرجاع', 'مصادق', 'متصفح', 'شريح', 'جهاز'],
    request: ['ابغ', 'احتاج', 'ارسل', 'طلب', 'طالب', 'لزم', 'كلف', 'شترط', 'وجب', 'تطلب', 'قدم', 'أرفق', 'زود', 'شارك', 'صور', 'رفع', 'وافق', 'اختر', 'شغل', 'غلق', 'دخل', 'كتب', 'حط', 'عطل', 'الغ', 'مسح', 'افتح', 'سجل', 'عبي', 'حول', 'دفع', 'سدد', 'اعط', 'ارجع', 'خل', 'ودي', 'هات', 'دبر', 'قبل', 'مطلوب', 'يبي', 'يبغ'],
    payment: ['دفع', 'سدد', 'رسوم', 'حوال', 'حول', 'ايداع', 'ودع', 'مبلغ', 'عربون', 'سلف', 'فلوس', 'نقد', 'عمول', 'رصيد', 'وديعه', 'قسط', 'ادفع', 'تكلف', 'تامين', 'تسديد', 'فاتور', 'مستفيد', 'دفعات', 'دفعة'],
    role: ['مندوب', 'دعم', 'مسوول', 'موظف', 'مدير', 'فريق', 'منسق', 'قريب', 'ولد', 'والد', 'امي', 'ابوي', 'والدتي', 'اخت', 'اخ', 'صديق', 'وسيط', 'عميل', 'مقدم', 'جهه', 'صاحب', 'محاسب', 'مورّد', 'مدرب', 'مشغل'],
    transfer: ['حول', 'دفع', 'ايداع', 'ودع', 'حوال', 'نقل', 'عربون', 'سلف', 'سدد', 'اعط', 'دفعات', 'دفعة'],
    switch: ['بدل', 'بديل', 'جديد', 'احتياط', 'تغير', 'تغيير', 'غير', 'تعديل', 'انتقل', 'انقل', 'تبديل', 'نقل', 'تحول', 'استبدل', 'وقف', 'توقف'],
    access: ['شاش', 'ملف', 'برنامج', 'صلاح', 'تحكم', 'وصول', 'تنبيه', 'حماي', 'جهاز', 'محفظ', 'بنك', 'جوال'],
    reward: ['مكافا', 'هدية', 'جائزة', 'نقاط', 'خصم', 'ربح', 'قسيم', 'مجاني', 'عرض', 'فز', 'مكسب', 'حافز'],
    delivery: ['شحن', 'طرد', 'توصيل', 'مندوب', 'تسليم', 'استلام', 'عنوان', 'موقع', 'مشتري', 'متجر'],
    hiring: ['وظيف', 'وظيفة', 'دوام', 'وردية', 'مقابل', 'توظيف', 'مرشح', 'تدريب', 'عمل', 'تعيين', 'متقدم'],
    invest: ['استثمار', 'ربح', 'ارباح', 'عائد', 'دخل', 'محفظ', 'وسيط', 'تداول', 'استثمر']
  };

  const CONCEPT_INDEX = new Map();
  for (const [concept, terms] of Object.entries(CONCEPTS)) {
    for (const term of terms.map(fold)) {
      if (!CONCEPT_INDEX.has(term)) CONCEPT_INDEX.set(term, []);
      CONCEPT_INDEX.get(term).push(concept);
    }
  }

  const PATTERNS = {
    credentialObject: /(?<!\p{L})[وف]?[بل]?(?:بيانات|معلومات|ارقام|صوره|صور|مفتاح|رقم|تفاصيل|وسايل|لقطه|رمز|حروف|كلمات|كلمتين)\s+(?:(?:الشخصي[\p{L}]*|شخصي[\p{L}]*|الخاص[\p{L}]*|خاص[\p{L}]*|الكامل[\p{L}]*|كامل[\p{L}]*|موجود[\p{L}]*|ممسوك[\p{L}]*|فيها|من|لصفحه|صفح[\p{L}]*)\s+){0,3}(?:[بل]?(?:ال)?بطاق[\p{L}]*|[بل]?(?:ال)?هوي[\p{L}]*|(?:ال)?تحقق|(?:ال)?رمز|(?:ال)?دخول|(?:ال)?استعاد[\p{L}]*|(?:ال)?استرداد|(?:ال)?شبك[\p{L}]*|(?:ال)?مرور|(?:ال)?مصادق[\p{L}]*)(?!\p{L})/gu,
    screenProof: /(?<!\p{L})(?:(?:وجه|ظهر|الوجه|الظهر|واجه[\p{L}]*|جانب[\p{L}]*)\s+(?:[وف]?(?:الوجه|الظهر|الاثنين|كامل[\p{L}]*)\s+){0,2}[بل]?(?:ال)?بطاق[\p{L}]*|(?:لقط[\p{L}]*|صور[\p{L}]*)\s+(?:لصفح[\p{L}]*\s+)?وسايل\s+(?:استعاد[\p{L}]*|استرداد))(?!\p{L})/gu,
    approvalTarget: /(?<!\p{L})(?:اشعار|تنبيه|مطالب[\p{L}]*|جلس[\p{L}]*|تصريح|طلب)\s+(?:[\p{L}]+\s+){0,2}(?:دخول|مصادق[\p{L}]*|متصفح|جهاز|نقل|اعتماد|مصرف[\p{L}]*)(?!\p{L})/gu,
    approvalAction: phrasePattern(['اختر موافق', 'اختار موافق', 'اضغط موافق', 'وافق', 'الموافقة', 'اعتمد', 'قبول', 'السماح', 'اختيار موافق', 'أوافق', 'قل لي', 'خلني أسمع', 'قرا لي']),
    outside: /(?<!\p{L})(?:(?:بدل|خارج|برا|برة|بعيد عن|من غير|بدون|من دون|دون|مو من|مش من)\s+(?:[\p{L}]+\s+){0,3}(?:ال(?:متجر|سوق|تطبيق|نظام|بواب[\p{L}]*|منص[\p{L}]*|فرع|رقم|عقد|موقع|قنا[\p{L}]*|دعم|جهاز)|[\p{L}]*الرسم[\p{L}]*)|(?:حساب|رقم|جه[\p{L}]*|وسيط|مستفيد|صفحه|نموذج|ملصق)\s+(?:[\p{L}]+\s+){0,2}(?:شخص[\p{L}]*|بديل[\p{L}]*|احتياط[\p{L}]*|جديد[\p{L}]*|خارجي[\p{L}]*|منفصل[\p{L}]*|غير معروف))(?!\p{L})/gu,
    verificationBlock: /(?<!\p{L})(?:(?:لا|ما|لن|بدون|دون|من غير)\s+(?:[\p{L}]+\s+){0,2}(?:[تني]?(?:رجع|راجع|راجعون|تواصل|تصل|كلم|تحقق|تاكد|دقق|جدد|فتح|وثق|بلغ|خبر|سجل|سجلون|علم)[\p{L}]*)|(?:استثن[\p{L}]*|معط[\p{L}]*)\s+(?:[\p{L}]+\s+){0,2}(?:تحقق|مراجع[\p{L}]*))(?!\p{L})/gu,
    removeProtection: /(?<!\p{L})(?:[وي]?(?:عطل|طفي|وقف|الغ|تجاهل|تخط|تجاوز|ازل)[\p{L}]*)\s+(?:[\p{L}]+\s+){0,3}(?:الامن[\p{L}]*|الحماي[\p{L}]*|التحذير[\p{L}]*|الانذار[\p{L}]*|التنبيه[\p{L}]*|المصادق[\p{L}]*)(?!\p{L})/gu,
    qrObject: phrasePattern(['رمز المربع', 'صورة المربع', 'المربع المرفق', 'المربع المطبوع', 'رمز الاستجابة', 'رمز سريع', 'qr', 'باركود', 'رمز الاستجابة السريعة']),
    scanAction: phrasePattern(['امسح', 'تمسح', 'مسح', 'المسح', 'بالمسح', 'صور الرمز', 'وجّه الكاميرا', 'فتح الرمز', 'مرر الكاميرا', 'افتح المربع']),
    linkDestination: phrasePattern(['فيه', 'في النموذج', 'على الرابط', 'عبر الرابط', 'على الموقع', 'في الصفحة', 'في الملف', 'على النموذج', 'هنا', 'المرفق', 'على المرفق', 'على الملصق']),
    economicCondition: phrasePattern(['عشان', 'مقابل', 'حتى', 'قبل', 'لين', 'اذا', 'اذا ما', 'لو', 'بعد ما', 'بعدما', 'بشرط', 'ثم', 'يترتب', 'يتطلب', 'يستلزم', 'يلزم', 'مشروط', 'مرهون', 'معلق', 'يحجز', 'يبقى متوقف', 'يفتح لك']),
    unusualCost: /(?<!\p{L})(?:[وف]?[بل]?(?:ال)?(?:دفع[\p{L}]*|رسوم|رسم|تامين|عمول[\p{L}]*|مبلغ|عربون))\s+(?:(?:ال)?(?:مسبق[\p{L}]*|تجريب[\p{L}]*|اختبار[\p{L}]*|تفعيل[\p{L}]*|تنشيط[\p{L}]*|شخص[\p{L}]*|اضاف[\p{L}]*|جديد[\p{L}]*|مسترد[\p{L}]*|فوري[\p{L}]*|استرداد|مكرر[\p{L}]*|تعويض|استحقاق|زائد[\p{L}]*))(?!\p{L})/gu,
    refundOrRelease: phrasePattern(['استرداد', 'استرجاع', 'إرجاع', 'تعويض', 'رد المبلغ', 'رجوع المبلغ', 'يرجع', 'يرجع لك', 'السحب', 'صرف', 'فتح السحب', 'إتاحة الرصيد', 'فك التجميد'], true),
    advanceBalance: /(?<!\p{L})(?:[تي]?(?:شحن|مول|تمويل|تعب[\p{L}]*))\s+(?:[\p{L}]+\s+){0,2}(?:[بل]?(?:ال)?رصيد[\p{L}]*|[بل]?(?:ال)?محفظ[\p{L}]*)(?!\p{L})/gu,
    guaranteed: /(?<!\p{L})(?:ربح[\p{L}]*|عائد[\p{L}]*|مبلغ[\p{L}]*|دخل[\p{L}]*)\s+(?:[\p{L}]+\s+){0,2}(?:مضمون[\p{L}]*|ثابت[\p{L}]*|دائم[\p{L}]*|يتضاعف[\p{L}]*|من دون خسار[\p{L}]*)(?!\p{L})/gu,
    independent: phrasePattern(['فتحت بنفسك', 'فتحته بنفسك', 'الذي فتحته بنفسك', 'بدأته أنت', 'رقم البيت', 'التطبيق المحفوظ', 'الرقم المحفوظ', 'الرقم المعروف', 'وسيلة الدفع الأصلية', 'داخل السوق', 'داخل المتجر', 'في مقر العمل', 'بوابة التقديم', 'من صفحة طلباتك', 'في حساب المتجر']),
    noPayment: /(?<!\p{L})(?:[وف]?(?:بلا|بدون|دون|من غير|لا|ما عليك|ما عليكم|ما فيه|ما في|لن نطلب))(?:\s+(?:توجد|يلزم|فيه|عليك|دفع))?\s+(?:رسوم|رسم|دفع|مبلغ|عمول[\p{L}]*|تامين)(?!\p{L})/gu
  };

  const TERMS = {
    secret: phrasePattern([
      'رمز التحقق', 'رمز التفعيل', 'رمز الدخول', 'رمز الأمان', 'رقم سري', 'الرقم السري', 'كلمة المرور',
      'كلمة السر', 'رقم البطاقة', 'أرقام البطاقة', 'بيانات البطاقة', 'بيانات الدفع', 'الرمز السري',
      'رمز البنك', 'كود التحقق', 'كود التأكيد', 'كود التفعيل', 'كود الدخول', 'رمز لمرة واحدة',
      'رمز لمرة وحده', 'رمز المصادقة', 'الكود', 'رقم تحقق', 'رمز تحقق', 'رمز الجوال', 'كود الجوال',
      'بطاقة بنكية', 'البطاقة البنكية', 'بيانات بنكية', 'البيانات البنكية', 'بيانات مالية', 'كلمة مرور',
      'إثبات البطاقة', 'سؤال الأمان', 'سؤال الاسترداد', 'مفاتيح الاسترداد', 'مفتاح الاسترداد',
      'العبارة السرية', 'عبارة الاسترداد', 'مفتاح الشبكة', 'البيانات المالية', 'تفاصيل الدفع', 'الأرقام الثلاثة خلف البطاقة', 'أرقام خلف البطاقة', 'الأرقام خلف البطاقة',
      'بطاقة الدفع', 'بريد احتياطي', 'بريد الاسترداد', 'أول جهاز', 'رسالة التحقق', 'رسالة المصادقة',
      'otp', 'cvv', 'pin'
    ], true),
    disclose: phrasePattern([
      'أرسل', 'ارسلي', 'أرسلوا', 'يرسل', 'ترسل', 'إرسال', 'بإرسال', 'رسل', 'يرسلون', 'ارسلها',
      'شارك', 'شاركنا', 'شاركي', 'تشارك', 'مشاركة', 'يشارك', 'تفصح', 'الإفصاح', 'عطني', 'عطنا',
      'اعطنا', 'أعط', 'زوّد', 'زودنا', 'زودني', 'تزويد', 'قدم', 'بتقديم', 'إعطاء', 'يسلم', 'قول',
      'قل لنا', 'يملي', 'إملاء', 'نسخ', 'اقرأه', 'يحتاج', 'تحتاج', 'يبغى', 'يبي', 'يبينا', 'يجمع', 'خانة',
      'مطلوبة', 'سؤال عن', 'يستفسر عن'
    ]),
    enter: phrasePattern([
      'أدخل', 'ادخلي', 'إدخال', 'إدخاله', 'تدخل', 'اكتب', 'اكتبي', 'بكتابة', 'اكتبوا', 'أدرج',
      'يكتب', 'عب', 'عبي', 'تعبئة', 'يعبّي', 'يعبون', 'تعبّي', 'بإدخال'
    ]),
    insist: phrasePattern([
      'يطلب', 'تطلب', 'طلب', 'طلبوا', 'يطالب', 'تطالب', 'يشترط', 'تُشترط', 'يشترطون', 'شرط',
      'مطلوب', 'لازم', 'يلزم', 'عليك', 'عليكم', 'يجب', 'لا بد', 'ما يتم إلا', 'لن يتم بدون', 'حتى يتم',
      'مشروط', 'مشروطة', 'تتطلب', 'يتطلب', 'مربوط', 'إلزامي', 'قبل أي معاينة', 'يربط',
      'يطلبون', 'طلب مني', 'طالبت', 'يطالبون', 'موافقة مطلوبة', 'موافقة مصرفية مطلوبة', 'يقترح', 'تقترح'
    ]),
    protective: phrasePattern([
      'لا ترسل', 'لا ترسلي', 'لا ترسلوا', 'لا تشارك', 'لا تشاركي', 'لا تشاركوا', 'لا تعطي',
      'لا تعطيه', 'لا تعطيهم', 'لا تفصح', 'لا تدخل', 'لا تكتب', 'لا تدفع', 'لا تحوّل', 'لا تسدد',
      'تجنب مشاركة', 'تجنب إرسال', 'امتنع عن', 'ارفض طلب', 'حذّر من', 'يحذّر من', 'تحذير من',
      'لن نطلب', 'ما نطلب', 'ما نطلبها', 'ما يطلب منك', 'ما راح نطلب', 'لا نطلب', 'لا نطلب منك', 'عمرنا ما نطلب',
      'إياك أن', 'يمنع مشاركة', 'ممنوع مشاركة', 'للتحذير من', 'ممنوع إرسال', 'حماية من', 'احتفظ به لنفسك',
      'لا توافق', 'لا تفعل', 'دون طلب', 'بدون مشاركة', 'لن يطلب منك', 'ما راح يطلبون منك'
    ]),
    urgency: phrasePattern([
      'عاجل', 'فوراً', 'الحين', 'دحين', 'على طول', 'سارع', 'آخر فرصة', 'ما بقى إلا', 'قبل ما',
      'قبل نهاية اليوم', 'قبل نهاية الدوام', 'قبل إقفال الطلب', 'قبل انتهاء العد التنازلي', 'باقي دقايق', 'مهلة قصيرة', 'مهلة دقائق', 'خلال دقائق', 'خلال دقايق',
      'خلال ساعة', 'في دقائق', 'أقرب وقت', 'بأسرع وقت', 'الآن', 'وقت محدود', 'عاجلة', 'عاجلاً',
      'مستعجل', 'مستعجلة', 'فوري', 'فورية', 'دقايق', 'دقائق', 'على السريع', 'لحظة وحدة', 'لحظة واحدة',
      'بنفس اللحظة', 'حالاً', 'قبل الإغلاق', 'قبل انقضاء المهلة'
    ]),
    threat: phrasePattern([
      'إيقاف الحساب', 'إيقاف حسابك', 'قفل الحساب', 'قفل حسابك', 'يقفل حسابك', 'تعليق الحساب',
      'تعليق حسابك', 'بيتوقف', 'بينقفل', 'سيتم إيقاف', 'سيتم إلغاء', 'سيتم تعليق', 'سيتم حظر',
      'تجميد الحساب', 'يتجمد الحساب', 'تجميد حسابك', 'تجمّد حسابك', 'حظر الحساب', 'حظر حسابك',
      'فقدان الوصول', 'إلغاء الشحنة', 'إرجاع الشحنة', 'إلغاء التوصيل', 'إلغاء الموعد', 'يفوت العرض',
      'الحساب معلق', 'ستجمد', 'ستعلق', 'إغلاق الملف', 'حجب الحساب', 'إتلاف ملف الطالب', 'ستتضاعف',
      'تتضاعف', 'تضيع', 'سيفقد', 'تفقد', 'بيخسر', 'يخسر المبلغ', 'السحب موقوف', 'السحب معطل'
    ]),
    linkAction: phrasePattern([
      'اضغط', 'اضغطي', 'الضغط', 'افتح الرابط', 'فتح الرابط', 'يفتح الرابط', 'ينقر', 'انقر',
      'ادخل على الرابط', 'عبر الرابط', 'من الرابط', 'هذا الرابط', 'على الرابط', 'باستخدام الرابط'
    ]),
    external: phrasePattern([
      'رابط خارجي', 'رابط جديد', 'رابط مجهول', 'رابط مختصر', 'الرابط المختصر', 'رابط مختلف',
      'نموذج خارجي', 'صفحة غير معروفة', 'صفحة ثانية', 'رقم بديل', 'رقم جديد', 'رقم شخصي',
      'رقم غير مسجل', 'رقم ما نعرفه', 'حساب شخصي', 'حساب فردي', 'حساب جديد', 'حساب بديل',
      'حساب باسم آخر', 'حساب فرد', 'حساب باسم فرد', 'حساب شخص', 'حساب وسيط مجهول', 'محفظة خاصة',
      'محفظة فردية', 'محفظة شخصية', 'محفظة شخص', 'الحساب الخاص', 'الدردشة الخاصة', 'رسالة خاصة',
      'خارج التطبيق', 'خارج المنصة', 'خارج القنوات', 'بدل التطبيق', 'بعيد عن التطبيق', 'جهة ثانية',
      'مرسل مجهول', 'مرسل غير معروف', 'مرسل غير مسجل', 'محادثة خاصة', 'جهة غير معروفة', 'بلا اسم مؤسسة',
      'في الخاص', 'على الخاص', 'في الشات', 'في الدردشة', 'عبر الدردشة', 'مستفيد جديد', 'مندوب مجهول',
      'عن طريق متصل', 'طرف مجهول', 'طرف ما نعرفه', 'خارج المتجر', 'بدون فتح التطبيق', 'حساب آمن',
      'في الدردشه', 'رسالة خارجية', 'خارج نظام الفواتير', 'ما يمر على النظام', 'بدون حماية المنصة',
      'حساب مشرف المجموعة', 'حساب شقيق المرسل', 'حسابه الجديد', 'باسم شقيق', 'باسم أخ', 'باسم مشرف',
      'باسم المتصل', 'جهة ما تعاملت معها', 'صندوق خاص', 'مسؤول جديد', 'المسؤول الجديد',
      'إلى وسيط', 'لوسيط', 'خارج السوق', 'طرف غير مرتبط', 'شخص قابلته'
    ]),
    identity: phrasePattern([
      'مصرف', 'البنك', 'البنكي', 'بنك', 'من البنك', 'المرسل يدعي', 'يدعي أنه', 'يدّعي', 'انتحال',
      'الدعم الفني', 'موظف الدعم', 'ممثل الدعم', 'فريق الدعم', 'جهة حكومية', 'جهة رسمية', 'المندوب',
      'متحدث باسم', 'يمثل جهة', 'منسوب', 'صفة رسمية', 'اسم المرسل', 'جهة معروفة', 'مرسل باسم',
      'جهة نظامية', 'ادعى', 'مزعوم', 'منتحل', 'المنتحل', 'ممثل الشركة', 'اسم المدير', 'شعار الجهة',
      'مقلد', 'المدير المفترض', 'صورة جهة', 'نفس صورة', 'حملة رسمية', 'خدمة العملاء', 'صفة حكومية'
    ]),
    verified: phrasePattern([
      'التطبيق الرسمي', 'الموقع الرسمي', 'عبر التطبيق المعتاد', 'التطبيق المعتاد', 'التطبيق المعروف',
      'الفرع المعتاد', 'المنصة الرسمية', 'بوابة جهة العمل', 'من حسابك الرسمي', 'داخل حسابك',
      'داخل التطبيق', 'داخل حسابي', 'داخل حسابه', 'صفحة الشركة المعتادة', 'من قناة مستقلة',
      'من التطبيق مباشرة', 'منصة العمل المعتمدة', 'بنتواصل من القناة الرسمية', 'القناة المعتمدة',
      'بدون رابط', 'فتحته بنفسك', 'بدأته', 'المفتوحة بنفسك', 'رقمك المحفوظ', 'نظام الموافقات المعتاد',
      'من التطبيق', 'المشاركة اختيارية', 'مشاركة الشاشة اختيارية', 'إيقافها من التطبيق'
    ]),
    payment: phrasePattern([
      'دفع', 'ادفع', 'دفعة', 'دفعة أولى', 'الدفع', 'رسوم', 'الرسوم', 'رسماً', 'سداد', 'سدّد', 'سددوا',
      'تحويل', 'حوّل', 'حولوا', 'الحوالة', 'حوالة', 'إيداع', 'مبلغ مالي', 'مبلغ', 'تسديد', 'تسديدها',
      'المبلغ', 'عربون', 'عربوناً', 'رسم', 'يدفع', 'تدفع', 'دفعها', 'دفعه', 'التحويل', 'دفعة مقدمة',
      'نقل الرصيد', 'شراء مهام', 'شحن جديد للمحفظة', 'سلفة', 'عمولة', 'تسدد', 'تحويلاً', 'يشحن رصيده',
      'يشحن المتقدم رصيده', 'شحن الرصيد', 'سحب الرصيد', 'أنقل الباقي', 'مبالغ', 'دفع رسوم',
      'تأمين نقدي', 'تأمين مقدم', 'نقداً', 'تسوية', 'المستفيد', 'أشتري ترقية', 'شراء ترقية'
    ], true),
    unexpected: phrasePattern([
      'مسبق', 'مسبقاً', 'مقدمة', 'رسوم تفعيل', 'رسوم تسجيل', 'رسوم ملف', 'رسوم قبول', 'رسوم ضمان',
      'رسوم إضافية', 'رسوم بسيطة', 'رسوم مستردة', 'دفعة شخصية', 'باسم شخص', 'قبل التوظيف',
      'قبل المقابلة', 'قبل الاستلام', 'قبل التسجيل', 'قبل التسليم', 'مب موجود', 'غير متوقعة',
      'غير مدرجة', 'غير معلنة', 'ما لها فاتورة', 'بدون فاتورة', 'دون فاتورة', 'من غير فاتورة',
      'قبل أي معاينة', 'قبل المعاينة', 'قبل مشاهدة', 'المبلغ مقدما', 'قبل الاسترداد', 'تأمين أول',
      'خارج العقد', 'قبل استلام', 'قبل مشاهدة العقار', 'فرق سعر قبل التوثيق', 'ما فيه إيصال',
      'بدون إيصال', 'دون إيصال', 'قبل أي زيارة', 'بعد الحوالة', 'تأمين مقدم', 'تأمين نقدي مقدم',
      'ما عاد تنفع', 'حتى تسترد', 'قبل استرداد', 'شراء باقة', 'شراء ترقية', 'قبل تفعيل', 'قبل اعتماد'
    ]),
    delivery: phrasePattern([
      'شحنة', 'الشحنة', 'شحنتك', 'طرد', 'الطرد', 'توصيل', 'التوصيل', 'شحن', 'الشحن', 'مندوب التوصيل',
      'إعادة تسليم', 'التسليم', 'رقم التتبع'
    ], true),
    reward: phrasePattern([
      'جائزة', 'جائزتك', 'الجوائز', 'مكافأة', 'مكافأتك', 'هدية', 'ربحت', 'فزت', 'فائز', 'قرعة',
      'سحب الجوائز', 'عرض خاص', 'فرصة نادرة', 'عرض حصري', 'مبلغ مجاني', 'الهدية', 'الجائزة', 'ربح',
      'هدية مجانية', 'سفر مجانية', 'قسيمة مجانية', 'تذكرة سفر مجانية'
    ], true),
    job: phrasePattern([
      'وظيفة', 'وظيفتك', 'توظيف', 'التوظيف', 'عرض عمل', 'التعيين', 'الترشيح', 'الوظيفي', 'المقابلة',
      'راتب أسبوعي', 'قبول فوري', 'عرض تدريب', 'قبول نهائي'
    ], true),
    investment: phrasePattern([
      'استثمار', 'الاستثمار', 'عائد', 'العائد', 'أرباح', 'الأرباح', 'مضاعفة', 'تداول', 'محفظة استثمارية',
      'دخل يومي', 'سحب الأرباح', 'أسحب الأرباح', 'زيادة ثابتة', 'أي خسارة', 'صاحب المبلغ', 'لوحة الأرباح'
    ], true),
    improbable: phrasePattern([
      'مضمون', 'مضمونة', 'ضمان الربح', 'بدون مخاطر', 'دون مخاطر', 'ما فيه خسارة', 'بلا خسارة',
      'ضاعف فلوسك', 'يتضاعف', 'يومي ثابت', 'من دون مقابلة', 'بدون مقابلة', 'فوري', 'بشكل فوري',
      'بدون خبرة', 'دون مشاركة', 'ما شاركت', 'بدون سحب', 'دون تسجيل مسبق', 'وعد بمكسب', 'صفر مخاطر',
      'شراء مهام', 'عائد ثابت مرتفع', 'شحن جديد للمحفظة', 'خسارة مستحيلة', 'أي خسارة مستحيلة',
      'كل ليلة', 'بدون ما يشوفون السيرة', 'دون مراجعة السيرة', 'سحب موقوف', 'السحب موقوف'
    ]),
    secrecy: phrasePattern([
      'سرية', 'لا تعلم أحد', 'لا تقول لأحد', 'بيننا', 'بيننا بس', 'لا تتصل', 'لا تكلم أحد',
      'يمنع الرجوع', 'تمنع الرجوع', 'يرفض المكالمة', 'لا تكلم البنك', 'لا توثق', 'لا تسجل الطلب', 'لا ترجع للفرع', 'يلغي الاعتراض', 'لو اتصلت', 'يرفض التحقق',
      'ما يبي أحد', 'بدون مراجعة', 'ما تراجع', 'لا تخبر', 'يطلب كتمان', 'لا تبلغ', 'لا تؤكد من أحد',
      'اللي يسأل محاسبه', 'يعطل إيصال', 'لا تستفسر', 'التوثيق مؤجل', 'مستحي يتكلم'
    ]),
    approval: phrasePattern([
      'الموافقة على إشعار', 'موافقة صاحب الجوال', 'وافق على إشعار', 'اعتماد الدخول', 'موافقة على الدخول',
      'موافقة تسجيل الدخول', 'قبول تسجيل الدخول', 'عملية مصادقة', 'إشعار موافقة', 'وافق على العملية',
      'أوافق على إشعار', 'إشعار الدخول', 'وافقت على تنبيه', 'موافقة مصرفية', 'وافق على الإشعار'
    ]),
    unfamiliar: phrasePattern([
      'ما بدأه', 'ما بدأته', 'لم تبدأه', 'بدون فتح التطبيق', 'دخول غريب', 'جهاز جديد', 'جهاز مو مألوف', 'جهاز لا تعرفه', 'جلسة مختلفة', 'اتصال غير متوقع',
      'أنت ما طلبته', 'ما طلبتها', 'غير معتاد', 'مجهول', 'مو حسابه', 'لا أعرفه', 'ما أعرفه',
      'ما نعرف عن', 'ما كنت فاتح', 'ما سويتها', 'لم أبدأها', 'ما عليه بيانات', 'لم أطلبها', 'سبق إلغاؤه',
      'ألغي', 'ألغيت الشحنة', 'طلب ملغي'
    ]),
    remoteAccess: phrasePattern([
      'التحكم الكامل', 'تحكم عن بعد', 'التحكم عن بعد', 'برنامج تحكم', 'صلاحية التحكم', 'تحكم بالجهاز',
      'التحكم بجهازك', 'مشاركة الشاشة', 'مشاركة سطح المكتب', 'إتاحة الشاشة', 'عرض الشاشة كاملة'
    ]),
    identityDocument: phrasePattern(['صورة الهوية', 'صور هويات', 'صورة هويتك', 'هوية المستلمين', 'صورة بطاقة الهوية'], true),
    recovery: phrasePattern(['استعادة الحساب', 'استرداد الحساب', 'تأمين الحساب', 'نموذج استرداد', 'طلب استعادة']),
    change: phrasePattern([
      'غير', 'تغير', 'يغير', 'تغيير', 'انتقل', 'ينتقل', 'نقل', 'استبدل', 'البديل', 'جديدة', 'جديد',
      'تحويل الإعانة', 'تعديل جهة التحويل', 'المستفيد المعدل', 'تبديل', 'بدلوا', 'صار', 'في الهامش'
    ]),
    otherParty: phrasePattern([
      'طرف ثالث', 'طرف خارجي', 'طرف آخر', 'شخص آخر', 'حساب فردي', 'حساب شخصي', 'جهة خاصة',
      'جهة مختلفة', 'جهة أخرى', 'باسم الوسيط', 'باسمه', 'باسم الكاتب', 'باسم جهة مختلفة',
      'باسم كاتب', 'باسم بائع', 'باسم المرسل', 'اسم شخص', 'إلى شخص', 'عهدة شخص', 'محفظة البائع',
      'طرف غير وارد', 'لحساب المندوب', 'ليس في العقد', 'ما هو في العقد', 'ما هو مسجل', 'مو مسجل'
    ]),
    diversionContext: phrasePattern([
      'عنوان الاستلام', 'جهة الاستلام', 'وجهة الاستلام', 'المستفيد', 'رقم الإيداع', 'الرقم المحول',
      'التزام مالي', 'قسط', 'إعانة', 'تبرع', 'الفاتورة', 'فاتورة', 'التسوية', 'فاتورة مطبوعة',
      'العقد', 'عقد', 'وجهة السداد', 'حساب', 'تسوية', 'إيداع', 'إيصال', 'شحنة', 'كشف الحساب'
    ], true),
    control: phrasePattern([
      'صلاحية تحكم', 'صلاحية وصول', 'صلاحيات وصول', 'إقرار وصول', 'وصول كامل', 'الوصول لحسابك',
      'السيطرة على الجهاز', 'تسجيل الشاشة', 'تحكم دائم', 'مشاهدة الشاشة', 'التحكم بالهاتف',
      'تشغيل مشاركة الشاشة', 'تفعيل التحكم', 'وصول إلى الملف المالي'
    ]),
    consent: phrasePattern([
      'قبول جهاز', 'وثق جهاز', 'ربط جهاز', 'إضافة جهاز', 'توثيق جهاز', 'نقل الرقم', 'نقل الشريحة',
      'تبديل الشريحة', 'تفعيل الشريحة', 'الموافقة على العملية', 'السماح بالعملية', 'السماح بعملية',
      'اعتماد عملية', 'ترخيص عملية', 'تأكيد التحويل', 'تأكيد الاستلام'
    ]),
    conditionalBefore: phrasePattern([
      'قبل', 'ما ينفتح إلا', 'ما يفتح إلا', 'ما يتم الا', 'لا يكتمل إلا', 'بعد ما', 'لين',
      'عشان', 'مقابل', 'مرهون', 'مربوط', 'يستلزم', 'يتوقف على', 'لن يكتمل', 'يتطلب',
      'لا يظهر', 'لا يطلع', 'حتى يصير', 'يلزم', 'لازم', 'يشترط'
    ]),
    withheld: phrasePattern([
      'صرف', 'رصيد', 'السحب', 'استرداد', 'فك الحجز', 'فك التجميد', 'استعادة الرصيد',
      'تحرير الدفعة', 'إتاحة المبلغ', 'إظهار المبلغ', 'إظهار الفاتورة', 'معاينة',
      'تعيين', 'فتح العرض', 'فتح التقييم', 'تقييم الطلب', 'إغلاق الطلب', 'منح المقعد',
      'تسليم', 'استلام', 'الحوالة القادمة', 'ترخيص', 'إطلاق الدفعة'
    ], true),
    abnormalFee: phrasePattern([
      'رسوم جديدة', 'رسوم فورية', 'كل محاولة', 'كل دفعة', 'كل سحب', 'رسوم لكل', 'ادفع مرتين',
      'دفعة جديدة', 'تكلفة إثبات', 'إثبات الجدية', 'رسم تجميد', 'دفعة تفعيل', 'فلوس أول',
      'سلفة', 'عمولة مسبقة', 'بلا سند', 'بلا إيصال', 'رقم مكرر', 'أتعاب قبل',
      'يدفع للمدرب', 'يحوله للمدرب', 'حول للمدرب'
    ]),
    receiptDiscrepancy: phrasePattern([
      'مبلغ زائد', 'حوالة زائدة', 'قبل ظهور', 'قبل ظهوره', 'ما وصل', 'ما وصلت', 'ما دخلت',
      'ما بان', 'ما ظهر', 'ما ظهر في السجل', 'غير ظاهر', 'غير موجود في كشف', 'فرق المبلغ',
      'الفرق قبل', 'يعيد الفرق', 'ترجع الفرق', 'يسترد الفرق', 'بس صورة', 'صورة إثبات تحويل'
    ]),
    familiarVoice: phrasePattern([
      'صوت قريب', 'صوت الوالد', 'صوت الولد', 'صوت الأخت', 'صوت صديق', 'تسجيل صوت',
      'مقطع صوت', 'فويس', 'الصوت', 'تشابه الصوت', 'يتكلم بصوت', 'يشبه صوته'
    ]),
    preventCheck: phrasePattern([
      'عطل المايك', 'الميكروفون خربان', 'ما يقدر يتصل', 'أجل الاتصال', 'لا تتصل',
      'الرجوع يلغي', 'بيطير الاعتراض', 'ما فيه اتصال', 'رافض يكلم', 'لا توثق',
      'لا تأكد', 'بدون إثبات', 'قبل نهاية المكالمة', 'لا تراجع', 'الرجوع للمكتب'
    ])
  };

  const ANALYSIS_PATTERNS = Object.entries({ ...TERMS, ...PATTERNS });

  const INDICATORS = {
    credentials: ['طلب بيانات حساسة', 'اجتمع ذكر رمز أو بيان حساس مع صيغة طلب أو مشاركة. تحقّق عبر القناة الرسمية.', 50],
    untrustedEntry: ['إدخال بيانات في وجهة غير مؤكدة', 'اجتمع ذكر بيانات حساسة مع إدخالها عبر رابط أو قناة تحتاج إلى تحقق.', 38],
    deadline: ['استعجال مرتبط بإجراء', 'ظهر ضغط زمني قرب طلب إجراء. خذ وقتك للتحقق من مصدر الرسالة.', 14],
    threat: ['تهديد مشروط', 'ارتبط احتمال إيقاف خدمة أو حساب بطلب إجراء أو بضغط زمني.', 26],
    external: ['قناة خارجية أو بديلة', 'يظهر تحويل إلى قناة بديلة قرب طلب إجراء. ارجع إلى القناة المعتمدة للجهة.', 25],
    payment: ['دفع يحتاج إلى تحقق', 'اجتمعت إشارة دفع مع رسوم مقدّمة أو غير معتادة أو قناة خاصة.', 36],
    delivery: ['رسوم شحن في سياق غير معتاد', 'ارتبط ذكر الشحنة بطلب دفع في قناة بديلة أو تحت ضغط.', 19],
    identity: ['ادعاء صفة عبر قناة غير معتادة', 'وردت صفة جهة أو موظف مع تغيير في القناة أو طلب حساس.', 22],
    reward: ['جائزة أو مكافأة بشروط مريبة', 'وردت جائزة مرتبطة بشرط يحتاج إلى تحقق مثل الدفع أو مشاركة البيانات.', 31],
    job: ['رسوم أو وعود مرتبطة بالتوظيف', 'ورد عرض عمل أو توظيف مع دفعة أو وعد يحتاج إلى تحقق.', 32],
    investment: ['وعد استثماري أو تحويل غير معتاد', 'ورد استثمار مع ضمان غير معتاد أو طلب تحويل عبر قناة بديلة.', 37],
    secrecy: ['ضغط للابتعاد عن قناة تحقق مستقلة', 'ارتبط طلب مالي أو عاجل بتنبيه لإبقاء الموضوع سرياً أو ترك التحقق المعتاد.', 34],
    approval: ['اعتماد دخول أو عملية غير متوقعة', 'ورد طلب اعتماد عملية أو إشعار في سياق غير معتاد. راجع نشاطك من التطبيق مباشرة.', 43],
    remoteAccess: ['طلب صلاحية وصول إلى الجهاز', 'ورد طلب للتحكم بالجهاز أو مشاركة شاشته. تحقّق من الدعم عبر القناة المعتمدة.', 44],
    identityDocument: ['طلب مستند هوية عبر قناة بديلة', 'ورد ذكر صورة مستند هوية مع طلب إرسالها خارج المسار المعتاد.', 38],
    maskedLink: ['رابط بصيغة مموّهة', 'تبدو الكتابة كعنوان ويب مع علامات تفصل النطاق أو تغيّر شكل البروتوكول. افحص مصدر النص.', 16],
    beneficiary: ['تغيير وجهة الاستلام أو الدفع', 'ورد تغيير في المسار مع طرف أو حساب يحتاج إلى تحقق مستقل.', 33],
    conditionalFee: ['شرط دفع أو إفصاح قبل الحصول على خدمة', 'ورد ربط الاستلام أو المعاينة أو صرف الرصيد بدفعة متكررة أو غير موثقة.', 35],
    receiptConflict: ['إثبات دفع يحتاج إلى مراجعة', 'ورد طلب مالي مع فرق أو سجل لا يؤكد وصول العملية. راجع كشفك مباشرة.', 37],
    unusualConsent: ['اعتماد جهاز أو نقل خدمة في سياق غير معتاد', 'تحقق ممن بدأ الطلب من التطبيق أو مقدم الخدمة قبل اعتماد الجهاز أو العملية.', 38],
    misplacedControl: ['وصول إلى الجهاز أو بياناته', 'ارتبط طلب وصول بجهة أخرى أو بشرط غير متوقع. راجع مزوّد الخدمة من قناة مستقلة.', 42],
    avoidVerification: ['عائق أمام التحقق المستقل', 'يرتبط طلب بمهلة أو تغيير في المسار مع ما يحول دون التحقق.', 32],
    familiarVoice: ['اعتماد على صوت مألوف مع طلب مالي', 'تحقّق من الشخص بالاتصال على رقم محفوظ قبل الاستجابة.', 34],
    sensitiveRoute: ['طلب بيانات حساسة عبر قناة تحتاج إلى تحقق', 'اجتمعت إشارة إلى بيانات الهوية أو البطاقة أو الدخول مع طلب تسليمها أو إدخالها في قناة أخرى.', 43],
    qrDestination: ['رمز يؤدي إلى طلب حساس', 'ارتبط الرمز أو الملصق بإجراء حساس أو بوجهة مختلفة. تحقّق من العنوان عبر الجهة التي تعرفها.', 35],
    deviceProtection: ['طلب تعطيل حماية أثناء إجراء تقني', 'وردت إشارة إلى تجاوز تنبيه أو إيقاف حماية. تحقّق من التعليمات عبر مركز المساعدة الذي تعرفه.', 46],
    refundFee: ['دفعة مرتبطة باسترداد أو تحرير رصيد', 'وردت تكلفة إضافية أو اختبارية مع وعد بإرجاع مبلغ أو فتح السحب. راجع سجل العملية من التطبيق.', 37],
    link: ['رابط داخل النص', 'اقرأ اسم المضيف أو استخدم فاحص الروابط قبل فتحه.', 5]
  };

  function normalizeWithOffsets(raw) {
    let text = '';
    let offset = 0;
    const starts = [];
    const ends = [];
    for (const character of raw) {
      const start = offset;
      offset += character.length;
      const normalized = fold(character);
      if (!normalized && ends.length) ends[ends.length - 1] = offset;
      text += normalized;
      for (let index = 0; index < normalized.length; index += 1) {
        starts.push(start);
        ends.push(offset);
      }
    }
    return { text, starts, ends };
  }

  function invalid(error, truncated = false) {
    return { valid: false, error, score: null, level: 'insufficient', indicators: [], matches: [], truncated };
  }

  function originalSpan(normalized, start, end) {
    return { start: normalized.starts[start], end: normalized.ends[end - 1] };
  }

  function findEmbeddedLinks(normalized) {
    const links = [];
    for (const [pattern, indicator] of [[MASKED_LINK, 'maskedLink'], [URL_PATTERN, 'link']]) {
      for (const match of normalized.text.matchAll(pattern)) {
        const end = match.index + match[0].length;
        // A masked form takes precedence over a nested ordinary link match.
        if (links.some((link) => link.index < end && link.end > match.index)) continue;
        links.push({ index: match.index, end, span: originalSpan(normalized, match.index, end), indicator });
      }
    }
    return links.sort((a, b) => b.index - a.index);
  }

  function localConcepts(word) {
    const matched = new Set();
    for (const prefix of [word, word.replace(LOCAL_PREFIXES, '')]) {
      for (const form of [prefix, prefix.replace(LOCAL_SUFFIXES, '')]) {
        if (form.length < 2) continue;
        for (const concept of CONCEPT_INDEX.get(form) || []) matched.add(concept);
      }
    }
    return matched;
  }

  function analyzeMessage(raw) {
    if (typeof raw !== 'string') return invalid('أدخل نص رسالة تجريبية للفحص.');
    if (raw.length > MAX_MESSAGE_LENGTH) {
      return invalid(`الحد الأقصى للفحص ${MAX_MESSAGE_LENGTH} حرفاً. اختصر النص ثم أعد الفحص.`, true);
    }
    if (!raw.trim()) return invalid('أدخل نص رسالة تجريبية للفحص.');

    const normalized = normalizeWithOffsets(raw);
    if (!/\p{L}|\p{N}/u.test(normalized.text)) return invalid('أدخل نصاً يحتوي على كلمات أو أرقام للفحص.');
    const signals = new Map();

    function record(id, spans) {
      const existing = signals.get(id) || [];
      for (const span of spans) existing.push({ ...span, indicatorId: id });
      signals.set(id, existing);
    }

    const embeddedLinks = findEmbeddedLinks(normalized);
    let prose = normalized.text;
    for (const link of embeddedLinks) {
      record(link.indicator, [link.span]);
      // Dots in an embedded URL must not create new clauses or join unrelated words.
      prose = `${prose.slice(0, link.index)}#${' '.repeat(link.end - link.index - 1)}${prose.slice(link.end)}`;
    }

    const clauses = [];
    for (const sentence of prose.matchAll(SENTENCE_PATTERN)) {
      let start = 0;
      for (const turn of sentence[0].matchAll(TURN_PATTERN)) {
        clauses.push({ text: sentence[0].slice(start, turn.index), index: sentence.index + start });
        start = turn.index + turn[0].length;
      }
      clauses.push({ text: sentence[0].slice(start), index: sentence.index + start });
    }

    function scanMentions(clause) {
      const mentions = {};
      for (const [name, pattern] of ANALYSIS_PATTERNS) {
        mentions[name] = Array.from(clause.text.matchAll(pattern), (match) =>
          originalSpan(normalized, clause.index + match.index, clause.index + match.index + match[0].length)
        );
      }
      for (const name of Object.keys(CONCEPTS)) mentions[`sense_${name}`] = [];
      for (const match of clause.text.matchAll(WORD_PATTERN)) {
        const start = clause.index + match.index;
        const span = originalSpan(normalized, start, start + match[0].length);
        const negated = NEGATED_PREFIX.test(clause.text.slice(Math.max(0, match.index - 24), match.index));
        for (const concept of localConcepts(match[0])) {
          if (!negated || !['request', 'payment', 'transfer'].includes(concept)) mentions[`sense_${concept}`].push(span);
        }
      }
      mentions.embeddedLink = embeddedLinks.filter((link) => link.index >= clause.index &&
        link.index < clause.index + clause.text.length).map((link) => link.span);
      return mentions;
    }

    let previous;
    for (const clause of clauses) {
      const mentions = scanMentions(clause);
      const has = (name) => mentions[name].length > 0;
      const flag = (id, ...names) => record(id, names.flatMap((name) => mentions[name]));
      const directAction = has('disclose') || has('enter') || has('payment') || has('linkAction') || has('insist');
      const untrustedChannel = has('external') || (has('linkAction') && !has('verified'));
      const pressure = has('urgency') || has('threat');
      const requestsSecret = has('disclose') || (has('insist') && !has('enter')) || (has('recovery') && untrustedChannel);
      const directSecret = has('secret') && requestsSecret && (!has('verified') || untrustedChannel);

      // Explicit safety guidance applies to its own clause. A contrasting request is evaluated separately.
      const prior = previous;
      previous = { index: clause.index, end: clause.index + clause.text.length, mentions };
      if (has('protective')) continue;

      const adjacent = prior && clause.index - prior.end <= 20 && prior.end - prior.index <= 130 &&
        !prior.mentions.protective.length && !prior.mentions.verified.length;
      const nearby = (name) => has(name) || Boolean(adjacent && prior.mentions[name].length);
      const flagNearby = (id, ...names) => {
        record(id, names.flatMap((name) => [...mentions[name], ...(adjacent ? prior.mentions[name] : [])]));
      };
      const paymentMention = has('payment') && !has('noPayment');
      const paymentRequest = paymentMention || (has('abnormalFee') && has('conditionalBefore') && !has('noPayment'));
      const subjectOfRequest = directAction || has('conditionalBefore') || has('consent') || has('control') ||
        (has('change') && has('otherParty'));

      if (directSecret) flag('credentials', 'secret', 'disclose', 'insist');
      if (has('secret') && has('enter') && untrustedChannel) flag('untrustedEntry', 'secret', 'enter', 'linkAction', 'external');
      if (has('urgency') && directAction && !has('verified')) flag('deadline', 'urgency');
      if (has('threat') && (directAction || has('urgency')) && !has('verified')) flag('threat', 'threat', 'insist');
      if (has('external') && directAction) flag('external', 'external');
      if (paymentMention && (has('external') || (has('unexpected') && !has('verified')))) {
        flag('payment', 'payment', 'unexpected', 'external');
      }
      if (has('secrecy') && (pressure || has('payment') || has('external'))) flag('secrecy', 'secrecy', 'urgency', 'external');
      if (has('approval') && (has('unfamiliar') || untrustedChannel) && !has('verified')) flag('approval', 'approval', 'unfamiliar');
      if (has('remoteAccess') && directAction && !has('verified')) flag('remoteAccess', 'remoteAccess', 'external');
      if (has('identityDocument') && directAction && (has('external') || has('unfamiliar') || directSecret)) {
        flag('identityDocument', 'identityDocument', 'external');
      }
      if (has('delivery') && paymentMention && (untrustedChannel || pressure)) flag('delivery', 'delivery', 'payment');
      if (has('identity') && (has('external') || directSecret)) flag('identity', 'identity', 'external');
      if (has('reward') && (has('improbable') || paymentMention || directSecret || (has('external') && pressure))) {
        flag('reward', 'reward', 'improbable', 'payment');
      }
      if (has('job') && (has('improbable') || (has('unexpected') && !has('noPayment')) || (paymentMention && untrustedChannel))) {
        flag('job', 'job', 'improbable', 'payment', 'unexpected');
      }
      if (has('investment') && (has('improbable') || (paymentMention && has('external')))) {
        flag('investment', 'investment', 'improbable', 'payment');
      }

      if (has('verified')) continue;
      if (has('otherParty') && (nearby('change') || nearby('payment')) && nearby('diversionContext')) {
        flagNearby('beneficiary', 'otherParty', 'change', 'diversionContext');
      }
      if (paymentRequest && nearby('withheld') && has('conditionalBefore') &&
          (has('abnormalFee') || has('unexpected') || has('otherParty') || has('job'))) {
        flagNearby('conditionalFee', 'payment', 'abnormalFee', 'withheld', 'conditionalBefore');
      }
      if (has('receiptDiscrepancy') && nearby('payment') && (has('conditionalBefore') || has('insist'))) {
        flagNearby('receiptConflict', 'receiptDiscrepancy', 'payment', 'conditionalBefore');
      }
      if (has('consent') && (nearby('unfamiliar') || nearby('otherParty') ||
          (has('conditionalBefore') && (nearby('reward') || nearby('preventCheck'))))) {
        flagNearby('unusualConsent', 'consent', 'unfamiliar', 'otherParty');
      }
      if (has('control') && (has('otherParty') || has('conditionalBefore') || has('external') || has('unfamiliar'))) {
        flag('misplacedControl', 'control', 'otherParty', 'conditionalBefore', 'external');
      }
      if (has('preventCheck') && subjectOfRequest && (nearby('urgency') || nearby('change') || nearby('payment'))) {
        flagNearby('avoidVerification', 'preventCheck', 'urgency', 'change', 'payment');
      }
      if (nearby('familiarVoice') && paymentRequest && (nearby('preventCheck') || nearby('urgency') || nearby('unfamiliar'))) {
        flagNearby('familiarVoice', 'familiarVoice', 'payment', 'preventCheck');
      }
      if (has('secret') && has('conditionalBefore') && nearby('withheld') && !has('verified')) {
        flagNearby('untrustedEntry', 'secret', 'conditionalBefore', 'withheld');
      }

      const cue = (...names) => names.some(nearby);
      const unfamiliarRoute = cue('outside', 'external', 'otherParty');
      const linkRoute = cue('embeddedLink') && (has('linkDestination') || has('linkAction') || has('sense_request'));
      const preventCheck = cue('verificationBlock', 'preventCheck', 'secrecy');
      const secretMaterial = cue('credentialObject', 'screenProof', 'identityDocument', 'secret');
      const request = subjectOfRequest || has('sense_request') || has('approvalAction');
      const unstatedFee = has('unusualCost') && !has('noPayment');
      const financialAction = !has('noPayment') && (paymentMention || has('sense_transfer') || unstatedFee);
      const selfService = has('independent') && !preventCheck && !unfamiliarRoute;
      if (selfService) continue;

      if (request && secretMaterial && (unfamiliarRoute || linkRoute || preventCheck || has('screenProof'))) {
        flagNearby('sensitiveRoute', 'credentialObject', 'screenProof', 'identityDocument', 'secret', 'outside', 'verificationBlock', 'embeddedLink');
      }
      if (cue('qrObject') && cue('scanAction') && (secretMaterial || unfamiliarRoute || (financialAction && preventCheck))) {
        flagNearby('qrDestination', 'qrObject', 'scanAction', 'credentialObject', 'outside', 'sense_payment');
      }
      if (has('approvalAction') && cue('approvalTarget', 'consent', 'sense_account') &&
          cue('sense_role', 'unfamiliar', 'conditionalBefore', 'economicCondition', 'outside', 'qrObject')) {
        flagNearby('unusualConsent', 'approvalAction', 'approvalTarget', 'consent', 'sense_account', 'outside');
      }
      if (has('removeProtection') && cue('sense_access', 'remoteAccess', 'control', 'sense_role')) {
        flagNearby('deviceProtection', 'removeProtection', 'sense_access', 'remoteAccess');
      }
      if (financialAction && (preventCheck || (unfamiliarRoute && (cue('sense_switch', 'sense_role') || linkRoute)))) {
        flagNearby('beneficiary', 'sense_transfer', 'sense_switch', 'outside', 'verificationBlock', 'sense_role');
      }
      if (unstatedFee && cue('refundOrRelease', 'receiptDiscrepancy') && cue('economicCondition', 'conditionalBefore', 'unexpected')) {
        flagNearby('refundFee', 'unusualCost', 'refundOrRelease', 'economicCondition');
      }
      if (financialAction && cue('economicCondition', 'conditionalBefore') &&
          (unstatedFee || unfamiliarRoute) && cue('sense_hiring', 'sense_delivery', 'sense_reward', 'withheld')) {
        flagNearby('conditionalFee', 'sense_transfer', 'unusualCost', 'economicCondition', 'outside', 'sense_hiring', 'sense_delivery', 'sense_reward');
      }
      if (has('advanceBalance') && cue('sense_hiring', 'job') && cue('economicCondition', 'conditionalBefore')) {
        flagNearby('job', 'advanceBalance', 'sense_hiring', 'economicCondition');
      }
      if (has('guaranteed') && cue('sense_invest') && !has('noPayment')) {
        flagNearby('investment', 'guaranteed', 'sense_invest');
      }
      if (preventCheck && (financialAction || secretMaterial || has('approvalAction')) &&
          cue('sense_switch', 'sense_role', 'urgency', 'economicCondition', 'threat', 'approvalTarget')) {
        flagNearby('avoidVerification', 'verificationBlock', 'preventCheck', 'urgency', 'sense_switch', 'sense_transfer');
      }
    }

    const indicators = [];
    let score = 0;
    for (const [id] of signals) {
      const [label, explanation, weight] = INDICATORS[id];
      score += weight;
      indicators.push({ id, label, explanation });
    }
    score = Math.min(100, score);
    const spans = Array.from(signals.values()).flat().sort((a, b) => a.start - b.start || b.end - a.end);
    const matches = [];
    for (const span of spans) {
      if (matches.length === MAX_HIGHLIGHTS) break;
      if (span.start >= (matches.at(-1)?.end || 0)) matches.push(span);
    }

    return {
      valid: true, error: '', score,
      level: score >= HIGH_SCORE ? 'high' : score >= MEDIUM_SCORE ? 'medium' : 'low',
      indicators, matches, truncated: false
    };
  }

  function redactForReview(raw) {
    if (typeof raw !== 'string' || raw.length > MAX_MESSAGE_LENGTH) {
      return { valid: false, text: '', replacements: 0 };
    }

    let replacements = 0;
    function redact(text, pattern, replacement) {
      return text.replace(pattern, () => {
        replacements += 1;
        return replacement;
      });
    }

    let text = raw;
    for (const { span } of findEmbeddedLinks(normalizeWithOffsets(raw))) {
      text = `${text.slice(0, span.start)}[رابط محذوف]${text.slice(span.end)}`;
      replacements += 1;
    }
    text = redact(text, /[\p{L}\p{N}_.%+\-]+@[\p{L}\p{N}.\-]+\.[\p{L}]{2,}/gu, '[بريد محذوف]');
    text = redact(text, /(?<![\p{L}\p{N}@])(?:[\p{L}\p{N}\-]+\.)+[\p{L}]{2,}(?=[\s/?#:),.!،؛]|$)[^\s<>«»)]*/gu, '[نطاق محذوف]');
    text = redact(text, /(?<![A-Z0-9])[A-Z]{2}[ \-]*\d{2}(?:[ \-]*[A-Z0-9]){11,30}(?![A-Z0-9])/gu, '[حساب محذوف]');
    text = redact(text, /(?:رمز(?:\s+(?:التحقق|التفعيل|الدخول|الأمان))?|كود(?:\s+التحقق)?|كلمة\s+(?:المرور|السر)|otp|cvv|pin)\s*(?:(?:هو|هي)\s*|[:=：]\s*)[\p{L}\p{N}!@#$%&*_.\-]{3,}/giu, '[بيان محذوف]');
    text = redact(text, /(?:رمز\s+(?:التحقق|التفعيل|الدخول|الأمان)|كود\s+التحقق|otp|cvv|pin)\s+\p{Nd}{3,8}(?!\p{Nd})/giu, '[بيان محذوف]');
    text = redact(text, /(?<!\p{Nd})\+?\p{Nd}(?:[ ()\-.]*\p{Nd}){6,}(?!\p{Nd})/gu, '[رقم محذوف]');

    return { valid: true, text, replacements };
  }

  return Object.freeze({ analyzeMessage, redactForReview, MAX_MESSAGE_LENGTH });
})();

if (typeof module === 'object' && module.exports) {
  module.exports = FraudAnalyzer;
}
