package com.assistant.mobile.voice;

import org.json.JSONObject;
import org.junit.Test;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;

public final class AssistantVoiceRealtimeClientTest {
    @Test
    public void createSessionBodyIncludesPreferredVoiceThread() throws Exception {
        JSONObject body = AssistantVoiceRealtimeClient.buildCreateSessionBody(
            "conversation-1", "lists-1", " thread-1 "
        );

        assertEquals("conversation-1", body.getString("conversationId"));
        assertEquals("lists-1", body.getString("listsInstanceId"));
        assertEquals("thread-1", body.getString("delegationSessionId"));
    }

    @Test
    public void createSessionBodyOmitsClearedVoiceThread() throws Exception {
        JSONObject body = AssistantVoiceRealtimeClient.buildCreateSessionBody(null, null, "");

        assertFalse(body.has("delegationSessionId"));
    }
}
