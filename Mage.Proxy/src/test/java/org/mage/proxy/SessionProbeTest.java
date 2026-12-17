package org.mage.proxy;

import mage.remote.SessionImpl;
import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertEquals;

/**
 * The probe is the gate in front of a relink. Relinking on a false alarm kicks the healthy session
 * out, leaves one more dead session on the server and freezes the game thread, so a probe that
 * cannot ask must never be read as a dead link - and an answer that is merely not known yet must
 * not be read as one either.
 */
class SessionProbeTest {

    /** A session the server does not know: the one answer that really means "not alive". */
    static final class UnknownSession extends SessionImpl {
        private final String id;

        UnknownSession(String sessionId) {
            super(null);
            this.id = sessionId;
        }

        @Override
        public String getSessionId() {
            return id;
        }
    }

    /** A session whose ping cannot even be built: {@code getSessionId} is what the probe asks first. */
    static final class BrokenSession extends SessionImpl {
        BrokenSession() {
            super(null);
        }

        @Override
        public String getSessionId() {
            throw new IllegalStateException("reflection/transport broken");
        }
    }

    @Test
    void aSessionTheServerDoesNotKnowIsReportedAsNotAnswering() {
        // SessionImpl(null) has no server behind it, so the ping is a definitive "no"
        assertEquals(SessionProbe.Answer.NO_ANSWER, SessionProbe.probe(new UnknownSession(""), 2000));
    }

    @Test
    void aServerThatDoesNotAnswerInTimeIsReportedAsNotAnswering() {
        assertEquals(SessionProbe.Answer.NO_ANSWER,
                SessionProbe.probe(new UnknownSession("3j001-4hoy2q-mul2ujtl-1-mul2vqic-m"), 2000));
    }

    /**
     * Fail-safe rule: a probe that cannot ask - here the call into the session
     * throws - is UNKNOWN, never a lost link. The other unaskable paths (broken reflection, a pool
     * that rejected the task, an interrupted wait) map to the same value in the probe.
     */
    @Test
    void aProbeThatCannotAskIsUnknownNotALostLink() {
        assertEquals(SessionProbe.Answer.UNKNOWN, SessionProbe.probe(new BrokenSession(), 2000));
    }
}
