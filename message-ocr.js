(() => {
  'use strict';
  const file = document.getElementById('ocr-file');
  const start = document.getElementById('ocr-start');
  const cancel = document.getElementById('ocr-cancel');
  const status = document.getElementById('ocr-status');
  const review = document.getElementById('ocr-review');
  const apply = document.getElementById('ocr-apply');
  const message = document.getElementById('messageInput');
  if (!file || !message) return;
  document.getElementById('ocr-controls').hidden = false;

  const assets = new URL('assets/ocr/v7/', document.currentScript.src);
  const maxBytes = 6 * 1024 * 1024;
  const maxPixels = 12_000_000;
  const deadline = 80_000;
  let engine;
  let active;

  function loadEngine() {
    if (globalThis.Tesseract?.createWorker) return Promise.resolve(globalThis.Tesseract);
    if (!engine) {
      engine = new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = new URL('tesseract.min.js', assets).href;
        script.integrity = 'sha384-2BQ3U3OdKOb0Uczxqr41I9UvZkzr4V9Hv8uSzMMZAlmhsFClvdZX5wi5fDCzG+tM';
        const fail = () => {
          clearTimeout(timer);
          script.remove();
          engine = undefined;
          reject(new Error('OCR assets unavailable'));
        };
        const timer = setTimeout(fail, 12_000);
        script.addEventListener('error', fail, {once: true});
        script.addEventListener('load', () => {
          if (!globalThis.Tesseract?.createWorker) {
            fail();
            return;
          }
          clearTimeout(timer);
          resolve(globalThis.Tesseract);
        }, {once: true});
        document.head.append(script);
      });
    }
    return engine;
  }

  function dimensions(bytes) {
    const data = new DataView(bytes);
    if (data.byteLength >= 24 && data.getUint32(0) === 0x89504e47 &&
        data.getUint32(4) === 0x0d0a1a0a && data.getUint32(12) === 0x49484452) {
      return [data.getUint32(16), data.getUint32(20)];
    }
    if (data.byteLength < 4 || data.getUint16(0) !== 0xffd8) return [];
    for (let offset = 2; offset + 4 <= data.byteLength;) {
      if (data.getUint8(offset++) !== 0xff) return [];
      while (offset < data.byteLength && data.getUint8(offset) === 0xff) offset++;
      if (offset + 3 > data.byteLength) return [];
      const marker = data.getUint8(offset++);
      if (marker === 0xd9 || marker === 0xda) return [];
      const length = data.getUint16(offset);
      if (length < 2 || offset + length > data.byteLength) return [];
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        if (length < 7) return [];
        return [data.getUint16(offset + 5), data.getUint16(offset + 3)];
      }
      offset += length;
    }
    return [];
  }

  async function prepareImage(image) {
    if (image.size < 24 || image.size > maxBytes) return null;
    const [width, height] = dimensions(await image.slice(0, 512 * 1024).arrayBuffer());
    if (!width || !height || width * height > maxPixels || width > 8192 || height > 8192) return null;
    const bitmap = await createImageBitmap(image);
    try {
      if (bitmap.width * bitmap.height > maxPixels) return null;
      const ratio = Math.min(1, 1800 / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(bitmap.width * ratio));
      canvas.height = Math.max(1, Math.round(bitmap.height * ratio));
      const context = canvas.getContext('2d', {alpha: false});
      if (!context) return null;
      context.fillStyle = '#fff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      return canvas;
    } finally {
      bitmap.close();
    }
  }

  function finish(note = '') {
    const run = active;
    active = undefined;
    clearTimeout(run?.timer);
    void run?.worker?.terminate().catch(() => {});
    cancel.hidden = true;
    start.disabled = false;
    file.disabled = false;
    file.value = '';
    status.textContent = note;
  }

  function reset() {
    finish();
    review.value = '';
    review.hidden = true;
    apply.disabled = true;
  }

  start.addEventListener('click', async () => {
    if (active) return;
    const image = file.files[0];
    if (!image) {
      status.textContent = 'اختر صورة PNG أو JPEG أولًا.';
      file.focus();
      return;
    }
    if (typeof createImageBitmap !== 'function' || typeof Worker !== 'function') {
      status.textContent = 'استخراج النص غير متاح في هذا المتصفح. انسخ نص الرسالة أو اكتبه في المحلل.';
      return;
    }
    review.hidden = true;
    review.value = '';
    apply.disabled = true;
    const run = {};
    active = run;
    start.disabled = true;
    file.disabled = true;
    cancel.hidden = false;
    status.textContent = 'يجري تجهيز الصورة وأدوات القراءة على جهازك…';
    run.timer = setTimeout(() => {
      finish('استغرق استخراج النص وقتًا طويلًا. جرّب صورة أوضح أو اكتب نص الرسالة.');
    }, deadline);
    try {
      const canvas = await prepareImage(image);
      if (active !== run) return;
      if (!canvas) {
        finish('اختر صورة PNG أو JPEG صالحة لا تتجاوز 6 ميغابايت و12 مليون بكسل.');
        return;
      }
      const ocr = await loadEngine();
      if (active !== run) return;
      const worker = await ocr.createWorker(['ara', 'eng'], 1, {
        workerPath: new URL('worker.min.js', assets).href,
        corePath: new URL('tesseract-core-lstm.wasm.js', assets).href,
        langPath: assets.href.replace(/\/$/, ''),
        workerBlobURL: false,
        cacheMethod: 'none',
        errorHandler: () => {
          if (active === run) finish('تعذّر تحميل أدوات القراءة. أعد المحاولة أو اكتب نص الرسالة.');
        }
      });
      if (active !== run) {
        await worker.terminate();
        return;
      }
      run.worker = worker;
      status.textContent = 'يجري استخراج النص من الصورة…';
      const {data} = await worker.recognize(canvas);
      if (active !== run) return;
      const text = data.text.trim();
      if (!text) {
        finish('لم يظهر نص مقروء. جرّب لقطة أوضح، أو اكتب نص الرسالة.');
        return;
      }
      const truncated = text.length > review.maxLength;
      review.value = text.slice(0, review.maxLength);
      review.hidden = false;
      apply.disabled = false;
      finish(truncated ? 'عُرض جزء من النص لأنه أطول من الحد. راجعه قبل نقله.' : 'راجع النص وصحّحه قبل نقله للمحلل.');
      review.focus();
    } catch (_) {
      if (active === run) finish('تعذّر استخراج النص. جرّب صورة أوضح أو اكتب نص الرسالة.');
    }
  });
  cancel.addEventListener('click', () => {
    finish('توقف استخراج النص.');
    start.focus();
  });
  apply.addEventListener('click', () => {
    const text = review.value.trim();
    if (!text) {
      status.textContent = 'أضف نصًا في حقل المراجعة أولًا.';
      review.focus();
      return;
    }
    if (message.value.trim() && !window.confirm('هل تريد استبدال النص الموجود في المحلل بالنص المراجع؟')) return;
    message.value = text.slice(0, message.maxLength);
    message.dispatchEvent(new Event('input', {bubbles: true}));
    reset();
    message.focus();
  });
  document.getElementById('clearMsgBtn')?.addEventListener('click', reset);
  addEventListener('pagehide', reset);
  addEventListener('pageshow', (event) => {
    if (event.persisted) reset();
  });
})();
