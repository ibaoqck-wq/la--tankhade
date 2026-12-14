package sa.latenkhade.awareness;

import android.Manifest;
import android.os.Bundle;
import android.webkit.PermissionRequest;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.core.splashscreen.SplashScreen;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebChromeClient;
import java.util.function.Consumer;

public final class MainActivity extends BridgeActivity {
    private Consumer<Boolean> microphonePermissionResult;
    private final ActivityResultLauncher<String> microphonePermission = registerForActivityResult(
        new ActivityResultContracts.RequestPermission(),
        granted -> {
            Consumer<Boolean> callback = microphonePermissionResult;
            microphonePermissionResult = null;
            if (callback != null) callback.accept(granted);
        }
    );

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        SplashScreen.installSplashScreen(this);
        registerPlugin(LatenkhadeBridge.class);
        registerPlugin(LatenkhadeVoice.class);
        super.onCreate(savedInstanceState);
        if (getBridge() != null) {
            getBridge().getWebView().getSettings().setJavaScriptCanOpenWindowsAutomatically(false);
            getBridge().getWebView().setWebChromeClient(new BridgeWebChromeClient(getBridge()) {
                @Override
                public void onPermissionRequest(PermissionRequest request) {
                    // Microphone permission serves the explicit on-device recognizer, not WebView capture.
                    request.deny();
                }
            });
        }
    }

    boolean requestVoiceMicrophone(Consumer<Boolean> callback) {
        if (microphonePermissionResult != null) return false;
        microphonePermissionResult = callback;
        try {
            microphonePermission.launch(Manifest.permission.RECORD_AUDIO);
            return true;
        } catch (IllegalStateException ignored) {
            microphonePermissionResult = null;
            return false;
        }
    }
}
