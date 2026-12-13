(() => {
  const capacitor = window.Capacitor;
  if (!capacitor?.isNativePlatform?.()) return;
  const links = capacitor.Plugins.LatenkhadeBridge;
  if (!links) return;

  // The web speech engine is not a verified on-device recognizer in either native wrapper.
  window.SpeechRecognition = undefined;
  window.webkitSpeechRecognition = undefined;

  const shareStatus = document.getElementById('pwaShareStatus');
  const scannerInput = document.getElementById('urlInput');
  const scanButton = document.getElementById('checkLinkBtn');

  let trustedClick = false;
  function launchExternal(value) {
    if (!trustedClick && !navigator.userActivation?.isActive) return null;
    let url;
    try { url = new URL(value, location.href); } catch (_) { return null; }
    if (url.protocol !== 'https:' || url.username || url.password || url.hash) return null;
    const status = document.getElementById('nativeExternalStatus');
    if (status) status.textContent = '';
    links.openExternal({url: url.href}).catch(() => {
      if (status) status.textContent = 'تعذّر فتح هذه الوجهة الخارجية.';
    });
    return null;
  }

  const externalNote = document.createElement('p');
  externalNote.id = 'nativeExternalStatus';
  externalNote.setAttribute('role', 'status');
  shareStatus?.before(externalNote);
  document.addEventListener('click', (event) => {
    if (event.isTrusted) {
      trustedClick = true;
      queueMicrotask(() => { trustedClick = false; });
    }
    const anchor = event.target.closest?.('a[href]');
    if (!anchor || anchor.getAttribute('href').startsWith('#')) return;
    const url = new URL(anchor.href, location.href);
    if (url.protocol === location.protocol && url.host === location.host) return;
    event.preventDefault();
    if (event.isTrusted) launchExternal(url.href);
  }, {capture: true});
  // The existing explicit WhatsApp button uses window.open. Route it through the same policy.
  window.open = launchExternal;

  const isAndroid = capacitor.getPlatform() === 'android';
  if (!shareStatus || !scannerInput || !scanButton) return;
  if (!isAndroid) {
    shareStatus.textContent = 'لفحص رابط من تطبيق آخر، انسخه والصقه في الفاحص.';
    return;
  }

  const accept = document.createElement('button');
  accept.type = 'button';
  accept.className = 'btn btn-primary';
  accept.textContent = 'افحص الرابط المُشارك';
  accept.hidden = true;
  shareStatus.after(accept);
  let pending = '';
  let expires;
  function acceptShare(text) {
    const matches = text.match(/https?:\/\/[^\s<>]+/gi) || [];
    const limit = window.LinkScanner?.MAX_URL_LENGTH ?? 8192;
    clearTimeout(expires);
    pending = matches.length === 1 && matches[0].length <= limit ? matches[0] : '';
    accept.hidden = !pending;
    shareStatus.textContent = pending
      ? 'وصل رابط من قائمة المشاركة. اختر «افحص الرابط المُشارك» لتحليله على جهازك.'
      : 'تعذّر استلام رابط ويب واحد. انسخه والصقه في الفاحص.';
    if (pending) {
      accept.focus();
      expires = setTimeout(() => {
        pending = '';
        accept.hidden = true;
        shareStatus.textContent = 'انتهت مهلة استلام الرابط. أعد مشاركته أو الصقه في الفاحص.';
      }, 120000);
    }
  }

  accept.addEventListener('click', () => {
    if (!pending) return;
    clearTimeout(expires);
    scannerInput.value = pending;
    pending = '';
    accept.hidden = true;
    scannerInput.dispatchEvent(new Event('input', {bubbles: true}));
    scanButton.click();
    scannerInput.focus();
    shareStatus.textContent = 'فُحص الرابط محلياً. راجع نتيجة التحليل.';
  });

  async function readShare() {
    try {
      const result = await links.takeSharedText({});
      if (typeof result?.text === 'string') acceptShare(result.text);
    } catch (_) {
      shareStatus.textContent = 'إذا تعذّر استلام الرابط، انسخه والصقه في الفاحص.';
    }
  }

  document.addEventListener('latenkhadeShareReady', readShare);
  document.addEventListener('DOMContentLoaded', readShare, {once: true});
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) readShare();
  });
})();
