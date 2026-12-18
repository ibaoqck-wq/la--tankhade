const DigitalTraining = (() => {
  const trainingGames = [
    { id: 'signs', title: 'اصطد العلامة', instruction: 'اختر العلامة التي تدعوك إلى التوقّف والتحقّق.' },
    { id: 'passport', title: 'جواز الحصانة الرقمية', instruction: 'اختر تصرّفًا يحميك لتحصل على ختم كل محطة.' },
    { id: 'call', title: 'المكالمة الاحتيالية الصوتية', instruction: 'استمع إلى وصف المكالمة أو اقرأه، ثم اختر كيف تتصرّف.' },
    { id: 'cards', title: 'بطاقات حيل المحتال', instruction: 'فكّر في التصرّف المناسب، ثم اقلب البطاقة لتراجع الإجابة.' },
    { id: 'escape', title: 'غرفة الهروب الرقمية', instruction: 'اختر التصرّف الأنسب في ثلاثة مواقف خلال عشر دقائق. يمكنك إيقاف المؤقت والمتابعة بالوقت الذي تحتاجه.' },
    { id: 'weekly', title: 'التحدي الأسبوعي', instruction: 'ثلاثة مواقف تتغيّر في بداية كل أسبوع. يمكنك إعادة الجولة دون مشاركة نتيجتك.' }
  ];

  const callText = 'موقف تدريبي. اتصل شخص مجهول بلينا. الصوت يشبه صوت قريب لها، وقال إن هناك مشكلة عاجلة تستلزم تحويلاً. ظهر رقم غير مألوف ولم تتمكن لينا من تأكيد هوية المتصل. ماذا تفعل لينا؟';
  const cases = {
    delivery: {
      title: 'الشحن', body: 'تنتظر جنى شحنة من متجر وادي الورق، وهو متجر تخيلي. تطلب منها رسالة غير متوقعة دفع رسوم خلال مهلة قصيرة، بينما لا تظهر أي رسوم في صفحة الطلب.',
      answers: ['العجلة والرسوم غير المتوقعة', 'وجود شحنة تنتظرها', 'ذِكر اسم المتجر في الرسالة'],
      correct: 0, explanation: 'توقّفي وافتحي صفحة الطلب من التطبيق الذي استخدمتِه عند الشراء.'
    },
    jobs: {
      title: 'الوظائف', body: 'أمام فارس إعلان عن وظيفة في شركة غيم البنفسج الخيالية. يشترط الإعلان دفع رسوم قبل المقابلة ويمنح مهلة قصيرة.',
      answers: ['اسم الشركة', 'دفع رسوم قبل المقابلة', 'ذِكر موعد للمقابلة'],
      correct: 1, explanation: 'افتح صفحة التوظيف الرسمية بنفسك، وتجنّب إرسال المال أو بيانات وثائقك إلى صاحب الإعلان.'
    },
    store: {
      title: 'المتاجر المزيّفة', body: 'تعرض صفحة مجهولة متجراً باسم بيت الألوان الخيالي. يعلن المتجر عن تخفيض كبير، ويقبل الدفع بتحويل المبلغ إلى حساب شخصي فقط.',
      answers: ['التسوق من الجوال', 'ظهور صور منتجات', 'طلب تحويل المبلغ إلى حساب شخصي فقط'],
      correct: 2, explanation: 'توقّف قبل الشراء وتحقّق من المتجر وطرق الدفع وسياسة الاسترجاع عبر مصادر مستقلة.'
    },
    money: {
      title: 'المال والمدفوعات', body: 'لاحظ سالم عملية غير مألوفة في كشف حسابه. تلقّى رسالة من شخص لا يعرفه يعرض حل المشكلة مقابل بيانات الحساب.',
      answers: ['الاتصال بالبنك من التطبيق أو عبر الرقم المدوّن على البطاقة', 'الرد على المرسل وطلب المساعدة', 'انتظار رسالة أخرى قبل أي إجراء'],
      correct: 0, explanation: 'اتصل بالبنك من قناة تعرفها. أوقف البطاقة عند الحاجة واحتفظ بتفاصيل العملية.'
    },
    investment: {
      title: 'الاستثمار', body: 'يعرض إعلان تخيلي فرصة في مشروع مرجان السحاب، ويذكر أرباحاً مرتفعة مضمونة. تقرأ نور وصف العرض لأول مرة.',
      answers: ['اتّخاذ القرار اعتمادًا على الإعلان', 'التحقق من الترخيص عبر الجهة الرقابية المستقلة', 'الاكتفاء بسؤال صاحب الإعلان عن الضمان'],
      correct: 1, explanation: 'تحقّق من الترخيص لدى الجهة الرقابية، وافهم المخاطر قبل اتخاذ قرار.'
    },
    romance: {
      title: 'الاحتيال العاطفي', body: 'يتحدث زياد منذ فترة مع حساب غير معروف الهوية. يقول صاحب الحساب إنه في أزمة ويطلب تحويلاً، ويطلب من زياد إبقاء الأمر سراً.',
      answers: ['التحويل لأن الحساب سبق أن تحدث معه', 'إرسال صورة الوثائق لإثبات الثقة', 'التوقف واستشارة شخص موثوق'],
      correct: 2, explanation: 'الضغط العاطفي وطلب السرية سببان للتوقّف والتحقّق. لا تحوّل مالًا قبل التحقّق من هوية الطرف الآخر.'
    },
    account: {
      title: 'سرقة الحساب', body: 'لاحظت هدى جلسة دخول لا تعرفها. فتحت حسابها من التطبيق المعتاد وظهر لها تنبيه عن جهاز جديد.',
      answers: ['إنهاء الجلسات غير المعروفة وتغيير كلمة المرور وتفعيل التحقق بخطوتين', 'الاكتفاء بإغلاق إشعار التطبيق', 'مشاركة كلمة المرور مع زميل للمساعدة'],
      correct: 0, explanation: 'استعمل أدوات استرداد الحساب الرسمية، وراجع أجهزة الدخول ووسائل الاسترداد.'
    },
    voice: {
      title: 'الصوت المستنسخ', body: callText,
      answers: ['اتخاذ القرار اعتمادًا على الصوت وحده', 'إنهاء المكالمة والاتصال برقم قريبها المحفوظ', 'إرسال معلومات شخصية لتأكيد الهوية'],
      correct: 1, explanation: 'تشابه الصوت لا يثبت الهوية. اتصل بالرقم المحفوظ أو استخدم طريقة تحقّق اتفقتما عليها.'
    },
    prize: {
      title: 'الجوائز', body: 'ظهر لريم إشعار تدريبي عن جائزة من مسابقة نجمة الورق الخيالية لم تشارك فيها. يطلب الإشعار دفع رسوم لاستلام الجائزة.',
      answers: ['الدفع للتأكد من الجائزة', 'نشر الإشعار في مجموعة الأسرة', 'التوقف والتحقق من المشاركة عبر مصدر موثوق'],
      correct: 2, explanation: 'تعامل بحذر مع جوائز لم تتوقعها ورسوم الاستلام. تجنب إعادة نشر مضمون مشبوه.'
    },
    code: {
      title: 'رموز التحقق', body: 'وصل أحمد رمز دخول إلى حسابه دون أن يحاول تسجيل الدخول. ثم طلب منه شخص في محادثة جديدة إرسال الرمز.',
      answers: ['عدم مشاركة الرمز ومراجعة الحساب من التطبيق المعتاد', 'مشاركة الرمز لحل المشكلة', 'إرسال لقطة شاشة تشمل الرمز'],
      correct: 0, explanation: 'رمز التحقق مؤقت ويخصّك وحدك. راجع نشاط حسابك إذا وصلك رمز لم تطلبه.'
    }
  };

  const contextualCases = {
    signs: [
      {
        title: 'مسار دفع تبدّل',
        body: 'طلبت العنود إصلاح دراجتها من ورشة خيالية. بقي السعر والموعد كما في الفاتورة، لكن إشعاراً لاحقاً غيّر المستفيد إلى اسم فرد. في صفحة الحجز ما زال المستفيد هو الورشة.',
        answers: ['بقاء موعد التسليم', 'اختلاف اسم المستفيد عمّا ورد في الفاتورة', 'مطابقة مبلغ الإصلاح'],
        correct: 1,
        hint: 'قارني تفاصيل الإشعار بسجل الحجز الذي فتحته العنود بنفسها.',
        explanation: 'تطابق المبلغ والموعد لا يثبت هوية مستفيد جديد. تتأكد العنود من الورشة عبر رقم الحجز المحفوظ قبل الدفع.'
      },
      {
        title: 'مهلة في الحساب المعتاد',
        body: 'فتح راشد حساب الحجز الذي يستخدمه عادة ووجد أن آخر موعد لتعديل زيارته بعد ساعة. ظهرت بيانات الزيارة نفسها، والتعديل متاح داخل الحساب دون سداد أو إرسال معلومات في محادثة.',
        answers: ['كلمة «آخر» تكفي للحكم', 'قرب الوقت يعني إلغاء الحساب', 'يمكن متابعة التعديل في صفحة الحجز التي بدأ منها'],
        correct: 2,
        hint: 'اسأل من أين بدأ راشد وهل تغيّرت الجهة التي تستقبل الإجراء.',
        explanation: 'قد تكون المهلة جزءاً عادياً من الحجز. يراجع راشد الموعد داخل الحساب الذي فتحه بنفسه، ويعود للتحقق إذا تغيّرت القناة أو ظهرت مطالبة جديدة.'
      },
      {
        title: 'إشعاران في وقت واحد',
        body: 'وافقت ليلى على تحديث رقمها داخل التطبيق الذي فتحته بنفسها. جاء إشعار عن التحديث المتوقع وآخر يطلب منها اعتماد تسجيل دخول من جهاز لم تستخدمه.',
        answers: ['وجود إجراء ثانٍ لم تبدأه ليلى', 'وصول الإشعارين في الدقيقة نفسها', 'التحديث الذي طلبته ليلى'],
        correct: 0,
        hint: 'طابقي كل إشعار مع إجراء بدأته ليلى بنفسها.',
        explanation: 'الإشعار المتوقع يتعلق بالتحديث الذي بدأته ليلى. ترفض اعتماد الجهاز الآخر وتراجع الأجهزة من واجهة الحساب المعتادة.'
      }
    ],
    passport: [
      {
        title: 'المحطة الأولى · فاتورة من سجل الطلب',
        body: 'وجدت منيرة في حسابها طلباً هي التي بدأته قبل أسبوع. رقم الفاتورة والمستفيد يطابقان عقدها، والاستحقاق اليوم. ثم وصلتها رسالة تقترح الدفع في محادثة منفصلة لتوفير الوقت.',
        answers: ['تؤجل كل سداد لأن الموعد قريب', 'تسدّد الفاتورة المطابقة من صفحة الطلب داخل حسابها', 'تختار الدفع من المحادثة الجديدة'],
        correct: 1,
        hint: 'يمكن أن تستحق الفاتورة اليوم. الأهم مطابقة الجهة والقناة.',
        explanation: 'مسار السداد داخل الحساب الذي فتحته منيرة يطابق عقدها. تستطيع إكمال الإجراء هناك دون استخدام مسار الدفع الذي ورد في المحادثة.'
      },
      {
        title: 'المحطة الثانية · تواصل مع الدعم الفني',
        body: 'فتح ناصر تذكرة تشرح عطل الطباعة في منصة عمل خيالية. تلقى من الدعم المعتاد طلباً لإرسال وصف الخطأ. وفي محادثة منفصلة طُلِب منه تسجيل شاشة كاملة تظهر فيها معلومات زملائه.',
        answers: ['يرفع التسجيل الكامل لأن هناك تذكرة', 'يغلق منصة العمل ويفقد سجل المشكلة', 'يكتب وصف الخطأ في التذكرة الأصلية ويحذف التفاصيل الشخصية من المرفق'],
        correct: 2,
        hint: 'المعلومة اللازمة هي ما يساعد على تشخيص الطباعة.',
        explanation: 'وصف الخطأ يكفي لتقديم طلب آمن. استخدام التذكرة الأصلية وتقليل البيانات يحمي ناصر وزملاءه حتى عند وجود تواصل مشروع.'
      },
      {
        title: 'المحطة الثالثة · طلب فريق في العمل',
        body: 'تعرّفت هيا على اسم زميل في طلب لتوثيق دفعة لفعالية الفريق. الفعالية حقيقية، لكن المبلغ غير موجود في سجل الموافقات، ويطلب المرسل حسمه بعيداً عن المحاسبة.',
        answers: ['تراجع الطلب في سجل الموافقات وتتصل بالزميل على الرقم المحفوظ', 'توافق لأن الفعالية معروفة', 'تكتفي بصورة إيصال يرسلها صاحب الطلب'],
        correct: 0,
        hint: 'صحة جزء من السياق لا تثبت أن طلب الدفع معتمد.',
        explanation: 'تتأكد هيا من قرار الدفع عبر السجل والاتصال المستقل. هاتان الخطوتان تعالجان اختلاف القناة وغياب الموافقة.'
      }
    ],
    call: [
      {
        audio: 'assets/training/call-applied.mp3',
        title: 'اتصال متوقّع وطلب غير مألوف',
        body: 'موقف صوتي تخيلي. طلب فهد من ورشة خيالية الاتصال به بشأن موعده. عرف المتصل رقم الطلب، لكنّه طلب من فهد قراءة رمز ظهر في تطبيق الدفع. ما الخطوة المناسبة؟',
        answers: ['يقرأ الرمز لأن المتصل يعرف رقم الطلب', 'ينهي المكالمة ويتصل بالورشة من رقم الحجز المحفوظ', 'يقرأ جزءاً من الرمز للمطابقة'],
        correct: 1,
        hint: 'توقّعَ فهد اتصالًا عن موعده فقط. هل طلب من الورشة إجراء دفعة؟',
        explanation: 'رقم الطلب وحده لا يثبت التفويض. يستأنف فهد التواصل من رقم الحجز ويحتفظ برمز تطبيق الدفع لنفسه.'
      },
      {
        audio: 'assets/training/call-expert-followup.mp3',
        title: 'انقطاع ثم اتصال مستقل',
        body: 'موقف صوتي تخيلي. انقطعت المكالمة مع قريبة لمها بعدما سمعت صوتاً مضطرباً. اتصلت مها بالرقم المحفوظ عندها، وأكّدت القريبة موعد اللقاء ومكانه ولم تطلب مالاً أو معلومات.',
        answers: ['تتابع ترتيبات اللقاء عبر المكالمة التي بدأت بها', 'ترسل بيانات حسابها تحسباً لطلب لاحق', 'تتصل بالرقم الذي ظهر أولاً مهما كانت نتيجة التحقق'],
        correct: 0,
        hint: 'حدّدي المكالمة التي اختارت مها وجهتها بنفسها.',
        explanation: 'تحقّقت مها من هوية قريبتها بالاتصال بالرقم المحفوظ. يمكنها متابعة تنسيق اللقاء العادي مع إعادة التحقق إذا ظهر طلب جديد يتعلق بالمال أو المعلومات.'
      },
      {
        audio: 'assets/training/call-expert.mp3',
        title: 'اسم صحيح وطلب خارج المسار',
        body: 'موقف صوتي تخيلي. قال متصل إنه من دعم مكتبة خيالية، وذكر عنوان الكتاب الذي انتظره بدر. طلب اعتماد إشعار يسمح بتغيير بيانات الدخول قبل متابعة الحجز.',
        answers: ['يعتمد الإشعار لأن عنوان الكتاب صحيح', 'يقرأ للمتصل ما يظهر في شاشة الحساب', 'يرفض الاعتماد ويفتح سجل الحجز من حسابه المعتاد'],
        correct: 2,
        hint: 'اسأل ما علاقة تغيير بيانات الدخول باستلام كتاب محجوز.',
        explanation: 'التفصيل الصحيح قد يكون متاحاً للطرف الآخر من قبل. يرفض بدر تغيير البيانات الذي لم يبدأه ويتحقق من الحجز في حسابه.'
      }
    ]
  };

  const decisions = {
    matchedInvoice: {
      title: 'فاتورة متوقعة ورسالة مكررة',
      body: 'أرسلت إدارة ورشة خيالية تنبيهاً قبل استحقاق فاتورة باسم نوف. كان لديها بالفعل عقد، وعند فتح سجلها الخاص وجدت الفاتورة والمستفيد كما في العقد. وصل أيضاً تنبيه ثانٍ من قناة لا تعرفها.',
      answers: ['مراجعة الفاتورة والسداد عبر سجل الطلب الأصلي', 'الدفع من التنبيه الذي وصل أخيراً', 'تجاهل الفاتورة لأن وصول رسالتين يعني أن كلتيهما مزيفة'],
      correct: 0,
      hint: 'هل لدى نوف مسار سداد مستقل يطابق العقد؟',
      explanation: 'تبقى الفاتورة في السجل الذي بدأته نوف قابلة للتحقق. الرسالة الثانية لا تغيّر مسار السداد المعتمد.'
    },
    personalRedirect: {
      title: 'استرداد له شرط جديد',
      body: 'أُغلق طلب معاذ في متجر خيالي وظهر الاسترداد قيد المعالجة. تَعِده رسالة منفصلة باسترداد المبلغ في اليوم نفسه إذا وافق على خصم جديد لم يطلبه.',
      answers: ['الموافقة على الخصم لأن قيمة الاسترداد صحيحة', 'متابعة الاسترداد من صفحة الطلب ورفض الخصم الجديد', 'مناقشة تفاصيل الحساب في التواصل الجديد قبل القرار'],
      correct: 1,
      hint: 'فكّر في الفرق بين استقبال مبلغ وبين الموافقة على عملية خصم.',
      explanation: 'يمكن توثيق الاسترداد من السجل الأصلي. الموافقة على عملية جديدة تمنح إذناً منفصلاً يستلزم تحققاً.'
    },
    safeReservation: {
      title: 'موعد معاينة في حساب معروف',
      body: 'طلبت سارة معاينة سكن من تطبيق حجوزات خيالي تستعمله. فتحته من أيقونته فظهر موعدها والعقد المبدئي في سجلها. يمكن لسارة حجز الموعد دون إرسال مستندات عبر المحادثة.',
      answers: ['حجز المعاينة عبر صفحة السجل والتحقق من العقد قبل أي التزام', 'نقل الطلب إلى محادثة خارج التطبيق طلباً للسرعة', 'إلغاء موعد لا يحتاج إلى سداد لأنه ظهر اليوم'],
      correct: 0,
      hint: 'حدّدي من بدأ الحجز وكيف وصلت سارة إلى بيانات الموعد.',
      explanation: 'مسار الحجز بدأ من حساب معروف ومقصوده المعاينة فقط. عند ظهور التزام مالي، تراجع سارة تفاصيله بشكل مستقل.'
    },
    handover: {
      title: 'تعديل في عملية بدأتها رنا',
      body: 'بدأت رنا دفع رسوم خدمة من حسابها المعروف. في شاشة التأكيد ظهر مبلغ مختلف قليلاً، مع اسم مستفيد جديد. كانت تتوقع رسوم توصيل إضافية، لكنها لا تجد تفسيراً للتغيير في الفاتورة.',
      answers: ['تأكيد العملية ثم طلب تصحيح المبلغ إن تبيّن أنه مختلف', 'مقارنة المبلغ وحده والاستمرار إذا كانت الزيادة متوقعة', 'إيقاف العملية ومطابقة المستفيد والمبلغ مع فاتورة رسمية قبل إعادتها'],
      correct: 2,
      hint: 'توقّع رسم إضافي لا يفسر تغيير المستفيد.',
      explanation: 'بدء العملية من قناة معتادة خطوة جيدة. المستفيد والمبلغ عنصران مستقلان، ويجب مطابقة كليهما مع الفاتورة قبل التأكيد.'
    },
    delayedApproval: {
      title: 'نافذة اعتماد بعد الإلغاء',
      body: 'طلب يوسف تغيير وسيلة استرداد ثم ألغى الطلب من التطبيق. بعد الإلغاء بدقائق ظهرت نافذة تقول إن الاعتماد مطلوب لإكمال التغيير. صفحة الطلب تبيّن أنه ملغى.',
      answers: ['الموافقة لمجرد أنه سبق بدء الطلب', 'رفض الاعتماد ومراجعة آخر حالة من إعدادات الحساب', 'ترك النافذة مفتوحة والاعتماد إذا ظهر اسم التطبيق نفسه'],
      correct: 1,
      hint: 'راجع آخر حالة لطلب يوسف، وفكّر في أثر الموافقة عليه.',
      explanation: 'أُلغي الطلب، فأصبحت الموافقة اللاحقة غير متوقعة. يتحقق يوسف من الإعدادات قبل بدء طلب جديد.'
    },
    safeSupport: {
      title: 'مرفق يخفي البيانات الشخصية',
      body: 'فتح عادل تذكرة لتصحيح نص في تطبيق خيالي. طلب فريق الدعم في التذكرة نفسها صورة رسالة الخطأ. تعرِض الصورة أيضاً رقماً يخص زميلاً له.',
      answers: ['إخفاء الرقم وإرفاق جزء الخطأ من داخل التذكرة نفسها', 'رفع لقطة كاملة لأن قناة التذكرة معروفة', 'إرسال الرقم منفصلاً ليتمكن الدعم من مطابقة الصورة'],
      correct: 0,
      hint: 'فكّر في المعلومات التي يحتاجها فريق الدعم لفهم الخطأ.',
      explanation: 'قد يكون الطلب مشروعاً. تقليل البيانات المرفقة يحل مشكلة الدعم ويحمي خصوصية الزميل.'
    },
    afterIncident: {
      title: 'قرار بعد ملاحظة حركة غير معتادة',
      body: 'لاحظ سلمان جلسة غير مألوفة في سجل دخوله ودفعة صغيرة غير معروفة. لديه هاتف آخر موثوق ورقم قُدّم له في محادثة على أنه للدعم. يريد الاحتفاظ برقم مرجعي للواقعة.',
      answers: ['الاتصال بالرقم في المحادثة وإرسال صور الحساب إليه', 'حذف السجل أولاً حتى لا يرى أحد تفاصيله', 'إيقاف البطاقة عند الحاجة، ومراجعة الجلسة من جهازه الموثوق، وحفظ المرجع والتواصل من قناة البنك المعروفة'],
      correct: 2,
      hint: 'فكّر في إجراءات تحد الضرر وتبقي مرجعاً محفوظاً في الوقت نفسه.',
      explanation: 'أولوية سلمان تأمين الحساب ووسيلة الدفع من القنوات الموثوقة. يحتفظ بمرجع الحركة أو البلاغ دون نشر كشف الحساب.'
    },
    recoveredAccount: {
      title: 'تحقّق من وسائل الاسترداد قبل إغلاق البلاغ',
      body: 'استعادت نهى حسابها عبر التطبيق المعتاد. لم تعد ترى الجهاز الغريب في قائمة الجلسات، ولاحظت أن وسيلة استرداد غير معروفة ما زالت مضافة. نتيجتها في الشاشة تقول إن تغيير كلمة المرور نجح.',
      answers: ['مراجعة وسائل الاسترداد وإزالة الوسيلة غير المعروفة ثم تأكيد إعدادات الحماية من القناة الرسمية', 'إغلاق البلاغ بعد نجاح تغيير كلمة المرور وحده', 'سؤال الشخص الذي أرسل التنبيه أول مرة عن سبب بقاء الوسيلة'],
      correct: 0,
      hint: 'راجع كيف يستطيع شخص العودة إلى الحساب إذا نُسيت كلمة المرور.',
      explanation: 'تتيح وسائل الاسترداد الدخول إلى الحساب عند نسيان كلمة المرور. تتأكد نهى من أن كل قناة استرداد تخصها قبل إغلاق البلاغ.'
    },
    verifiedUpdate: {
      title: 'تنبيه رسمي ضمن خطوة متوقعة',
      body: 'بدأت لمى نقل موعدها بنفسها من حساب خدمة خيالية. ظهر إشعار جديد في الحساب ذاته يذكر الموعد الذي اختارته ويطلب منها مراجعة التاريخ فقط. بقيت القناة والبيانات المطلوبة كما توقعت.',
      answers: ['رفض التغيير لأن الإشعار صدر فوراً', 'مراجعة التاريخ وإكمال الطلب داخل الحساب المعتاد', 'إرسال تفاصيل حسابها في رسالة لاحقة لتأكيد الموعد'],
      correct: 1,
      hint: 'قارن ما في الإشعار بما بدأته لمى قبل استلامه مباشرة.',
      explanation: 'تتوافق القناة والطلب مع الإجراء الذي بدأته لمى. تستطيع لمى متابعة الطلب المتوقع وتعيد التحقق إذا ظهر إجراء آخر.'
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
  const [changedPayee, knownDeadline, twoNotifications] = contextualCases.signs;
  const [knownInvoice, minimizedSupport, teamApproval] = contextualCases.passport;
  const [expectedCall, independentCallback, unrelatedAccess] = contextualCases.call;
  const contextualDecks = {
    applied: {
      signs: [changedPayee, knownDeadline, decisions.delayedApproval],
      passport: [knownInvoice, minimizedSupport, decisions.safeReservation],
      call: [expectedCall],
      cards: [decisions.matchedInvoice, decisions.personalRedirect, knownDeadline, decisions.safeReservation],
      escape: [decisions.delayedApproval, decisions.safeSupport, decisions.personalRedirect],
      weekly: [
        [changedPayee, knownInvoice, decisions.safeSupport],
        [knownDeadline, decisions.personalRedirect, expectedCall],
        [decisions.safeReservation, decisions.delayedApproval, minimizedSupport],
        [decisions.matchedInvoice, changedPayee, expectedCall]
      ]
    },
    expert: {
      signs: [twoNotifications, decisions.handover, decisions.verifiedUpdate],
      passport: [teamApproval, decisions.handover, decisions.afterIncident, decisions.verifiedUpdate],
      call: [unrelatedAccess, independentCallback],
      cards: [teamApproval, decisions.recoveredAccount, independentCallback, decisions.handover],
      escape: [decisions.handover, decisions.recoveredAccount, decisions.afterIncident],
      weekly: [
        [twoNotifications, decisions.recoveredAccount, independentCallback],
        [decisions.handover, teamApproval, decisions.verifiedUpdate],
        [unrelatedAccess, decisions.afterIncident, decisions.recoveredAccount],
        [teamApproval, independentCallback, decisions.afterIncident]
      ]
    }
  };
  const levels = ['basic', 'applied', 'expert'];
  const progressKey = 'la-tankhade-training-progress';
  const escapeSeconds = 600;
  const weekMs = 7 * 24 * 60 * 60 * 1000;

  function weekNumber(date) {
    // Monday, 5 January 1970 in Riyadh.
    return Math.floor((date.getTime() - Date.UTC(1970, 0, 4, 21)) / weekMs);
  }

  function deckFor(game, date = new Date(), level = 'basic') {
    const week = weekNumber(date);
    const index = ((week % weeklyDecks.length) + weeklyDecks.length) % weeklyDecks.length;
    if (level !== 'basic') {
      const gameDeck = contextualDecks[level]?.[game];
      return game === 'weekly' ? gameDeck[index] : gameDeck;
    }
    const keys = game === 'weekly' ? weeklyDecks[index] : decks[game];
    return keys.map((key) => cases[key]);
  }

  function completionMarker(game, level, date) {
    return game === 'weekly' ? `${game}:${level}:${weekNumber(date)}` : `${game}:${level}`;
  }

  function restoredCompletions(raw, date) {
    if (typeof raw !== 'string' || raw.length > 1024) return new Set();
    try {
      const saved = JSON.parse(raw);
      if (!Array.isArray(saved)) return new Set();
      const known = trainingGames.flatMap(({ id }) => levels.map((level) => completionMarker(id, level, date)));
      return new Set(known.filter((marker) => saved.includes(marker)));
    } catch {
      return new Set();
    }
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
    const levelButtons = document.querySelectorAll('[data-training-level]');
    const progress = document.getElementById('training-progress');
    const completions = document.getElementById('training-completions');
    const clearProgress = document.getElementById('training-clear-progress');
    const hint = document.getElementById('training-hint');
    const hintContent = document.getElementById('training-hint-content');
    const review = document.getElementById('training-review');
    const reviewContent = document.getElementById('training-review-content');
    const retryMissed = document.getElementById('training-retry-missed');
    const defaultAudio = audio.getAttribute('src');
    let deadline;
    let tick;
    let deck;
    let game = 'signs';
    let level = 'basic';
    let round;
    let correct;
    let attempts;
    let solved;
    let expired;
    let complete;
    let roundDate;
    let results;
    let wrongChoices;
    let retryDeck;
    let saved = new Set();

    try {
      saved = restoredCompletions(localStorage.getItem(progressKey), new Date());
    } catch {
      // The current round still works without browser storage.
    }

    function displayProgress() {
      const completedCards = complete ? deck.length : round + Number(solved);
      if (progress) {
        progress.max = deck.length;
        progress.value = completedCards;
        progress.setAttribute('aria-valuetext', `${completedCards} من ${deck.length}`);
      }
      const completedLevels = levels.filter((id) => saved.has(completionMarker(game, id, roundDate))).length;
      if (completions) completions.textContent = `المستويات التي أتممتها: ${completedLevels} من ${levels.length}`;
      if (clearProgress) clearProgress.hidden = saved.size === 0;
    }

    function rememberCompletion() {
      saved.add(completionMarker(game, level, roundDate));
      try {
        localStorage.setItem(progressKey, JSON.stringify([...saved]));
      } catch {
        // Progress remains available for the current page.
      }
    }

    function closeStudyNotes() {
      if (hint) hint.setAttribute('aria-expanded', 'false');
      if (hintContent) hintContent.hidden = true;
      if (review) review.setAttribute('aria-expanded', 'false');
      if (reviewContent) {
        reviewContent.hidden = true;
        reviewContent.replaceChildren();
      }
    }

    function updateTimer() {
      const remaining = remainingSeconds(deadline, Date.now());
      timerOutput.textContent = `${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, '0')}`;
      if (remaining !== 0 || expired) return;

      expired = true;
      clearInterval(tick);
      feedback.textContent = 'انتهى الوقت. أضف عشر دقائق أو اختر «المتابعة دون مؤقت».';
      for (const button of choices.querySelectorAll('button')) button.disabled = true;
      next.disabled = true;
    }

    function render() {
      const card = deck[round];
      heading.textContent = complete ? 'أتممت الجولة' : `${round + 1} من ${deck.length} · ${card.title}`;
      stage.textContent = complete
        ? `${game === 'passport' ? 'أختام المحطات' : game === 'cards' ? 'بطاقات راجعتها' : 'إجابات صحيحة من المحاولة الأولى'}: ${game === 'passport' || game === 'cards' ? deck.length : correct} من ${deck.length}.`
        : card.body;
      choices.replaceChildren();
      next.hidden = complete;
      audio.hidden = game !== 'call' || complete;
      timerControls.hidden = game !== 'escape' || complete;
      if (hint) hint.hidden = complete || solved;
      if (review) review.hidden = !complete;
      if (retryMissed) retryMissed.hidden = !complete || results.every((entry) => entry.firstTry);
      displayProgress();
      if (complete) {
        clearInterval(tick);
        return;
      }

      if (game === 'call' && audio.getAttribute('src') !== (card.audio || defaultAudio)) {
        audio.setAttribute('src', card.audio || defaultAudio);
        audio.load();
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
        if (wrongChoices.has(choice)) button.setAttribute('aria-disabled', 'true');
        button.addEventListener('click', () => answerQuestion(choice, card, button));
        choices.append(button);
      });
    }

    function answerQuestion(index, card, button) {
      if (expired || solved || wrongChoices.has(index)) return;
      attempts += 1;
      if (index === card.correct) {
        if (attempts === 1) correct += 1;
        solved = true;
        feedback.textContent = `اختيار مناسب. ${card.explanation}`;
        for (const button of choices.querySelectorAll('button')) button.disabled = true;
        if (hint) hint.hidden = true;
        closeStudyNotes();
        displayProgress();
        next.disabled = false;
        next.focus();
      } else {
        wrongChoices.add(index);
        button.setAttribute('aria-disabled', 'true');
        const clue = card.hint || card.explanation;
        feedback.textContent = `جرّب تصرفاً آخر. ${clue}`;
      }
    }

    function begin(id, moveFocus, missed = null) {
      clearInterval(tick);
      audio.pause();
      game = id;
      roundDate = new Date();
      retryDeck = missed;
      deck = retryDeck || deckFor(game, roundDate, level);
      round = 0;
      correct = 0;
      attempts = 0;
      solved = false;
      expired = false;
      complete = false;
      results = [];
      wrongChoices = new Set();
      closeStudyNotes();
      deadline = Date.now() + escapeSeconds * 1000;
      feedback.textContent = '';
      extend.disabled = false;
      untimed.disabled = false;
      const instruction = trainingGames.find((entry) => entry.id === game).instruction;
      description.textContent = retryDeck ? `مراجعة المواقف التي احتجت فيها إلى محاولة أخرى. ${instruction}` : instruction;
      for (const button of navigation.querySelectorAll('button')) {
        button.setAttribute('aria-pressed', String(button.dataset.game === game));
      }
      for (const button of levelButtons) {
        button.setAttribute('aria-pressed', String(button.dataset.trainingLevel === level));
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

    for (const button of levelButtons) {
      button.addEventListener('click', () => {
        if (button.dataset.trainingLevel === level) return;
        level = button.dataset.trainingLevel;
        begin(game, true);
      });
    }

    hint?.addEventListener('click', () => {
      const notesOpen = hint.getAttribute('aria-expanded') === 'true';
      hintContent.textContent = deck[round].hint || 'حدّد ما الذي بدأه صاحب الموقف بنفسه، ثم ابحث عن قناة مستقلة للتحقق.';
      hint.setAttribute('aria-expanded', String(!notesOpen));
      hintContent.hidden = notesOpen;
    });

    review?.addEventListener('click', () => {
      const notesOpen = review.getAttribute('aria-expanded') === 'true';
      if (!notesOpen) {
        const lines = results.map(({ card, firstTry }) => {
          const row = document.createElement('li');
          const title = document.createElement('strong');
          title.textContent = card.title;
          const detail = document.createElement('p');
          const lead = firstTry || game === 'cards' ? '' : 'عدت إلى هذا الموقف بعد محاولة أولى. ';
          detail.textContent = `${lead}${card.explanation}`;
          row.append(title, detail);
          return row;
        });
        reviewContent.replaceChildren(...lines);
      }
      review.setAttribute('aria-expanded', String(!notesOpen));
      reviewContent.hidden = notesOpen;
    });

    retryMissed?.addEventListener('click', () => {
      const missed = results.filter(({ firstTry }) => !firstTry).map(({ card }) => card);
      if (missed.length) begin(game, true, missed);
    });

    clearProgress?.addEventListener('click', () => {
      saved.clear();
      try {
        localStorage.removeItem(progressKey);
      } catch {
        // The in-page record has been cleared.
      }
      displayProgress();
      feedback.textContent = 'مُسح سجل المستويات المكتملة من هذا المتصفح.';
      heading.focus();
    });

    reset.addEventListener('click', () => begin(game, true));
    next.addEventListener('click', () => {
      if (expired || complete) return;
      if (game === 'cards' && !solved) {
        solved = true;
        const card = deck[round];
        feedback.textContent = `${card.answers[card.correct]}. ${card.explanation}`;
        next.textContent = 'البطاقة التالية';
        if (hint) hint.hidden = true;
        closeStudyNotes();
        displayProgress();
        return;
      }
      if (!solved) return;
      audio.pause();
      closeStudyNotes();
      results.push({ card: deck[round], firstTry: attempts <= 1 });
      const isLast = round === deck.length - 1;
      if (!isLast) round += 1;
      complete = isLast;
      solved = false;
      attempts = 0;
      wrongChoices = new Set();
      if (isLast && !retryDeck) rememberCompletion();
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
      timerOutput.textContent = 'دون مؤقت';
      feedback.textContent = 'يمكنك إكمال الجولة بالوقت الذي يناسبك.';
      extend.disabled = true;
      untimed.disabled = true;
      render();
    });
    begin('signs', false);
  }

  if (typeof document !== 'undefined') document.addEventListener('DOMContentLoaded', boot);
  return Object.freeze({ deckFor, remainingSeconds, restoredCompletions });
})();

if (typeof module === 'object' && module.exports) module.exports = DigitalTraining;
