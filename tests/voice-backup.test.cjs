const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const test = require('node:test');
const vm = require('node:vm');
const { encodeWave } = require('../voice-backup.js');

const backupSource = readFileSync(require.resolve('../voice-backup.js'), 'utf8');
const processorSource = readFileSync(require.resolve('../voice-pcm-processor.js'), 'utf8');

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

async function flush() {
  await new Promise((resolve) => setImmediate(resolve));
}

function harness({ enabled = true, active = true, online = true, baseURI = 'https://work.example/site/index.html', holdMedia, fetchResult } = {}) {
  const calls = { microphone: 0, stopped: 0, contexts: 0, closed: 0, modules: [], requests: [], nodes: [] };
  const stream = { getTracks: () => [{ stop: () => { calls.stopped++; } }] };
  const timers = new Set();
  const window = {
    isSecureContext: true, location: { origin: 'https://work.example' }, AbortController,
    document: { baseURI, querySelector: () => enabled ? { content: 'enabled' } : null },
    navigator: { onLine: online, userActivation: { isActive: active }, mediaDevices: {
      getUserMedia() {
        calls.microphone++;
        return holdMedia ? holdMedia.promise : Promise.resolve(stream);
      }
    } },
    AudioContext: class {
      constructor() {
        calls.contexts++;
        this.audioWorklet = { addModule: async (url) => { calls.modules.push(url); } };
      }
      async resume() {}
      async close() { calls.closed++; }
      createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
    },
    AudioWorkletNode: class {
      constructor(_context, name, options) {
        this.port = { close() {} };
        calls.nodes.push(this);
        assert.equal(name, 'latenkhade-pcm');
        assert.equal(options.channelCount, 1);
      }
      connect() {}
      disconnect() {}
    },
    setTimeout(callback) { timers.add(callback); return callback; },
    clearTimeout(callback) { timers.delete(callback); },
    fetch(url, options) {
      calls.requests.push({ url, options });
      return fetchResult ? fetchResult() : Promise.resolve(Response.json({ text: 'افحص الرابط' }));
    }
  };
  vm.runInNewContext(backupSource, { window, URL, ArrayBuffer, Int16Array, DataView, TextDecoder });
  const events = [];
  const session = window.LatenkhadeVoiceBackup.createSession({ onEvent: (event) => events.push({ ...event }) });
  return { session, available: window.LatenkhadeVoiceBackup.isAvailable,
    checkService: window.LatenkhadeVoiceBackup.checkService, calls, events, stream, timers };
}

test('creates a bounded 16 kHz mono PCM16 WAV with the expected header and signed samples', () => {
  const wave = Buffer.from(encodeWave(Int16Array.from([-32768, -13, 0, 32767])));
  assert.equal(wave.subarray(0, 4).toString(), 'RIFF');
  assert.equal(wave.readUInt32LE(4), wave.length - 8);
  assert.equal(wave.subarray(8, 16).toString(), 'WAVEfmt ');
  assert.equal(wave.readUInt16LE(20), 1);
  assert.equal(wave.readUInt16LE(22), 1);
  assert.equal(wave.readUInt32LE(24), 16000);
  assert.equal(wave.readUInt32LE(28), 32000);
  assert.equal(wave.readUInt16LE(34), 16);
  assert.equal(wave.subarray(36, 40).toString(), 'data');
  assert.equal(wave.readUInt32LE(40), 8);
  assert.deepEqual([44, 46, 48, 50].map((offset) => wave.readInt16LE(offset)), [-32768, -13, 0, 32767]);
  assert.equal(encodeWave(new Int16Array(128001)), null);
  assert.equal(encodeWave(new Int16Array()), null);
});

test('resamples 44.1 kHz input to five seconds of PCM and releases its buffer', () => {
  let Processor;
  const frames = [];
  vm.runInNewContext(processorSource, {
    sampleRate: 44100,
    AudioWorkletProcessor: class { constructor() { this.port = { postMessage: (samples) => frames.push(samples) }; } },
    registerProcessor(name, implementation) { assert.equal(name, 'latenkhade-pcm'); Processor = implementation; }
  });
  const processor = new Processor();
  const input = new Float32Array(128).fill(0.25);
  assert.equal(processor.process([[]]), true);
  for (let i = 0; i < 1722; i++) assert.equal(processor.process([[input]]), true);
  assert.equal(processor.process([[new Float32Array(84).fill(0.25)]]), false);
  assert.equal(processor.process([[input]]), false);
  assert.equal(frames.length, 1);
  assert.equal(frames[0].length, 80000);
  assert.ok(frames[0].every((sample) => sample === 8192));
});

test('never requests permission for an inert session, disabled service, missing gesture or cross-origin base', () => {
  const inert = harness();
  assert.equal(inert.available(), true);
  assert.equal(inert.calls.microphone, 0);
  for (const [options, supported] of [[{ enabled: false }, false], [{ active: false }, true],
    [{ baseURI: 'https://other.example/' }, false]]) {
    const { session, available, calls, events } = harness(options);
    assert.equal(available(), supported);
    assert.equal(session.start(), false);
    assert.deepEqual([calls.contexts, calls.microphone, calls.requests.length, calls.modules.length], [0, 0, 0, 0]);
    assert.deepEqual(events, [{ type: 'error', code: 'service-not-allowed' }, { type: 'end' }]);
  }
});

test('releases the microphone before a single same-origin consented upload', async () => {
  const { session, calls, events } = harness();
  assert.equal(session.start(), true);
  assert.equal(session.start(), false);
  await flush();
  assert.deepEqual(events, [{ type: 'listening' }]);
  assert.equal(calls.requests.length, 0);
  assert.deepEqual(calls.modules, ['https://work.example/site/voice-pcm-processor.js?v=33']);

  const receive = calls.nodes[0].port.onmessage;
  receive({ data: new Int16Array(80000) });
  receive({ data: new Int16Array(80000) });
  assert.equal(calls.stopped, 1);
  assert.equal(calls.closed, 1);
  assert.equal(calls.requests.length, 1);
  const [{ url, options }] = calls.requests;
  assert.equal(url, 'https://work.example/site/api/voice/transcribe');
  assert.equal(options.method, 'POST');
  assert.equal(options.mode, 'same-origin');
  assert.equal(options.redirect, 'error');
  assert.equal(options.headers['Content-Type'], 'audio/wav');
  assert.equal(options.headers['X-Voice-Consent'], '1');
  assert.equal(options.body.byteLength, 160044);
  await flush();
  assert.deepEqual(events, [{ type: 'listening' }, { type: 'processing' }, { type: 'result', text: 'افحص الرابط' }, { type: 'end' }]);
});

test('probes the current same-origin service before advertising recording, without recording', async () => {
  const ready = harness({fetchResult: () => Promise.resolve(new Response(null, {status: 204}))});
  assert.equal(await ready.checkService(), true);
  assert.equal(ready.calls.microphone, 0);
  assert.equal(ready.calls.requests.length, 1);
  const [{url, options}] = ready.calls.requests;
  assert.equal(url, 'https://work.example/site/api/voice/availability');
  assert.equal(options.method, 'GET');
  assert.equal(options.cache, 'no-store');
  assert.equal(options.redirect, 'error');
  assert.equal(options.body, undefined);
  assert.equal(ready.timers.size, 0);
  const missing = harness({fetchResult: () => Promise.resolve(new Response(null, {status: 404}))});
  assert.equal(await missing.checkService(), false);
  for (const settings of [{enabled: false}, {online: false}]) {
    const closed = harness(settings);
    assert.equal(await closed.checkService(), false);
    assert.equal(closed.calls.requests.length, 0);
    assert.equal(closed.session.start(), false);
    assert.equal(closed.calls.microphone, 0);
  }
});

test('cancels pending permission, recording, and upload without a late result', async () => {
  const holdMedia = deferred();
  const pending = harness({ holdMedia });
  pending.session.start();
  pending.session.cancel();
  holdMedia.resolve(pending.stream);
  await flush();
  assert.equal(pending.calls.stopped, 1);
  assert.equal(pending.calls.modules.length, 0);
  assert.deepEqual(pending.events, [{ type: 'end' }]);

  const recording = harness();
  recording.session.start();
  await flush();
  const staleFrame = recording.calls.nodes[0].port.onmessage;
  recording.session.cancel();
  staleFrame({ data: new Int16Array(80000) });
  assert.equal(recording.calls.requests.length, 0);
  assert.equal(recording.calls.stopped, 1);

  const heldResponse = deferred();
  const upload = harness({ fetchResult: () => heldResponse.promise });
  upload.session.start();
  await flush();
  upload.calls.nodes[0].port.onmessage({ data: new Int16Array(80000) });
  upload.session.cancel();
  assert.equal(upload.calls.requests[0].options.signal.aborted, true);
  heldResponse.resolve(Response.json({ text: 'افحص الرابط' }));
  await flush();
  assert.deepEqual(upload.events, [{ type: 'listening' }, { type: 'processing' }, { type: 'end' }]);
});

test('rejects oversized results without trusting the declared length', async () => {
  const oversized = harness({ fetchResult: async () => new Response(' '.repeat(3000), {
    headers: { 'Content-Type': 'application/json', 'Content-Length': '200' }
  }) });
  oversized.session.start();
  await flush();
  oversized.calls.nodes[0].port.onmessage({ data: new Int16Array(80000) });
  await flush();
  assert.deepEqual(oversized.events, [{ type: 'listening' }, { type: 'processing' }, { type: 'error', code: 'network' }, { type: 'end' }]);
});
