(() => {
  const base = new URL('./', document.currentScript.src);
  const sharePath = new URL('share-target', base).pathname;
  const installButton = document.getElementById('pwaInstallBtn');
  const installNote = document.getElementById('pwaInstallStatus');
  let installPrompt;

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

  function takeSharedLink(worker) {
    if (!worker) return Promise.resolve('');
    return new Promise((resolve) => {
      const channel = new MessageChannel();
      const finish = (link) => {
        clearTimeout(timeout);
        channel.port1.close();
        resolve(link);
      };
      const timeout = setTimeout(() => finish(''), 2000);
      channel.port1.onmessage = (message) => {
        const link = message.data?.link;
        finish(typeof link === 'string' ? link : '');
      };
      try {
        worker.postMessage({type: 'take-shared-link'}, [channel.port2]);
      } catch (_) {
        finish('');
      }
    });
  }

  async function applyShare() {
    const status = document.getElementById('pwaShareStatus');
    const input = document.getElementById('urlInput');
    const button = document.getElementById('checkLinkBtn');
    // Leave the POST endpoint immediately so reloads use the ordinary app URL.
    window.history.replaceState(null, '', base.href);
    const link = await takeSharedLink(navigator.serviceWorker?.controller);
    if (link && input && button) {
      input.value = link;
      input.dispatchEvent(new Event('input', {bubbles: true}));
      button.click();
      input.focus();
      if (status) status.textContent = 'وصل رابط من قائمة المشاركة. يمكنك مراجعة نتيجة فحصه هنا.';
    } else {
      document.getElementById('simpleScanInput')?.focus();
      if (status) status.textContent = 'تعذّر استلام رابط ويب واحد. انسخ الرابط والصقه في الفاحص.';
    }
    if (status) status.hidden = false;
  }

  document.addEventListener('DOMContentLoaded', () => {
    if (window.location.pathname === sharePath) applyShare();
    if (!('serviceWorker' in navigator)) return;
    navigator.serviceWorker.register(new URL('sw.js', base), {
      scope: base.href,
      updateViaCache: 'none'
    }).catch(() => {
      if (installNote) installNote.textContent = 'الفحص متاح في هذه الصفحة. قد يتعذّر تثبيت التطبيق أو فتحه دون اتصال.';
    });
  });
})();
