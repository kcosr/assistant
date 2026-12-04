package com.assistant.mobile.voice;

import org.junit.Test;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

public final class AssistantVoiceSessionSocketProtocolTest {
    @Test
    public void liveVoiceReplySkipsNativePlaybackAndAutoListen() {
        assertNull(AssistantVoiceSessionSocketProtocol.parsePlaybackMessage(
            "{\"type\":\"transcript_event\",\"event\":{"
                + "\"eventId\":\"event-1\",\"sessionId\":\"thread-1\","
                + "\"requestId\":\"request-1\",\"responseId\":\"response-1\","
                + "\"chatEventType\":\"assistant_done\",\"payload\":{"
                + "\"phase\":\"final_answer\",\"text\":\"Spoken by Live\","
                + "\"turnSource\":\"live_voice\"}}}"
        ));
        AssistantVoiceTurnSettledEvent settled = AssistantVoiceTurnSettledEvent.parse(
            "{\"type\":\"turn_settled\",\"sessionId\":\"thread-1\","
                + "\"requestId\":\"request-1\",\"responseId\":\"response-1\","
                + "\"status\":\"completed\",\"hasSpeakableOutput\":false,"
                + "\"turnOriginId\":\"this-device\",\"turnSource\":\"live_voice\"}"
        );
        assertNotNull(settled);
        assertFalse(AssistantVoiceInteractionRules.shouldAutoListenForSettledTurn(
            true, true, "this-device", settled, false, false
        ));
    }

    @Test
    public void buildHelloMessageIncludesSelectedSessionSubscription() {
        String payload = AssistantVoiceSessionSocketProtocol.buildHelloMessage(
            java.util.Collections.singletonList("session-123"),
            AssistantVoiceConfig.AUDIO_MODE_TOOL
        );

        assertTrue(payload.contains("\"type\":\"hello\""));
        assertTrue(payload.contains("\"protocolVersion\":5"));
        assertTrue(payload.contains("\"subscriptions\":[{\"sessionId\":\"session-123\""));
        assertTrue(payload.contains("\"serverMessageTypes\":[\"transcript_event\"]"));
        assertTrue(payload.contains("\"chatEventTypes\":[\"tool_call\"]"));
        assertTrue(payload.contains(
            "\"toolNames\":[\"voice_speak\",\"voice_ask\",\"interaction_end\"]"
        ));
    }

    @Test
    public void buildSubscribeMessageIncludesVoiceMask() {
        String payload = AssistantVoiceSessionSocketProtocol.buildSubscribeMessage(
            "session-123",
            AssistantVoiceConfig.AUDIO_MODE_RESPONSE
        );

        assertTrue(payload.contains("\"type\":\"subscribe\""));
        assertTrue(payload.contains("\"sessionId\":\"session-123\""));
        assertTrue(payload.contains("\"serverMessageTypes\":[\"transcript_event\",\"turn_settled\"]"));
        assertTrue(payload.contains("\"chatEventTypes\":[\"turn_start\",\"tool_call\",\"assistant_done\"]"));
        assertTrue(payload.contains("\"toolNames\":[\"voice_ask\",\"interaction_end\"]"));
        assertTrue(payload.contains("\"messagePhases\":[\"final_answer\"]"));
    }

    @Test
    public void buildManualSubscribeMessageIncludesVoiceToolsAndFinalResponses() {
        String payload = AssistantVoiceSessionSocketProtocol.buildSubscribeMessage(
            "session-123",
            AssistantVoiceConfig.AUDIO_MODE_MANUAL
        );

        assertTrue(payload.contains("\"type\":\"subscribe\""));
        assertTrue(payload.contains("\"sessionId\":\"session-123\""));
        assertTrue(payload.contains("\"serverMessageTypes\":[\"transcript_event\",\"turn_settled\"]"));
        assertTrue(payload.contains("\"chatEventTypes\":[\"turn_start\",\"tool_call\",\"assistant_done\"]"));
        assertTrue(payload.contains(
            "\"toolNames\":[\"voice_speak\",\"voice_ask\",\"interaction_end\"]"
        ));
        assertTrue(payload.contains("\"messagePhases\":[\"final_answer\"]"));
    }

    @Test
    public void buildUnsubscribeMessageIncludesSessionId() {
        String payload = AssistantVoiceSessionSocketProtocol.buildUnsubscribeMessage("session-123");

        assertTrue(payload.contains("\"type\":\"unsubscribe\""));
        assertTrue(payload.contains("\"sessionId\":\"session-123\""));
    }

    @Test
    public void parsePlaybackMessageReturnsVoicePromptForMatchingSession() {
        String message = "{"
            + "\"type\":\"transcript_event\","
            + "\"event\":{"
            + "\"eventId\":\"event-1\","
            + "\"sessionId\":\"session-123\","
            + "\"requestId\":\"request-1\","
            + "\"chatEventType\":\"tool_call\","
            + "\"payload\":{"
            + "\"toolName\":\"voice_speak\","
            + "\"toolCallId\":\"call-1\","
            + "\"args\":{\"text\":\"Hello from realtime\"}"
            + "}"
            + "}"
            + "}";
        AssistantVoicePromptEvent prompt = AssistantVoiceSessionSocketProtocol.parsePlaybackMessage(
            message
        );

        assertNotNull(prompt);
        assertTrue("event-1".equals(prompt.eventId));
        assertTrue("session-123".equals(prompt.sessionId));
        assertTrue("request-1".equals(prompt.requestId));
        assertTrue("call-1".equals(prompt.toolCallId));
        assertTrue("voice_speak".equals(prompt.toolName));
        assertTrue("Hello from realtime".equals(prompt.text));
    }

    @Test
    public void parsePlaybackMessageReturnsPromptForAnySession() {
        String message = "{"
            + "\"type\":\"transcript_event\","
            + "\"event\":{"
            + "\"eventId\":\"event-3\","
            + "\"sessionId\":\"session-other\","
            + "\"chatEventType\":\"tool_call\","
            + "\"payload\":{"
            + "\"toolName\":\"voice_speak\","
            + "\"toolCallId\":\"call-3\","
            + "\"args\":{\"text\":\"Other session\"}"
            + "}"
            + "}"
            + "}";
        AssistantVoicePromptEvent prompt = AssistantVoiceSessionSocketProtocol.parsePlaybackMessage(
            message
        );

        assertNotNull(prompt);
        assertTrue("session-other".equals(prompt.sessionId));
    }

    @Test
    public void parsePlaybackMessageReturnsAssistantResponseForMatchingSession() {
        String message = "{"
            + "\"type\":\"transcript_event\","
            + "\"event\":{"
            + "\"eventId\":\"event-2\","
            + "\"responseId\":\"response-2\","
            + "\"sessionId\":\"session-123\","
            + "\"requestId\":\"request-2\","
            + "\"chatEventType\":\"assistant_done\","
            + "\"payload\":{"
            + "\"phase\":\"final_answer\","
            + "\"text\":\"Final response text\","
            + "\"turnOriginId\":\"android-process-1\""
            + "}"
            + "}"
            + "}";

        AssistantVoicePromptEvent prompt = AssistantVoiceSessionSocketProtocol.parsePlaybackMessage(
            message
        );

        assertNotNull(prompt);
        assertTrue("assistant_response".equals(prompt.toolName));
        assertTrue("Final response text".equals(prompt.text));
        assertTrue("response-2".equals(prompt.toolCallId));
        assertTrue("request-2".equals(prompt.requestId));
        assertTrue("android-process-1".equals(prompt.turnOriginId));
    }

    @Test
    public void parsePlaybackMessageReturnsInteractionEndControl() {
        String message = "{"
            + "\"type\":\"transcript_event\","
            + "\"event\":{"
            + "\"eventId\":\"event-end\","
            + "\"sessionId\":\"session-123\","
            + "\"requestId\":\"request-end\","
            + "\"chatEventType\":\"tool_call\","
            + "\"payload\":{"
            + "\"toolName\":\"interaction_end\","
            + "\"toolCallId\":\"call-end\","
            + "\"args\":{\"reason\":\"done\"}"
            + "}"
            + "}"
            + "}";

        AssistantVoicePromptEvent prompt = AssistantVoiceSessionSocketProtocol.parsePlaybackMessage(
            message
        );

        assertNotNull(prompt);
        assertTrue(prompt.isInteractionEnd());
        assertTrue("request-end".equals(prompt.requestId));
        assertTrue("call-end".equals(prompt.toolCallId));
    }

    @Test
    public void parsePlaybackMessageReturnsTurnStartControl() {
        String message = "{"
            + "\"type\":\"transcript_event\","
            + "\"event\":{"
            + "\"eventId\":\"event-start\","
            + "\"sessionId\":\"session-123\","
            + "\"requestId\":\"request-start\","
            + "\"chatEventType\":\"turn_start\","
            + "\"payload\":{\"trigger\":\"user\"}"
            + "}"
            + "}";

        AssistantVoicePromptEvent prompt = AssistantVoiceSessionSocketProtocol.parsePlaybackMessage(
            message
        );

        assertNotNull(prompt);
        assertTrue(prompt.isTurnStart());
        assertTrue("request-start".equals(prompt.requestId));
    }
}
