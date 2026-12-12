package io.github.sined1010.kandleos;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

/** The background check asks the PC only with the two read-only job ops (linkHandler.ts UNCOUNTED). */
public class AnalysisWorkerTest {
    @Test
    public void knowsOnlyTheJobOps() {
        assertTrue(AnalysisWorker.knownOp("agents.job"));
        assertTrue(AnalysisWorker.knownOp("analysis.job"));
        assertFalse(AnalysisWorker.knownOp("sync"));
        assertFalse(AnalysisWorker.knownOp(null));
    }
}
