package sa.latenkhade.awareness;

import android.Manifest;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.speech.RecognitionListener;
import android.speech.RecognitionSupport;
import android.speech.RecognitionSupportCallback;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import androidx.annotation.RequiresApi;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.List;
import java.util.regex.Pattern;

@CapacitorPlugin(name = "LatenkhadeVoice")
public final class LatenkhadeVoice extends Plugin {
    private static final String LOCALE = "ar-SA";
    private static final Pattern SESSION_ID = Pattern.compile("[A-Za-z0-9_-]{1,80}");
    private static final long MODEL_TIMEOUT_MS = 3000;
    private static final long SPEECH_TIMEOUT_MS = 10000;
    private final Handler main = new Handler(Looper.getMainLooper());
    private Session current;
    private boolean foreground;

    @PluginMethod
    public void start(PluginCall call) {
        String id = call.getString("sessionId", "");
        if (!SESSION_ID.matcher(id).matches()) {
            call.reject("Invalid voice session identifier");
            return;
        }
        String language = call.getString("language", "");
        main.post(() -> {
            call.resolve();
            if (!LOCALE.equalsIgnoreCase(language)) {
                terminal(id, "language-not-supported");
                return;
            }
            if (current != null && current.id.equals(id)) return;
            if (!foreground || current != null) {
                terminal(id, "aborted");
                return;
            }
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S || !hasOnDeviceRecognizer()) {
                terminal(id, "service-not-allowed");
                return;
            }
            Session session = new Session(id);
            current = session;
            if (ContextCompat.checkSelfPermission(getContext(), Manifest.permission.RECORD_AUDIO)
                == PackageManager.PERMISSION_GRANTED) {
                openRecognizer(session);
                return;
            }
            session.waitingForPermission = true;
            MainActivity activity = (MainActivity) getActivity();
            if (!activity.requestVoiceMicrophone(granted -> onPermission(session, granted))) {
                finish(session, "not-allowed", null);
            }
        });
    }

    @PluginMethod
    public void cancel(PluginCall call) {
        String id = call.getString("sessionId", "");
        main.post(() -> {
            if (current != null && current.id.equals(id)) finish(current, null, null);
            call.resolve();
        });
    }

    private boolean hasOnDeviceRecognizer() {
        try {
            return Build.VERSION.SDK_INT >= Build.VERSION_CODES.S
                && SpeechRecognizer.isOnDeviceRecognitionAvailable(getContext());
        } catch (RuntimeException ignored) {
            return false;
        }
    }

    private void onPermission(Session session, boolean granted) {
        if (current != session) return;
        session.waitingForPermission = false;
        if (!granted) {
            finish(session, "not-allowed", null);
            return;
        }
        if (foreground) openRecognizer(session);
    }

    @Override
    protected void handleOnResume() {
        foreground = true;
        Session session = current;
        if (session != null && !session.waitingForPermission && session.recognizer == null) openRecognizer(session);
    }

    @Override
    protected void handleOnPause() {
        foreground = false;
        // Android's permission dialog may pause the Activity before any audio capture starts.
        if (current != null && !current.waitingForPermission) finish(current, "aborted", null);
    }

    @Override
    protected void handleOnStop() {
        if (current != null) finish(current, "aborted", null);
    }

    @Override
    protected void handleOnDestroy() {
        foreground = false;
        if (current != null) finish(current, "aborted", null);
    }

    private void openRecognizer(Session session) {
        if (current != session || !foreground) return;
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S || !hasOnDeviceRecognizer()) {
            finish(session, "service-not-allowed", null);
            return;
        }
        try {
            session.recognizer = SpeechRecognizer.createOnDeviceSpeechRecognizer(getContext());
            session.recognizer.setRecognitionListener(session);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) probeArabicModel(session);
            else captureSpeech(session);
        } catch (SecurityException ignored) {
            finish(session, "not-allowed", null);
        } catch (RuntimeException ignored) {
            finish(session, "service-not-allowed", null);
        }
    }

    @RequiresApi(Build.VERSION_CODES.TIRAMISU)
    private void probeArabicModel(Session session) {
        setDeadline(session, MODEL_TIMEOUT_MS, "service-not-allowed");
        session.recognizer.checkRecognitionSupport(offlineIntent(), getContext().getMainExecutor(), new RecognitionSupportCallback() {
            @Override
            public void onSupportResult(RecognitionSupport support) {
                if (current != session) return;
                if (arabicModelInstalled(support.getInstalledOnDeviceLanguages())) captureSpeech(session);
                else finish(session, "language-not-supported", null);
            }

            @Override
            public void onError(int error) {
                if (current != session) return;
                // An on-device provider may implement capture without a model inventory.
                if (error == SpeechRecognizer.ERROR_CANNOT_CHECK_SUPPORT) captureSpeech(session);
                else finish(session, browserError(error), null);
            }
        });
    }

    private void captureSpeech(Session session) {
        if (current != session || !foreground) return;
        setDeadline(session, SPEECH_TIMEOUT_MS, "no-speech");
        try {
            session.recognizer.startListening(offlineIntent());
        } catch (SecurityException ignored) {
            finish(session, "not-allowed", null);
        } catch (RuntimeException ignored) {
            finish(session, "audio-capture", null);
        }
    }

    private static Intent offlineIntent() {
        return new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
            .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            .putExtra(RecognizerIntent.EXTRA_LANGUAGE, LOCALE)
            .putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true)
            .putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, false)
            .putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1);
    }

    private void setDeadline(Session session, long delay, String code) {
        if (session.deadline != null) main.removeCallbacks(session.deadline);
        session.deadline = () -> finish(session, code, null);
        main.postDelayed(session.deadline, delay);
    }

    private void finish(Session session, String code, String transcript) {
        if (current != session) return;
        current = null;
        if (session.deadline != null) main.removeCallbacks(session.deadline);
        SpeechRecognizer recognizer = session.recognizer;
        session.recognizer = null;
        if (recognizer != null) {
            try {
                recognizer.cancel();
            } catch (RuntimeException ignored) {
                // Still destroy the recognizer even if its service has disconnected.
            }
            try {
                recognizer.destroy();
            } catch (RuntimeException ignored) {
                // The finished session no longer has a live callback path.
            }
        }
        if (transcript != null) emit(session.id, "result", null, transcript);
        terminal(session.id, code);
    }

    private void terminal(String id, String code) {
        if (code != null) emit(id, "error", code, null);
        emit(id, "end", null, null);
    }

    private void emit(String id, String type, String code, String text) {
        JSObject message = new JSObject();
        message.put("sessionId", id);
        message.put("type", type);
        if (code != null) message.put("code", code);
        if (text != null) message.put("text", text);
        notifyListeners("voiceRecognition", message, false);
    }

    static boolean arabicModelInstalled(List<String> languages) {
        if (languages == null) return false;
        for (String language : languages) {
            if (language == null) continue;
            String tag = language.replace('_', '-');
            if (LOCALE.equalsIgnoreCase(tag) || "ar".equalsIgnoreCase(tag)) return true;
        }
        return false;
    }

    static String shortCommand(List<String> candidates) {
        if (candidates == null || candidates.isEmpty() || candidates.get(0) == null) return null;
        String command = candidates.get(0).trim();
        return command.isEmpty() || command.length() > 60 ? null : command;
    }

    static String browserError(int error) {
        return switch (error) {
            case SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> "not-allowed";
            case SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED,
                SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE -> "language-not-supported";
            case SpeechRecognizer.ERROR_NO_MATCH, SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> "no-speech";
            case SpeechRecognizer.ERROR_NETWORK, SpeechRecognizer.ERROR_NETWORK_TIMEOUT,
                SpeechRecognizer.ERROR_CANNOT_CHECK_SUPPORT -> "service-not-allowed";
            case SpeechRecognizer.ERROR_CLIENT -> "aborted";
            default -> "audio-capture";
        };
    }

    private final class Session implements RecognitionListener {
        final String id;
        SpeechRecognizer recognizer;
        Runnable deadline;
        boolean waitingForPermission;

        Session(String id) { this.id = id; }

        @Override
        public void onReadyForSpeech(Bundle params) {
            if (current == this && foreground) emit(id, "listening", null, null);
        }

        @Override
        public void onError(int error) {
            finish(this, browserError(error), null);
        }

        @Override
        public void onResults(Bundle results) {
            String command = results == null ? null
                : shortCommand(results.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION));
            finish(this, command == null ? "no-speech" : null, command);
        }

        @Override public void onBeginningOfSpeech() {}
        @Override
        public void onEndOfSpeech() {
            if (current == this && foreground) emit(id, "processing", null, null);
        }
        @Override public void onRmsChanged(float rmsdB) {}
        @Override public void onBufferReceived(byte[] buffer) {}
        @Override public void onPartialResults(Bundle partialResults) {}
        @Override public void onEvent(int eventType, Bundle params) {}
    }
}
