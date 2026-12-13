package sa.latenkhade.awareness;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import org.junit.Test;

public class ExternalPolicyTest {
    private static String sendDomain(String origin) {
        return "https://wa.me/966118136644?text=" +
            URLEncoder.encode("تحقق من الموقع التالي: " + origin, StandardCharsets.UTF_8);
    }

    @Test
    public void allowsOnlyCuratedDestinationsAndExplicitOriginSharing() {
        assertTrue(LatenkhadeBridge.permitsExternal("https://www.cst.gov.sa/services/330330-Service"));
        assertTrue(LatenkhadeBridge.permitsExternal(sendDomain("https://xn--bcher-kva.example")));
        assertTrue(LatenkhadeBridge.permitsExternal(sendDomain("http://example.test:8000")));
        assertFalse(LatenkhadeBridge.permitsExternal("https://www.cst.gov.sa/services/unreviewed"));
        assertFalse(LatenkhadeBridge.permitsExternal("https://www.cst.gov.sa.fake.example/"));
        assertFalse(LatenkhadeBridge.permitsExternal("https://example.test/?text=private"));
        assertFalse(LatenkhadeBridge.permitsExternal(sendDomain("https://example.test/private")));
        assertFalse(LatenkhadeBridge.permitsExternal(sendDomain("https://example.test?account=private")));
        assertFalse(LatenkhadeBridge.permitsExternal(sendDomain("https://example.test#private")));
        assertFalse(LatenkhadeBridge.permitsExternal(sendDomain("https://user:pass@example.test")));
        assertFalse(LatenkhadeBridge.permitsExternal(sendDomain("javascript:alert(0)")));
        assertFalse(LatenkhadeBridge.permitsExternal(sendDomain("https://example.test") + "&other=data"));
    }
}
