package sa.latenkhade.awareness;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import android.speech.SpeechRecognizer;
import java.util.List;
import org.junit.Test;

public class VoiceRecognitionPolicyTest {
    @Test
    public void acceptsOnlySaudiArabicAndGenericArabicOfflineModels() {
        assertTrue(LatenkhadeVoice.arabicModelInstalled(List.of("en-US", "ar-SA")));
        assertTrue(LatenkhadeVoice.arabicModelInstalled(List.of("AR_sa")));
        assertTrue(LatenkhadeVoice.arabicModelInstalled(List.of("ar")));
        assertFalse(LatenkhadeVoice.arabicModelInstalled(List.of("en-US", "ar-EG")));
        assertFalse(LatenkhadeVoice.arabicModelInstalled(List.of()));
    }

    @Test
    public void limitsResultsToOneShortCommand() {
        assertEquals("افحص الرابط", LatenkhadeVoice.shortCommand(List.of(" افحص الرابط ", "ساعدني")));
        assertNull(LatenkhadeVoice.shortCommand(List.of(" ")));
        assertNull(LatenkhadeVoice.shortCommand(List.of("ط".repeat(61))));
    }

    @Test
    public void mapsPermissionLocaleAndNetworkFailuresWithoutACloudRetry() {
        assertEquals("not-allowed", LatenkhadeVoice.browserError(SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS));
        assertEquals("language-not-supported", LatenkhadeVoice.browserError(SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE));
        assertEquals("service-not-allowed", LatenkhadeVoice.browserError(SpeechRecognizer.ERROR_NETWORK));
        assertEquals("no-speech", LatenkhadeVoice.browserError(SpeechRecognizer.ERROR_SPEECH_TIMEOUT));
    }
}
