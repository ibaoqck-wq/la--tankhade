package sa.latenkhade.awareness;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public final class MainActivity extends BridgeActivity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(LatenkhadeBridge.class);
        super.onCreate(savedInstanceState);
    }
}
