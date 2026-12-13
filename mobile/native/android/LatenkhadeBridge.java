package sa.latenkhade.awareness;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import android.os.SystemClock;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.net.URI;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.List;

@CapacitorPlugin(name = "LatenkhadeBridge")
public final class LatenkhadeBridge extends Plugin {
    private static final List<String> APPROVED = Arrays.asList(
        /* approved external URLs inserted by prepare-native */
    );
    private static final String WHATSAPP = "https://wa.me/966118136644";
    private static final String WHATSAPP_PREFIX = "تحقق من الموقع التالي: ";
    private static final int MAX_SHARE_CHARACTERS = 32768;
    private static final long SHARE_LIFETIME_MS = 120000;
    private String pendingShare;
    private long receivedAt;

    @Override
    public Boolean shouldOverrideLoad(Uri url) {
        // Same document navigation remains available. No external navigation or intents are automatic.
        return !"https".equals(url.getScheme())
            || !"localhost".equals(url.getHost())
            || url.getEncodedUserInfo() != null
            || url.getPort() != -1;
    }

    @Override
    protected synchronized void handleOnNewIntent(Intent intent) {
        if (intent == null || !Intent.ACTION_SEND.equals(intent.getAction())) return;
        String shared = "";
        try {
            if ("text/plain".equals(intent.getType()) && !intent.hasExtra(Intent.EXTRA_STREAM)
                && intent.getData() == null && (intent.getClipData() == null || intent.getClipData().getItemCount() == 1)) {
                CharSequence text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT);
                if (text != null && text.length() <= MAX_SHARE_CHARACTERS) shared = text.toString();
            }
            intent.removeExtra(Intent.EXTRA_TEXT);
            intent.setClipData(null);
        } catch (RuntimeException ignored) {
            // Malformed app-to-app IPC should fail closed without logging user data.
            shared = "";
        }
        pendingShare = shared;
        receivedAt = SystemClock.elapsedRealtime();
        bridge.triggerJSEvent("latenkhadeShareReady", "document");
    }

    @PluginMethod
    public synchronized void takeSharedText(PluginCall call) {
        JSObject response = new JSObject();
        if (pendingShare != null && SystemClock.elapsedRealtime() - receivedAt < SHARE_LIFETIME_MS) {
            response.put("text", pendingShare);
        }
        pendingShare = null;
        call.resolve(response);
    }

    @PluginMethod
    public void openExternal(PluginCall call) {
        String value = call.getString("url", "");
        if (!permitsExternal(value)) {
            call.reject("External URL not approved");
            return;
        }
        getActivity().runOnUiThread(() -> {
            try {
                getActivity().startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(value))
                    .addCategory(Intent.CATEGORY_BROWSABLE));
                call.resolve();
            } catch (ActivityNotFoundException | SecurityException ignored) {
                call.reject("External handler unavailable");
            }
        });
    }

    static boolean permitsExternal(String value) {
        if (APPROVED.contains(value)) return true;
        String prefix = WHATSAPP + "?text=";
        if (!value.startsWith(prefix) || value.length() > 2048 || value.indexOf('&') >= 0 || value.indexOf('#') >= 0) return false;
        try {
            String message = URLDecoder.decode(value.substring(prefix.length()), StandardCharsets.UTF_8.name());
            if (!message.startsWith(WHATSAPP_PREFIX)) return false;
            URI origin = URI.create(message.substring(WHATSAPP_PREFIX.length()));
            return ("https".equals(origin.getScheme()) || "http".equals(origin.getScheme()))
                && origin.getHost() != null && origin.getUserInfo() == null
                && "".equals(origin.getRawPath()) && origin.getRawQuery() == null && origin.getRawFragment() == null;
        } catch (Exception ignored) {
            return false;
        }
    }
}
