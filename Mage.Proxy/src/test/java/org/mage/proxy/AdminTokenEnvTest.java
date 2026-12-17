package org.mage.proxy;

import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

class AdminTokenEnvTest {

    @Test
    void flagWinsOverEnv() {
        Config config = Config.parse(new String[]{"--adminToken", "flag-token"});
        assertEquals("flag-token", config.getAdminToken("env-token"));
    }

    @Test
    void envUsedWhenFlagAbsent() {
        Config config = Config.parse(new String[0]);
        assertEquals("env-token", config.getAdminToken("  env-token "));
        assertTrue(Main.adminStatusEnabled(Config.parse(new String[]{"--adminToken", "flag-token"})));
    }

    @Test
    void emptyWhenNeitherIsSet() {
        Config config = Config.parse(new String[0]);
        assertEquals("", config.getAdminToken(null));
        assertEquals("", config.getAdminToken("   "));
    }
}
