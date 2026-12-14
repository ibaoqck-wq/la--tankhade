import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';

const voice = readFileSync(new URL('../native/ios/LatenkhadeVoice.swift', import.meta.url), 'utf8');
const bridge = readFileSync(new URL('../native/ios/LatenkhadeBridge.swift', import.meta.url), 'utf8');
const prepare = readFileSync(new URL('../scripts/prepare-native.mjs', import.meta.url), 'utf8');
const share = readFileSync(new URL('../native/ios/ShareInfo.plist', import.meta.url), 'utf8');

test('only an explicit Saudi Arabic voice session can request microphone access', () => {
  assert.match(bridge, /registerPluginInstance\(voice\)/);
  assert.match(voice, /call.getString\("language"\) == "ar-SA"/);
  assert.match(voice, /SFSpeechRecognizer\(locale: Locale\(identifier: "ar-SA"\)\),\s+recognizer.supportsOnDeviceRecognition/);
  assert.match(voice, /authorization == \.authorized[\s\S]*?self.requestMicrophone\(session\)/);
  assert.match(voice, /request.requiresOnDeviceRecognition = true/);
  assert.doesNotMatch(voice, /URLSession|AVAudioRecorder|FileHandle|NSLog|UserDefaults|retainUntilConsumed/);
  for (const key of ['NSMicrophoneUsageDescription', 'NSSpeechRecognitionUsageDescription']) {
    assert.match(prepare, new RegExp(key));
    assert.doesNotMatch(share, new RegExp(key));
  }
});

test('iOS speech is bounded and ends on cancellation, backgrounding and interruption', () => {
  assert.match(bridge, /viewWillDisappear[\s\S]*?voice.cancelActive\(\)/);
  assert.match(voice, /didEnterBackgroundNotification[\s\S]*?self\?\.cancelActive\(\)/);
  assert.match(voice, /interruptionNotification[\s\S]*?self\?\.cancelActive\(\)/);
  assert.match(voice, /session.id == call.getString\("sessionId"\)/);
  assert.match(voice, /if result.isFinal\s*\{\s*let text = String\(result.bestTranscription.formattedString[\s\S]*?type: "result", text: text/);
  assert.match(voice, /session.hadPartial = true\s*self.emit\(session, type: "interim"\)/);
  assert.doesNotMatch(voice, /lastText|type: "partial"|type: "interim", text:/);
  assert.match(voice, /try engine.start\(\)[\s\S]*?type: "listening"/);
  assert.match(voice, /delay: 8[\s\S]*?stopRecording\(session\)[\s\S]*?type: "processing"[\s\S]*?delay: 2/);
  assert.match(voice, /removeTap\(onBus: 0\)[\s\S]*?request\?\.endAudio\(\)[\s\S]*?setActive\(false/);
});
