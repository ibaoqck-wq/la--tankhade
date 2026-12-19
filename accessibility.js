(() => {
  const get = (id) => document.getElementById(id);
  const simpleInput = get('simpleScanInput');
  const simpleResult = get('simpleScanResult');
  const mainInput = get('urlInput');
  const mainResult = get('linkResult');
  const scanButton = get('checkLinkBtn');
  if (!simpleInput || !simpleResult || !mainInput || !mainResult || !scanButton) return;

  const resultPlaceholder = simpleResult.textContent;
  const pasteButton = get('accessiblePasteBtn');
  const pasteStatus = get('accessiblePasteStatus');
  const contrastButton = get('highContrastBtn');
  const voiceButton = get('voiceCommandBtn');
  const voiceStatus = get('voiceCommandStatus');
  const heardText = get('voiceHeardText');
  const voiceDiagnostics = get('voiceDiagnostics');
  const voiceTrace = get('voiceTrace');
  const micPermission = get('voiceMicPermission');
  const copyDiagnostic = get('copyVoiceDiagnosticBtn');
  const backupButton = get('voiceBackupBtn');
  const backupConsent = get('voiceBackupConsent');
  const backupStart = get('voiceBackupStart');
  const backupClose = get('voiceBackupClose');
  const dictatedCommand = get('voiceCommandText');
  const runDictatedCommand = get('voiceCommandRunBtn');
  const readButton = get('readResultVoiceBtn');
  const repeatButton = get('repeatResultVoiceBtn');
  const stopButton = get('stopResultVoiceBtn');
  const speed = get('resultVoiceSpeed');
  const readTarget = get('readResultTarget');
  const seniorTools = get('accessibility-tools');
  let seniorTitle = get('accessibilityTitle');
  const textSize = get('seniorTextSize');
  const help = get('seniorHelp');
  const contrastKey = 'la_tankhade_high_contrast_v1';
  const resultVoiceStatus = get('resultVoiceStatus');
  const speech = window.speechSynthesis;
  const capacitor = window.Capacitor;
  const isNative = capacitor?.isNativePlatform?.() === true;
  const nativeVoice = isNative && capacitor.Plugins?.LatenkhadeVoice;
  const Recognition = !isNative && (window.SpeechRecognition || window.webkitSpeechRecognition);
  const primaryEngine = nativeVoice ? 'native' : Recognition ? 'browser' : '';
  const backup = !isNative && window.LatenkhadeVoiceBackup;
  let backupAvailable = false;
  let backupProbe = 0;
  if (isNative) get('voiceCommandPrivacy').textContent = 'يُستخدم التعرّف المحلي إن توفرت العربية على جهازك؛ يبدأ المايك عند الضغط فقط.';
  const browserNotice = get('voiceBrowserNotice');
  const copySafariLink = get('copyVoiceSafariLink');
  const copySafariStatus = get('copyVoiceSafariStatus');
  const browserUA = navigator.userAgent || '';
  const isIOS = /iPhone|iPad|iPod/i.test(browserUA);
  const standalone = navigator.standalone === true || window.matchMedia?.('(display-mode: standalone)').matches;
  const inAppIOS = isIOS && !standalone && (
    /ChatGPT|FBAN|FBAV|Instagram|MicroMessenger|GSA\//i.test(browserUA)
    || !/Safari\/|CriOS\/|FxiOS\/|EdgiOS\//i.test(browserUA)
  );
  if (inAppIOS && browserNotice) browserNotice.hidden = false;
  copySafariLink?.addEventListener('click', async () => {
    const site = new URL('./', window.location.href).href;
    try {
      await navigator.clipboard.writeText(site);
      copySafariStatus.textContent = 'نُسخ الرابط. افتح Safari والصقه في شريط العنوان.';
    } catch (_) {
      copySafariStatus.textContent = 'افتح Safari واكتب عنوان الموقع: ' + site;
    }
  });
  const listenLabel = [...voiceButton.childNodes].map((node) => node.cloneNode(true));
  let listening;
  let voiceSerial = 0;
  let currentUtterance;
  let speechStartTimer;
  let simpleNeedsScan = false;
  let pasteGeneration = 0;

  function showSeniorExperience(focusHeading) {
    const active = window.location.hash === '#accessibility-tools';
    const wasActive = document.documentElement.classList.contains('senior-experience');
    document.documentElement.classList.toggle('senior-experience', active);
    const headingTag = active ? 'h1' : 'h2';
    if (seniorTitle.localName !== headingTag) {
      const heading = document.createElement(headingTag);
      heading.id = seniorTitle.id;
      heading.className = seniorTitle.className;
      heading.tabIndex = -1;
      heading.textContent = seniorTitle.textContent;
      seniorTitle.replaceWith(heading);
      seniorTitle = heading;
    }
    if (active && focusHeading) seniorTitle.focus();
    if (wasActive && !active) {
      if (currentUtterance) stopSpeaking();
      const destination = get(window.location.hash.slice(1));
      if (destination) {
        if (!destination.hasAttribute('tabindex')) destination.tabIndex = -1;
        destination.focus({ preventScroll: true });
        destination.scrollIntoView({ block: 'start' });
      }
    }
  }

  showSeniorExperience(Boolean(window.location.hash));
  window.addEventListener('hashchange', () => {
    cancelListening('توقف الاستماع عند الانتقال إلى قسم آخر.');
    clearHeard();
    backupConsent.hidden = true;
    showSeniorExperience(true);
  });

  textSize?.addEventListener('change', () => {
    seniorTools.querySelector('.accessibility-tools').dataset.seniorTextSize = textSize.value;
  });

  function resultText(includeDetails = false) {
    const result = includeDetails && readTarget.value === 'message' ? get('msgResult') : mainResult;
    const inSeniorView = document.documentElement.classList.contains('senior-experience');
    if (!result.hasAttribute('data-checked') || (includeDetails && result === mainResult && inSeniorView && simpleNeedsScan)) return '';
    const text = [];
    for (const selector of ['.badge-risk', '.risk-summary', '.risk-advice']) {
      const item = result.querySelector(selector);
      const spoken = item?.dataset.spokenLabel || item?.textContent.trim();
      if (spoken) text.push(spoken);
    }
    if (!text.length) {
      const details = [...result.querySelectorAll('.reasons-list li')];
      return details.length ? details.map((item) => item.textContent.trim()).join('. ').slice(0, 2000)
        : result.textContent.trim().slice(0, 2000);
    }
    if (includeDetails) {
      for (const item of result.querySelectorAll('.reasons-list li')) {
        if (item.textContent.trim()) text.push(item.textContent.trim());
      }
    }
    return text.join('. ').slice(0, 2000);
  }

  function scan(text) {
    if (text.length > simpleInput.maxLength) {
      simpleResult.textContent = 'الرابط يتجاوز الحد المسموح للفحص.';
      return false;
    }
    if (!text.trim()) {
      simpleResult.textContent = 'أدخل رابطاً أو الصقه أولاً.';
      return false;
    }
    mainInput.value = text;
    mainInput.dispatchEvent(new Event('input', {bubbles: true}));
    scanButton.click();
    simpleNeedsScan = false;
    simpleResult.textContent = resultText() || resultPlaceholder;
    return mainResult.hasAttribute('data-checked');
  }

  function pasteManually() {
    pasteStatus.textContent = 'استخدم خيار اللصق في الحقل أو اختصار اللصق، ثم اختر «افحص الرابط».';
    simpleInput.focus();
  }

  pasteButton.addEventListener('click', async () => {
    if (!navigator.clipboard?.readText) {
      pasteManually();
      return;
    }
    const generation = ++pasteGeneration;
    pasteButton.disabled = true;
    try {
      const text = await navigator.clipboard.readText();
      if (generation !== pasteGeneration) return;
      if (!text.trim()) {
        pasteStatus.textContent = 'الحافظة فارغة. انسخ رابطاً ثم أعد المحاولة.';
        return;
      }
      if (text.length > simpleInput.maxLength) {
        pasteStatus.textContent = 'النص في الحافظة أطول من الحد المسموح لفحص الرابط.';
        return;
      }
      simpleInput.value = text;
      pasteStatus.textContent = '';
      scan(text);
    } catch (_) {
      if (generation === pasteGeneration) pasteManually();
    } finally {
      if (generation === pasteGeneration) pasteButton.disabled = false;
    }
  });

  get('simpleScanBtn').addEventListener('click', () => scan(simpleInput.value));
  simpleInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.isComposing) scan(simpleInput.value);
  });
  simpleInput.addEventListener('input', () => {
    simpleNeedsScan = true;
    simpleResult.textContent = resultPlaceholder;
    pasteStatus.textContent = '';
  });

  function setContrast(enabled) {
    document.documentElement.classList.toggle('high-contrast', enabled);
    contrastButton.setAttribute('aria-pressed', String(enabled));
  }

  try {
    setContrast(localStorage.getItem(contrastKey) === '1');
  } catch (_) {
    // The switch is usable without persistent preference storage.
  }

  contrastButton.addEventListener('click', () => {
    const enabled = contrastButton.getAttribute('aria-pressed') !== 'true';
    setContrast(enabled);
    try {
      localStorage.setItem(contrastKey, enabled ? '1' : '0');
    } catch (_) {
      // Retain the current page preference.
    }
  });

  function speakResult() {
    const text = resultText(true);
    if (!text) {
      resultVoiceStatus.textContent = 'افحص الرابط أو حلّل الرسالة أولاً.';
      return resultVoiceStatus.textContent;
    }
    const voice = speech?.getVoices().find((item) => item.localService && /^ar(?:-|_|$)/i.test(item.lang));
    if (!voice || typeof window.SpeechSynthesisUtterance !== 'function') {
      resultVoiceStatus.textContent = 'يتطلب نطق النتيجة صوتاً عربياً محلياً في جهازك.';
      return resultVoiceStatus.textContent;
    }
    cancelListening('توقف الاستماع لبدء قراءة النتيجة.');
    if (currentUtterance) stopSpeaking();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.voice = voice;
    utterance.lang = voice.lang;
    utterance.rate = Number(speed.value);
    let started = false;
    const finish = (message) => {
      if (currentUtterance !== utterance) return;
      clearTimeout(speechStartTimer);
      currentUtterance = undefined;
      resultVoiceStatus.textContent = message;
    };
    utterance.onstart = () => {
      if (currentUtterance !== utterance) return;
      started = true;
      clearTimeout(speechStartTimer);
      resultVoiceStatus.textContent = 'بدأت قراءة ملخّص النتيجة بصوت من جهازك.';
    };
    utterance.onend = () => finish(started ? 'انتهت القراءة.' : 'لم تبدأ القراءة. يمكنك قراءة النتيجة على الشاشة.');
    utterance.onerror = ({error}) => {
      if (error === 'not-allowed') finish('اضغط «اسمع النتيجة» مباشرة لتشغيل القراءة.');
      else if (error === 'canceled' || error === 'interrupted') finish('توقفت القراءة.');
      else finish('تعذّرت القراءة. يمكنك قراءة النتيجة على الشاشة.');
    };
    currentUtterance = utterance;
    resultVoiceStatus.textContent = 'بانتظار بدء القراءة…';
    speechStartTimer = setTimeout(() => {
      if (currentUtterance !== utterance) return;
      finish('لم تبدأ القراءة. يمكنك قراءة النتيجة على الشاشة.');
      speech.cancel();
    }, 6000);
    try {
      speech.speak(utterance);
    } catch (error) {
      utterance.onerror({error: error?.name === 'NotAllowedError' ? 'not-allowed' : ''});
    }
    return resultVoiceStatus.textContent;
  }

  function stopSpeaking() {
    clearTimeout(speechStartTimer);
    currentUtterance = undefined;
    speech?.cancel();
    resultVoiceStatus.textContent = 'توقفت القراءة.';
  }

  stopButton.disabled = !speech && !primaryEngine && !backupAvailable;
  stopButton.addEventListener('click', () => {
    cancelListening('توقف الاستماع.');
    stopSpeaking();
  });

  if (speech) {
    speech.getVoices();
    readButton.addEventListener('click', speakResult);
    repeatButton.addEventListener('click', speakResult);
  } else {
    [readButton, repeatButton, speed].forEach((control) => { control.disabled = true; });
    resultVoiceStatus.textContent = 'قراءة النتيجة غير متاحة في هذا المتصفح.';
  }

  function clearHeard() {
    heardText.hidden = true;
    heardText.textContent = '';
  }

  function logEvent(session, code) {
    const elapsed = Math.round(performance.now() - session.startedAt);
    session.trace.push(`${elapsed}ms ${code}`);
    if (session.trace.length > 24) session.trace.shift();
    voiceTrace.textContent = `${session.engine}
${session.trace.join('\n')}`;
  }

  function endSession(session, message) {
    if (listening !== session) return false;
    listening = undefined;
    clearTimeout(session.timer);
    clearTimeout(session.graceTimer);
    voiceButton.replaceChildren(...listenLabel.map((node) => node.cloneNode(true)));
    voiceButton.disabled = !primaryEngine;
    voiceButton.setAttribute('aria-pressed', 'false');
    backupButton.disabled = false;
    voiceStatus.textContent = message;
    try { session.controller?.cancel(); } catch (_) { /* Recognition may already be stopped. */ }
    return true;
  }

  function cancelListening(message) {
    if (!listening) return;
    logEvent(listening, 'cancel');
    endSession(listening, message);
  }

  function runVoiceCommand(intent) {
    switch (intent) {
      case 'scan': {
        const seniorView = document.documentElement.classList.contains('senior-experience');
        const input = seniorView ? simpleInput : (simpleInput.value.trim() ? simpleInput : mainInput);
        if (!input.value.trim()) {
          simpleResult.textContent = 'ألصق الرابط أولاً، ثم قل «افحص الرابط».';
          input.focus();
          return 'فهمت طلب الفحص. الصق الرابط أولاً.';
        }
        return scan(input.value) ? 'ظهرت نتيجة الفحص.' : 'تعذّر إكمال الفحص. راجع الرابط.';
      }
      case 'read': return speakResult();
      case 'help':
        help.open = true;
        help.querySelector('summary')?.focus();
        return 'ظهرت خطوات المساعدة.';
      case 'stop':
        stopSpeaking();
        return resultVoiceStatus.textContent;
      default: return 'لم يُفهم أمر واضح. جرّب «افحص الرابط» أو استخدم الأزرار.';
    }
  }

  function handleWords(alternatives, showHeard) {
    const { intent, heard } = LatenkhadeVoiceCommands.choose(alternatives);
    // Private diagnostics: never include spoken words, links, or audio.
    voiceTrace.textContent += `\nintent:${intent || 'unknown'} alternatives:${Array.isArray(alternatives) ? alternatives.length : 0}`;
    if (showHeard) {
      const displayed = heard.replace(/[\p{Cc}\p{Cf}]/gu, '');
      heardText.hidden = !displayed;
      heardText.textContent = displayed ? `سمعت «${displayed}»` : '';
    }
    voiceStatus.textContent = runVoiceCommand(intent);
  }

  function useDictatedCommand() {
    const command = dictatedCommand.value.trim();
    if (!command) {
      voiceStatus.textContent = 'اكتب أمراً أو استخدم إملاء لوحة المفاتيح.';
      dictatedCommand.focus();
      return;
    }
    cancelListening('توقف الاستماع.');
    clearHeard();
    handleWords([command], false);
  }

  runDictatedCommand.addEventListener('click', useDictatedCommand);
  dictatedCommand.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.isComposing) useDictatedCommand();
  });

  const errors = new Map([
    ['not-allowed', 'لم يُمنح الإذن. اسمح باستخدام الميكروفون من إعدادات المتصفح أو اكتب الأمر.'],
    ['service-not-allowed', 'خدمة التعرّف غير متاحة الآن. يمكنك كتابة الأمر أو استخدام الأزرار.'],
    ['audio-capture', 'تعذّر تشغيل الميكروفون. تحقّق من الإذن أو استخدم الأزرار.'],
    ['network', 'تعذّر الاتصال بخدمة التعرّف. يمكنك كتابة الأمر أو استخدام الأزرار.'],
    ['language-not-supported', 'التعرّف باللغة العربية غير متاح هنا. استخدم لوحة المفاتيح أو الأزرار.'],
    ['no-speech', 'لم يُلتقط كلام واضح. جرّب مرة أخرى أو استخدم الأزرار.'],
    ['aborted', 'توقفت خدمة التعرّف. جرّب الأزرار أو الأمر المكتوب.']
  ]);

  function silentMessage(session) {
    if (session.hadAudio) return 'عمل الميكروفون ولم ترسل خدمة التعرّف نصّاً. يمكنك كتابة الأمر أو استخدام الأزرار.';
    if (session.serviceStarted) return 'لم يصل صوت من الميكروفون. تحقّق من الإذن أو استخدم الأزرار.';
    return isIOS ? 'لم تبدأ خدمة التعرّف الصوتي. جرّب فتح الموقع في Safari أو استخدم الأزرار.'
      : 'لم تبدأ خدمة التعرّف الصوتي. يمكنك كتابة الأمر أو استخدام الأزرار.';
  }

  function armDeadline(session, ms) {
    clearTimeout(session.timer);
    session.timer = setTimeout(() => {
      if (listening !== session) return;
      logEvent(session, 'timeout');
      endSession(session, silentMessage(session));
    }, ms);
  }

  function receive(session, event) {
    if (listening !== session) return;
    const type = event?.type;
    switch (type) {
      case 'start':
        session.serviceStarted = true;
        logEvent(session, type);
        if (!session.hadAudio) voiceStatus.textContent = 'بدأت خدمة التعرّف. بانتظار الميكروفون.';
        break;
      case 'audiostart':
      case 'soundstart':
      case 'listening':
        logEvent(session, type);
        if (!session.hadAudio) {
          session.hadAudio = true;
          armDeadline(session, 12_000);
          voiceStatus.textContent = 'جارٍ الاستماع. قل «افحص الرابط».';
        }
        break;
      case 'soundend':
      case 'audioend':
      case 'processing':
        logEvent(session, type);
        voiceStatus.textContent = 'جارٍ التعرّف على الكلمات…';
        if (session.engine === 'backup') armDeadline(session, 26_000);
        break;
      case 'interim':
        logEvent(session, 'result-interim');
        break;
      case 'result': {
        const words = event.alternatives || [event.text];
        if (!words.some((word) => typeof word === 'string' && word.trim())) {
          logEvent(session, 'result-empty');
          endSession(session, 'وصل نص فارغ. جرّب مرة أخرى أو استخدم الأمر المكتوب.');
          break;
        }
        logEvent(session, type);
        endSession(session, 'وصل النص.');
        handleWords(words, true);
        break;
      }
      case 'error': {
        const code = errors.has(event.code) ? event.code : 'unavailable';
        logEvent(session, `error:${code}`);
        endSession(session, errors.get(code) || 'تعذّر التعرّف. استخدم الأزرار أو الأمر المكتوب.');
        if (session.engine === 'backup' && ['service-not-allowed', 'network'].includes(code)) {
          updateBackupAvailability(false);
        }
        break;
      }
      case 'end':
        logEvent(session, type);
        if (!session.graceTimer) {
          // WebKit can finish the microphone stream before delivering its final callback.
          clearTimeout(session.timer);
          if (session.hadAudio) voiceStatus.textContent = 'انتهى الاستماع. بانتظار النص النهائي…';
          session.graceTimer = setTimeout(() => endSession(session, silentMessage(session)),
            session.engine === 'browser' ? 1500 : 350);
        }
        break;
    }
  }

  function browserController(emit) {
    const recognizer = new Recognition();
    recognizer.lang = 'ar-SA';
    recognizer.continuous = false;
    recognizer.interimResults = false;
    // Safari can supply low-ranked unsafe or conflicting alternatives even when
    // its best transcription correctly says «افحص الرابط». Prefer the best one.
    recognizer.maxAlternatives = 1;
    for (const type of ['start', 'audiostart', 'soundstart', 'soundend', 'audioend', 'end']) {
      recognizer[`on${type}`] = () => emit({type});
    }
    recognizer.onerror = ({error}) => emit({type: 'error', code: error});
    recognizer.onresult = (event) => {
      const result = event.results?.[event.resultIndex ?? 0];
      if (result?.isFinal !== true) return emit({type: 'interim'});
      emit({type: 'result', alternatives: Array.from(result, (item) => item?.transcript).slice(0, 1)});
    };
    return {start: () => recognizer.start(), cancel: () => recognizer.abort()};
  }

  function nativeController(session, emit) {
    const sessionId = String(++voiceSerial);
    let listener;
    let requested = false;
    return {
      async start() {
        const handle = await nativeVoice.addListener('voiceRecognition', (event) => {
          if (event.sessionId === sessionId) emit(event);
        });
        if (listening !== session) return handle.remove();
        listener = handle;
        requested = true;
        await nativeVoice.start({sessionId, language: 'ar-SA'});
      },
      cancel() {
        if (requested) Promise.resolve(nativeVoice.cancel({sessionId})).catch(() => {});
        if (listener) Promise.resolve(listener.remove()).catch(() => {});
      }
    };
  }

  function startListening(engine) {
    if (listening) {
      cancelListening('توقف الاستماع.');
      return;
    }
    if (!engine) return;
    clearHeard();
    backupConsent.hidden = true;
    if (currentUtterance) stopSpeaking();
    const session = {engine, startedAt: performance.now(), trace: []};
    listening = session;
    logEvent(session, 'request');
    voiceButton.disabled = false;
    voiceButton.textContent = 'أوقف الاستماع';
    voiceButton.setAttribute('aria-pressed', 'true');
    backupButton.disabled = true;
    voiceStatus.textContent = 'بانتظار الميكروفون. وافق على الإذن إن ظهر.';
    armDeadline(session, engine === 'browser' ? 12_000 : 25_000);
    const onEvent = (event) => receive(session, event);
    try {
      session.controller = engine === 'browser' ? browserController(onEvent)
        : engine === 'native' ? nativeController(session, onEvent) : backup.createSession({onEvent});
      Promise.resolve(session.controller.start()).catch((error) => onEvent({type: 'error', code: error?.code}));
    } catch (error) {
      onEvent({type: 'error', code: ['NotAllowedError', 'SecurityError'].includes(error?.name) ? 'not-allowed' : undefined});
    }
  }

  voiceButton.disabled = !primaryEngine;
  if (!primaryEngine) voiceStatus.textContent = 'التعرّف الصوتي غير متاح هنا. استخدم الإملاء أو الأزرار.';
  voiceButton.addEventListener('click', () => startListening(primaryEngine));

  function updateBackupAvailability(ready) {
    backupAvailable = ready;
    backupButton.hidden = !ready;
    if (!ready) backupConsent.hidden = true;
    stopButton.disabled = !speech && !primaryEngine && !ready;
  }

  async function refreshBackupAvailability() {
    const current = ++backupProbe;
    const ready = await backup?.checkService?.();
    if (current !== backupProbe) return false;
    updateBackupAvailability(ready === true);
    return ready === true;
  }

  if (backup?.isAvailable?.()) {
    void refreshBackupAvailability();
    window.addEventListener('online', () => { void refreshBackupAvailability(); });
    window.addEventListener('offline', () => {
      ++backupProbe;
      updateBackupAvailability(false);
      if (listening?.engine === 'backup') cancelListening('انقطع الاتصال بالخادم. يمكنك كتابة الأمر أو استخدام الأزرار.');
    });
    window.addEventListener('pageshow', (event) => {
      if (event.persisted) void refreshBackupAvailability();
    });
  }
  backupButton.addEventListener('click', async () => {
    if (!backupAvailable || listening) return;
    const section = window.location.hash;
    backupButton.disabled = true;
    const ready = await refreshBackupAvailability();
    backupButton.disabled = Boolean(listening);
    if (ready && !listening && !document.hidden && window.location.hash === section) {
      backupConsent.hidden = false;
      backupStart.focus();
    } else if (!ready && !backupAvailable) {
      voiceStatus.textContent = 'خدمة التسجيل على الخادم غير متاحة الآن. يمكنك كتابة الأمر أو استخدام الأزرار.';
    }
  });
  backupStart.addEventListener('click', () => {
    if (backupAvailable && !backupConsent.hidden && !listening) startListening('backup');
  });
  backupClose.addEventListener('click', () => {
    backupConsent.hidden = true;
    backupButton.focus();
  });

  voiceDiagnostics.addEventListener('toggle', async () => {
    if (!voiceDiagnostics.open || !navigator.permissions?.query || isNative) return;
    try {
      const permission = await navigator.permissions.query({ name: 'microphone' });
      micPermission.textContent = {granted: 'مسموح', denied: 'مرفوض', prompt: 'يُطلب عند التشغيل'}[permission.state] || 'غير معروف';
    } catch (_) { /* Safari may not expose microphone permission queries. */ }
  });
  copyDiagnostic.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(`mic: ${micPermission.textContent}\n${voiceTrace.textContent}`);
      voiceStatus.textContent = 'نُسخ التشخيص دون كلمات الأمر.';
    } catch (_) {
      voiceStatus.textContent = 'يمكنك تحديد نص التشخيص ونسخه يدوياً.';
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) return;
    if (!isNative || listening?.hadAudio) cancelListening('توقف الاستماع عند مغادرة الصفحة.');
    if (currentUtterance) stopSpeaking();
    clearHeard();
    backupConsent.hidden = true;
  });

  window.addEventListener('pagehide', () => {
    cancelListening('توقف الاستماع.');
    ++pasteGeneration;
    pasteButton.disabled = false;
    ++backupProbe;
    updateBackupAvailability(false);
    dictatedCommand.value = '';
    clearHeard();
    backupConsent.hidden = true;
    if (currentUtterance) stopSpeaking();
  });
})();
