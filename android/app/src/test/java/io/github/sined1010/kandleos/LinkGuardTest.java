package io.github.sined1010.kandleos;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

/** A tapped link must never open what another app hands out at the app's own origin (it could read the keys). */
public class LinkGuardTest {
    @Test
    public void foreignContentAtOwnOriginIsBlocked() {
        assertTrue(KandleNativePlugin.foreignContent("/_capacitor_content_/com.evil.provider/x.html"));
        assertTrue(KandleNativePlugin.foreignContent("/_capacitor_file_/storage/emulated/0/x.html"));
    }

    @Test
    public void theAppItselfStillLoads() {
        assertFalse(KandleNativePlugin.foreignContent("/"));
        assertFalse(KandleNativePlugin.foreignContent("/index.html"));
        assertFalse(KandleNativePlugin.foreignContent(null));
    }
}
