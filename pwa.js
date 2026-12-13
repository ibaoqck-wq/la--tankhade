(() => {
  const base = new URL('./', document.currentScript.src);
  const sharePath = new URL('share-target', base).pathname;
  const installButton = document.getElementById('pwaInstallBtn');
  const installNote = document.getElementById('pwaInstallStatus');
  const updateButton = document.getElementById('pwaUpdateBtn');
  const updateNote = document.getElementById('pwaUpdateStatus');
  const offlineNote = document.getElementById('pwaOfflineStatus');
  const workers = navigator.serviceWorker;
  let installPrompt;
  let registration;
  let waitingForReload = false;
  let lastUpdateCheck = 0;

  window.addEventListener('beforeinstallprompt', (event) => {
    if (!installButton) return;
    event.preventDefault();
    installPrompt = event;
    installButton.hidden = false;
  });

  window.addEventListener('appinstalled', () => {
    installPrompt = undefined;
    if (installButton) installButton.hidden = true;
    if (installNote) installNote.textContent = 'تم تثبيت التطبيق.';
  });

  installButton?.addEventListener('click', async () => {
    const prompt = installPrompt;
    if (!prompt) return;
    installPrompt = undefined;
    installButton.hidden = true;
    try {
      await prompt.prompt();
    } catch (_) {
      installNote.textContent = 'استخدم خيار تثبيت التطبيق في قائمة المتصفح عند توفره.';
    }
  });

  function workerRequest(worker, data) {
    if (!worker) return Promise.resolve(null);
    return new Promise((resolve) => {
      const channel = new MessageChannel();
      const finish = (reply) => {
        clearTimeout(timeout);
        channel.port1.close();
        resolve(reply);
      };
      const timeout = setTimeout(() => finish(null), 3500);
      channel.port1.onmessage = (message) => finish(message.data);
      try {
        worker.postMessage(data, [channel.port2]);
      } catch (_) {
        finish(null);
      }
    });
  }

  async function applyShare() {
    const status = document.getElementById('pwaShareStatus');
    const input = document.getElementById('urlInput');
    const button = document.getElementById('checkLinkBtn');
    // Reloads should use the ordinary app URL, never the consumed share POST.
    window.history.replaceState(null, '', base.href);
    const reply = await workerRequest(workers?.controller, {type: 'take-shared-link'});
    const link = typeof reply?.link === 'string' ? reply.link : '';
    if (link && input && button) {
      input.value = link;
      input.dispatchEvent(new Event('input', {bubbles: true}));
      button.click();
      input.focus();
      if (status) status.textContent = 'وصل رابط من قائمة المشاركة. راجع نتيجة فحصه.';
    } else {
      document.getElementById('simpleScanInput')?.focus();
      if (status) status.textContent = 'تعذّر استلام رابط ويب واحد. انسخه والصقه في الفاحص.';
    }
  }

  function showWaitingUpdate() {
    if (!updateButton || !updateNote || !registration?.waiting || !workers.controller) return;
    updateNote.textContent = 'تحديث جاهز. يفتح التطبيق الصفحة من جديد عند اختياره.';
    updateButton.hidden = false;
  }

  function checkForUpdate() {
    if (!registration || !navigator.onLine || Date.now() - lastUpdateCheck < 60_000) return;
    lastUpdateCheck = Date.now();
    registration.update().then(showWaitingUpdate).catch(() => {});
  }

  function updateOfflineStatus(offline = !navigator.onLine) {
    if (!offlineNote) return;
    offlineNote.textContent = offline ? 'الاتصال منقطع. يمكنك متابعة الفحص والتدريب داخل التطبيق.' : '';
  }

  updateButton?.addEventListener('click', async () => {
    const waiting = registration?.waiting;
    if (!waiting || waitingForReload) return;
    waitingForReload = true;
    updateButton.disabled = true;
    updateNote.textContent = 'يجري تحديث التطبيق…';
    const reply = await workerRequest(waiting, {type: 'activate-shell-update'});
    if (reply?.update === 'accepted') {
      setTimeout(() => {
        waitingForReload = false;
        updateButton.disabled = false;
        updateNote.textContent = 'إذا لم تُفتح الصفحة من جديد، أعد تحميلها لتطبيق التحديث.';
      }, 6000);
    } else {
      waitingForReload = false;
      updateButton.disabled = false;
      updateNote.textContent = reply?.update === 'other-tabs'
        ? 'أغلق صفحات «لاتنخدع» الأخرى ثم اختر التحديث مجدداً.'
        : 'تعذّر تطبيق التحديث. حاول مرة أخرى.';
    }
  });

  workers?.addEventListener('controllerchange', () => {
    if (waitingForReload) window.location.reload();
  });
  window.addEventListener('online', () => {
    updateOfflineStatus(false);
    lastUpdateCheck = 0;
    checkForUpdate();
  });
  window.addEventListener('offline', () => updateOfflineStatus(true));
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) checkForUpdate();
  });

  async function registerWorker() {
    if (!workers) return;
    try {
      registration = await workers.register(new URL('sw.js', base), {
        scope: base.href,
        updateViaCache: 'none'
      });
    } catch (_) {
      registration = await workers.getRegistration(base.href).catch(() => null);
    }
    if (!registration) {
      if (installNote) installNote.textContent = 'الفحص متاح هنا. قد يتعذّر تثبيت التطبيق أو فتحه دون اتصال.';
      return;
    }
    registration.addEventListener('updatefound', () => {
      registration.installing?.addEventListener('statechange', showWaitingUpdate);
    });
    registration.installing?.addEventListener('statechange', showWaitingUpdate);
    showWaitingUpdate();
    checkForUpdate();
  }

  document.addEventListener('DOMContentLoaded', () => {
    if (window.location.pathname === sharePath) applyShare();
    updateOfflineStatus();
  });

  function registerAfterLoad() {
    if ('requestIdleCallback' in window) {
      window.requestIdleCallback(registerWorker, {timeout: 1400});
    } else {
      setTimeout(registerWorker, 0);
    }
  }

  if (document.readyState === 'complete') registerAfterLoad();
  else window.addEventListener('load', registerAfterLoad, {once: true});
})();
