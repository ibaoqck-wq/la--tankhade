(function (root) {
  'use strict';

  const SAMPLE_RATE = 16000;
  const MAX_SAMPLES = SAMPLE_RATE * 8;
  const OPEN_TIMEOUT_MS = 20000;
  const CAPTURE_TIMEOUT_MS = 8000;
  const RESPONSE_TIMEOUT_MS = 18000;
  const MAX_RESPONSE_BYTES = 2048;
  const MAX_TRANSCRIPT_LENGTH = 240;

  function encodeWave(samples) {
    if (!(samples instanceof Int16Array) || samples.length < 1 || samples.length > MAX_SAMPLES) return null;
    const dataBytes = samples.length * 2;
    const result = new ArrayBuffer(44 + dataBytes);
    const view = new DataView(result);
    view.setUint32(0, 0x52494646);  // RIFF
    view.setUint32(4, result.byteLength - 8, true);
    view.setUint32(8, 0x57415645);  // WAVE
    view.setUint32(12, 0x666d7420); // fmt and its trailing space
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, SAMPLE_RATE, true);
    view.setUint32(28, SAMPLE_RATE * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    view.setUint32(36, 0x64617461); // data
    view.setUint32(40, dataBytes, true);
    for (let i = 0; i < samples.length; i++) view.setInt16(44 + i * 2, samples[i], true);
    return result;
  }

  function failure(code) {
    return Object.assign(new Error(code), { voiceCode: code });
  }

  function endpoint(path) {
    const url = new URL(path, root.document.baseURI);
    if (!['https:', 'http:'].includes(url.protocol) || url.origin !== root.location.origin || url.username || url.password) {
      throw failure('service-not-allowed');
    }
    return url.href;
  }

  function isAvailable() {
    if (root.document?.querySelector('meta[name="voice-api"]')?.content !== 'enabled' || !root.isSecureContext ||
        !root.navigator?.mediaDevices?.getUserMedia || !(root.AudioContext ?? root.webkitAudioContext) ||
        !root.AudioWorkletNode || !root.AbortController || !root.fetch) return false;
    try {
      endpoint('api/voice/transcribe');
      return true;
    } catch {
      return false;
    }
  }

  async function checkService() {
    if (!isAvailable() || root.navigator.onLine === false) return false;
    const controller = new root.AbortController();
    const timeout = root.setTimeout(() => controller.abort(), 3000);
    try {
      const response = await root.fetch(endpoint('api/voice/availability'), {
        method: 'GET', mode: 'same-origin', credentials: 'same-origin', redirect: 'error',
        cache: 'no-store', referrerPolicy: 'no-referrer', signal: controller.signal
      });
      return response.status === 204 && !controller.signal.aborted;
    } catch {
      return false;
    } finally {
      root.clearTimeout(timeout);
    }
  }

  async function readTranscript(response) {
    if (!response.ok) {
      if (response.status === 401 || response.status === 403) throw failure('not-allowed');
      if ([400, 413, 415].includes(response.status)) throw failure('audio-capture');
      if (response.status === 422) throw failure('no-speech');
      if (response.status === 429 || response.status === 503) throw failure('service-not-allowed');
      throw failure('network');
    }
    const type = response.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase();
    const declaredBytes = Number(response.headers.get('Content-Length'));
    if (type !== 'application/json' || declaredBytes > MAX_RESPONSE_BYTES || !response.body) throw failure('network');

    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let bytes = 0;
    let json = '';
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > MAX_RESPONSE_BYTES) throw failure('network');
        json += decoder.decode(value, { stream: true });
      }
      json += decoder.decode();
    } finally {
      void reader.cancel().catch(() => {});
    }

    const value = JSON.parse(json)?.text;
    if (typeof value !== 'string' || value.length > MAX_TRANSCRIPT_LENGTH) throw failure('network');
    const text = value.trim();
    if (!text) throw failure('no-speech');
    return text;
  }

  function releaseStream(stream) {
    for (const track of stream?.getTracks() ?? []) track.stop();
  }

  function stopCapture(run) {
    if (run.node) {
      run.node.port.onmessage = null;
      run.node.onprocessorerror = null;
      run.node.port.close();
      run.node.disconnect();
      run.node = null;
    }
    run.source?.disconnect();
    run.source = null;
    releaseStream(run.stream);
    run.stream = null;
    if (run.audio) {
      if (run.audio.state !== 'closed') void run.audio.close().catch(() => {});
      run.audio = null;
    }
  }

  function createSession({ onEvent } = {}) {
    let active = null;

    function notify(event) {
      onEvent?.(event);
    }

    function finish(run, event) {
      if (active !== run) return;
      active = null;
      root.clearTimeout(run.timer);
      stopCapture(run);
      run.controller.abort();
      if (event) notify(event);
      notify({ type: 'end' });
    }

    function error(run, code) {
      finish(run, { type: 'error', code });
    }

    async function submit(run, samples) {
      if (active !== run || run.uploading) return;
      run.uploading = true;
      root.clearTimeout(run.timer);
      stopCapture(run);
      const wave = encodeWave(samples);
      if (!wave) {
        error(run, 'audio-capture');
        return;
      }
      notify({ type: 'processing' });
      if (active !== run) return;
      run.timer = root.setTimeout(() => error(run, 'network'), RESPONSE_TIMEOUT_MS);
      try {
        const response = await root.fetch(run.transcribeURL, {
          method: 'POST', mode: 'same-origin', credentials: 'same-origin', redirect: 'error',
          cache: 'no-store', referrerPolicy: 'no-referrer', signal: run.controller.signal,
          headers: { 'Content-Type': 'audio/wav', 'X-Voice-Consent': '1' }, body: wave
        });
        if (active !== run) return;
        const text = await readTranscript(response);
        finish(run, { type: 'result', text });
      } catch (cause) {
        error(run, cause?.voiceCode ?? 'network');
      }
    }

    async function capture(run, resumed) {
      try {
        const stream = await root.navigator.mediaDevices.getUserMedia({
          audio: { channelCount: { ideal: 1 }, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
          video: false
        });
        if (active !== run) {
          releaseStream(stream);
          return;
        }
        run.stream = stream;
        await run.audio.audioWorklet.addModule(run.workletURL);
        if (active !== run) return;
        if (!await resumed) throw failure('audio-capture');
        if (active !== run) return;

        run.source = run.audio.createMediaStreamSource(stream);
        run.node = new root.AudioWorkletNode(run.audio, 'latenkhade-pcm', {
          numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], channelCount: 1,
          channelCountMode: 'explicit', channelInterpretation: 'speakers'
        });
        run.node.port.onmessage = ({ data }) => { void submit(run, data); };
        run.node.onprocessorerror = () => error(run, 'audio-capture');
        root.clearTimeout(run.timer);
        run.timer = root.setTimeout(() => error(run, 'audio-capture'), CAPTURE_TIMEOUT_MS);
        run.source.connect(run.node);
        run.node.connect(run.audio.destination);
        notify({ type: 'listening' });
      } catch (cause) {
        const denied = ['NotAllowedError', 'PermissionDeniedError', 'SecurityError'].includes(cause?.name);
        error(run, cause?.voiceCode ?? (denied ? 'not-allowed' : 'audio-capture'));
      }
    }

    function start() {
      if (active) return false;
      const Context = root.AudioContext ?? root.webkitAudioContext;
      if (!isAvailable() || root.navigator.onLine === false || root.navigator?.userActivation?.isActive === false) {
        notify({ type: 'error', code: 'service-not-allowed' });
        notify({ type: 'end' });
        return false;
      }

      const run = { controller: new root.AbortController() };
      active = run;
      try {
        run.transcribeURL = endpoint('api/voice/transcribe');
        run.workletURL = endpoint('voice-pcm-processor.js?v=33');
        run.audio = new Context();
        if (!run.audio.audioWorklet?.addModule) throw failure('service-not-allowed');
        // Safari may require audio to resume during the approval gesture.
        const resumed = Promise.resolve(run.audio.resume()).then(() => true, () => false);
        run.timer = root.setTimeout(() => error(run, 'audio-capture'), OPEN_TIMEOUT_MS);
        void capture(run, resumed);
        return true;
      } catch (cause) {
        error(run, cause?.voiceCode ?? 'audio-capture');
        return false;
      }
    }

    return Object.freeze({ start, cancel() { if (active) finish(active); } });
  }

  const api = Object.freeze({ createSession, isAvailable, checkService });
  if (typeof module === 'object' && module.exports) module.exports = { ...api, encodeWave };
  else root.LatenkhadeVoiceBackup = api;
})(typeof window === 'object' ? window : globalThis);
