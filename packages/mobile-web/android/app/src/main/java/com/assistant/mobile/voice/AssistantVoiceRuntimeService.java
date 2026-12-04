package com.assistant.mobile.voice;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.util.Base64;
import android.util.Log;
import android.view.KeyEvent;

import androidx.core.app.NotificationCompat;
import androidx.media.app.NotificationCompat.MediaStyle;

import com.assistant.mobile.MainActivity;
import com.assistant.mobile.R;

import org.json.JSONObject;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.io.IOException;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import okhttp3.WebSocket;
import okhttp3.WebSocketListener;

public final class AssistantVoiceRuntimeService extends Service {
    static final class AssistantResponseAdmission {
        final boolean admitted;
        final boolean suppressAutoListen;

        AssistantResponseAdmission(boolean admitted, boolean suppressAutoListen) {
            this.admitted = admitted;
            this.suppressAutoListen = suppressAutoListen;
        }
    }

    private static final String TAG = "AssistantVoiceRuntime";
    public static final String STATE_DISABLED = "disabled";
    public static final String STATE_CONNECTING = "connecting";
    public static final String STATE_IDLE = "idle";
    public static final String STATE_SPEAKING = "speaking";
    public static final String STATE_LISTENING = "listening";
    public static final String STATE_ERROR = "error";

    static final String ACTION_APPLY_CONFIG = "com.assistant.mobile.voice.APPLY_CONFIG";
    static final String EXTRA_SPEECH_CREDENTIAL_CHANGED = "speechCredentialChanged";
    static final String ACTION_STOP_SERVICE = "com.assistant.mobile.voice.STOP_SERVICE";
    static final String ACTION_STOP_CURRENT_INTERACTION = "com.assistant.mobile.voice.STOP_CURRENT_INTERACTION";
    static final String ACTION_SKIP_CURRENT_PLAYBACK = "com.assistant.mobile.voice.SKIP_CURRENT_PLAYBACK";
    static final String ACTION_START_MANUAL_LISTEN = "com.assistant.mobile.voice.START_MANUAL_LISTEN";
    static final String ACTION_RETARGET_ACTIVE_RECOGNITION =
        "com.assistant.mobile.voice.RETARGET_ACTIVE_RECOGNITION";
    static final String ACTION_TOGGLE_AUTO_LISTEN = "com.assistant.mobile.voice.TOGGLE_AUTO_LISTEN";
    static final String ACTION_TOGGLE_AUDIO_MODE = "com.assistant.mobile.voice.TOGGLE_AUDIO_MODE";
    static final String ACTION_PLAY_TEXT = "com.assistant.mobile.voice.PLAY_TEXT";
    static final String ACTION_NOTIFICATION_SPEAKER = "com.assistant.mobile.voice.NOTIFICATION_SPEAKER";
    static final String ACTION_NOTIFICATION_MIC = "com.assistant.mobile.voice.NOTIFICATION_MIC";
    static final String ACTION_NOTIFICATION_DISMISS = "com.assistant.mobile.voice.NOTIFICATION_DISMISS";
    static final String ACTION_START_REALTIME = "com.assistant.mobile.voice.START_REALTIME";
    static final String ACTION_STOP_REALTIME = "com.assistant.mobile.voice.STOP_REALTIME";
    static final String ACTION_SET_REALTIME_MUTED = "com.assistant.mobile.voice.SET_REALTIME_MUTED";
    static final String EXTRA_REALTIME_MUTED = "realtimeMuted";
    public static final String STATE_REALTIME_CONNECTING = "realtime_connecting";
    public static final String STATE_REALTIME_ACTIVE = "realtime_active";
    static final String EXTRA_MANUAL_LISTEN_SESSION_ID = "manualListenSessionId";
    static final String EXTRA_PLAY_TEXT_SESSION_ID = "playTextSessionId";
    static final String EXTRA_PLAY_TEXT_TEXT = "playTextText";
    static final String EXTRA_PLAY_TEXT_TITLE = "playTextTitle";
    static final String EXTRA_PLAY_TEXT_SOURCE_EVENT_ID = "playTextSourceEventId";
    static final String EXTRA_NOTIFICATION_ID = "notificationId";
    static final String EXTRA_NOTIFICATION_KIND = "notificationKind";
    static final String EXTRA_NOTIFICATION_SOURCE = "notificationSource";
    static final String EXTRA_NOTIFICATION_TITLE = "notificationTitle";
    static final String EXTRA_NOTIFICATION_BODY = "notificationBody";
    static final String EXTRA_NOTIFICATION_SESSION_ID = "notificationSessionId";
    static final String EXTRA_NOTIFICATION_SESSION_TITLE = "notificationSessionTitle";
    static final String EXTRA_NOTIFICATION_VOICE_MODE = "notificationVoiceMode";
    static final String EXTRA_NOTIFICATION_TTS_TEXT = "notificationTtsText";
    static final String EXTRA_NOTIFICATION_SOURCE_EVENT_ID = "notificationSourceEventId";
    static final String EXTRA_NOTIFICATION_SESSION_ACTIVITY_SEQ = "notificationSessionActivitySeq";
    static final String EXTRA_NOTIFICATION_TURN_SOURCE = "notificationTurnSource";
    static final String EXTRA_NOTIFICATION_TURN_ORIGIN_ID = "notificationTurnOriginId";

    static final String BROADCAST_STATE_CHANGED = "com.assistant.mobile.voice.STATE_CHANGED";
    static final String BROADCAST_VOICE_SETTINGS_CHANGED =
        "com.assistant.mobile.voice.VOICE_SETTINGS_CHANGED";
    static final String BROADCAST_RUNTIME_ERROR = "com.assistant.mobile.voice.RUNTIME_ERROR";
    static final String BROADCAST_OPEN_SESSION = "com.assistant.mobile.voice.OPEN_SESSION";
    static final String EXTRA_STATE = "state";
    static final String EXTRA_MESSAGE = "message";
    static final String EXTRA_OPEN_SESSION_ID = "openSessionId";
    static final String EXTRA_OPEN_NOTIFICATION_TARGET = "openNotificationTarget";

    static final String LEGACY_NOTIFICATION_CHANNEL_ID = "assistant_voice_mode";
    static final String NOTIFICATION_CHANNEL_ID = "assistant_voice_runtime_controls";
    static final String DURABLE_NOTIFICATION_CHANNEL_ID = "assistant_session_notifications";
    static final int NOTIFICATION_CHANNEL_IMPORTANCE = NotificationManager.IMPORTANCE_DEFAULT;
    static final int DURABLE_NOTIFICATION_CHANNEL_IMPORTANCE = NotificationManager.IMPORTANCE_DEFAULT;
    static final int NOTIFICATION_PRIORITY = NotificationCompat.PRIORITY_DEFAULT;
    static final int NOTIFICATION_VISIBILITY = NotificationCompat.VISIBILITY_PUBLIC;
    static final int NOTIFICATION_LOCKSCREEN_VISIBILITY = Notification.VISIBILITY_PUBLIC;
    static final String NOTIFICATION_CATEGORY = NotificationCompat.CATEGORY_SERVICE;
    private static final int NOTIFICATION_ID = 4302;
    private static final long ASSISTANT_RECONNECT_DELAY_MS = 2000L;
    private static final int MAX_RECOGNITION_CUE_RETRIES = 2;
    private static final long RECOGNITION_CUE_RETRY_DELAY_MS = 90L;
    private static final long RECOGNITION_CUE_POST_ARMING_DELAY_MS = 120L;
    private static final long RECOGNITION_CUE_POST_STOP_DELAY_MS = 320L;
    private static final long RECOGNITION_FAILURE_RETRY_FALLBACK_DELAY_MS = 1400L;
    private static final long RECOGNITION_SUBMIT_TIMEOUT_MS = 15000L;
    private static final long PLAYBACK_DRAIN_TIMEOUT_MS = 2500L;
    private static final long PLAYBACK_DRAIN_TIMEOUT_MARGIN_MS = 1200L;
    private static final long MANUAL_PREEMPT_STOP_TIMEOUT_MS = 5000L;
    private static final int MAX_PENDING_QUEUE_ITEMS = 25;
    private static final int MAX_INTERACTION_END_REQUESTS = 64;
    private static final int DURABLE_NOTIFICATION_ID_OFFSET = 24000;
    private static final long MEDIA_SESSION_PLAYBACK_ACTIONS =
        PlaybackState.ACTION_PLAY
            | PlaybackState.ACTION_PLAY_PAUSE
            | PlaybackState.ACTION_PAUSE
            | PlaybackState.ACTION_STOP;
    private static final MediaType JSON = MediaType.get("application/json; charset=utf-8");
    private static final String RECOGNITION_ARMING_CUE_REQUEST_PREFIX = "__recognition_arming__:";
    private static final String RECOGNITION_COMPLETION_CUE_REQUEST_PREFIX =
        "__recognition_completion__:";
    private static final String RECOGNITION_FAILURE_RETRY_CUE_REQUEST_PREFIX =
        "__recognition_failure_retry__:";

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final ExecutorService networkExecutor = Executors.newSingleThreadExecutor();
    private final OkHttpClient httpClient = new OkHttpClient.Builder()
        .readTimeout(30, TimeUnit.SECONDS)
        .build();
    private final OkHttpClient assistantSocketClient = new OkHttpClient.Builder()
        .readTimeout(0, TimeUnit.MILLISECONDS)
        .pingInterval(20, TimeUnit.SECONDS)
        .retryOnConnectionFailure(true)
        .build();
    private AssistantVoicePcmPlayer player;
    private AssistantVoiceMicStreamer micStreamer;
    private AssistantVoiceAudioRouter audioRouter;
    private AssistantVoiceRealtimeClient realtimeClient;
    private PowerManager.WakeLock realtimeWakeLock;
    private MediaSession mediaSession;
    private String realtimeSessionId = "";
    private String realtimeConversationId = "";
    private boolean realtimeMuted = false;
    /** Monotonic controller generation; advanced on exclusive-owner transitions. */
    private long controllerGeneration = 1L;
    /** Generation stamped onto the currently admitted Thread media interaction. */
    private long activeMediaGeneration = 0L;
    /** Live exclusive owner: thread or realtime (realtime media lands in a later phase). */
    private String liveOwner = AssistantVoiceControllerPolicy.OWNER_THREAD;
    /** When true, automatic Thread queue admission is paused (Realtime live owner). */
    private boolean threadAdmissionPaused = false;

    private final Runnable reconnectRunnable = this::connectSpeechIfNeeded;
    private final Runnable assistantReconnectRunnable = this::connectAssistantSocketIfNeeded;

    private AssistantVoiceConfig config;
    private AssistantSpeechClient speechClient;
    private AssistantSpeechClient.Operation speechPlayback;
    private AssistantSpeechClient.Recognition recognition;
    private AssistantSpeechCapturePolicy capturePolicy;
    private String speechCredential = "";
    private boolean speechCredentialLoaded;
    private String speechSetupError = "";
    private String reportedSpeechSetupError = "";
    private long speechConnectionGeneration;
    private boolean recognitionCommitted;
    private Runnable captureTimeout;
    private WebSocket assistantSocket;
    private boolean speechReady = false;
    private boolean assistantSocketConnected = false;
    private final Set<String> assistantSubscribedSessionIds = new LinkedHashSet<>();
    private final AssistantVoiceRequestTracker interactionEndTracker =
        new AssistantVoiceRequestTracker(MAX_INTERACTION_END_REQUESTS);
    private final AssistantVoiceRequestTracker voiceAskTracker =
        new AssistantVoiceRequestTracker(MAX_INTERACTION_END_REQUESTS);
    private String runtimeState = STATE_DISABLED;

    // The session currently owning native playback/listen/submit. This is set
    // both for prompt-driven playback and for manual notification/foreground listen.
    private String activeVoiceSessionId = "";
    private String activePromptToolName = "";
    private AssistantVoiceQueueItem activeQueueItem = null;
    private final List<AssistantVoiceQueueItem> queuedVoiceItems = new ArrayList<>();
    private final Map<String, AssistantVoiceNotificationRecord> durableNotifications =
        new LinkedHashMap<>();
    private int durableNotificationMutationVersion = 0;
    private String activeTtsRequestId = "";
    private String pendingPlaybackDrainRequestId = "";
    private boolean pendingPlaybackDrainStartsListening = false;
    private String pendingPlaybackDrainTimeoutRequestId = "";
    private int activeTtsTextLength = 0;
    private int activeTtsAudioChunkCount = 0;
    private int activeTtsAudioBytes = 0;
    private int activeTtsSampleRate = 0;
    private String pendingManualPreemptStopRequestId = "";
    private AssistantVoiceQueueItem pendingManualPreemptQueueItem = null;
    private final Runnable manualPreemptStopTimeoutRunnable = () -> {
        if (pendingManualPreemptStopRequestId.isEmpty()) {
            return;
        }
        String requestId = pendingManualPreemptStopRequestId;
        Log.w(TAG, "manual notification preempt timeout requestId=" + safe(requestId));
        pendingManualPreemptStopRequestId = "";
        enqueuePendingManualPreemptQueueItem("manual_preempt_timeout:" + safe(requestId));
    };
    private String activeSttRequestId = "";
    private String microphoneRequestId = "";
    private String pendingRecognitionArmingCueRequestId = "";
    private String finishedSttRequestId = "";
    private String pendingRecognitionCompletionCueRequestId = "";
    private String pendingRecognitionCompletionCuePlaybackRequestId = "";
    private String pendingRecognitionCompletionPlaybackRequestId = "";
    private String pendingRecognitionFailureRetrySessionId = "";
    private String pendingRecognitionSubmitSessionId = "";
    private String stoppedRecognitionRequestId = "";
    private boolean pendingRecognitionCompletionCueSuccess = false;
    private boolean recognitionReadyCuePlayed = false;
    private boolean recognitionCompletionCuePlayed = false;
    private boolean watchedSessionRefreshInFlight = false;
    private boolean watchedSessionRefreshPending = false;
    private boolean destroyed = false;
    private final Runnable clearPendingRecognitionSubmitRunnable = () ->
        clearPendingRecognitionSubmit("timeout", true);
    private final Runnable playbackDrainTimeoutRunnable = this::handlePlaybackDrainTimeout;

    public static Intent applyConfigIntent(Context context, AssistantVoiceConfig config) {
        return applyConfigIntent(context, config, false);
    }

    static Intent applyConfigIntent(Context context, AssistantVoiceConfig config, boolean credentialChanged) {
        Intent intent = new Intent(context, AssistantVoiceRuntimeService.class);
        intent.setAction(ACTION_APPLY_CONFIG);
        intent.putExtra(EXTRA_SPEECH_CREDENTIAL_CHANGED, credentialChanged);
        return config.applyToIntent(intent);
    }

    public static Intent stopServiceIntent(Context context) {
        return new Intent(context, AssistantVoiceRuntimeService.class).setAction(ACTION_STOP_SERVICE);
    }

    public static Intent stopCurrentInteractionIntent(Context context) {
        return new Intent(context, AssistantVoiceRuntimeService.class)
            .setAction(ACTION_STOP_CURRENT_INTERACTION);
    }

    public static Intent skipCurrentPlaybackIntent(Context context) {
        return new Intent(context, AssistantVoiceRuntimeService.class)
            .setAction(ACTION_SKIP_CURRENT_PLAYBACK);
    }

    public static Intent startManualListenIntent(Context context, String sessionId) {
        return new Intent(context, AssistantVoiceRuntimeService.class)
            .setAction(ACTION_START_MANUAL_LISTEN)
            .putExtra(EXTRA_MANUAL_LISTEN_SESSION_ID, trim(sessionId));
    }

    public static Intent retargetActiveRecognitionIntent(Context context, String sessionId) {
        return new Intent(context, AssistantVoiceRuntimeService.class)
            .setAction(ACTION_RETARGET_ACTIVE_RECOGNITION)
            .putExtra(EXTRA_MANUAL_LISTEN_SESSION_ID, trim(sessionId));
    }

    public static Intent toggleAutoListenIntent(Context context) {
        return new Intent(context, AssistantVoiceRuntimeService.class)
            .setAction(ACTION_TOGGLE_AUTO_LISTEN);
    }

    public static Intent toggleAudioModeIntent(Context context) {
        return new Intent(context, AssistantVoiceRuntimeService.class)
            .setAction(ACTION_TOGGLE_AUDIO_MODE);
    }

    static Intent toggleAudioModeIntent(Context context, String audioMode) {
        return toggleAudioModeIntent(context)
            .putExtra(AssistantVoiceConfig.EXTRA_AUDIO_MODE, trim(audioMode));
    }

    public static Intent playTextIntent(
        Context context,
        String sessionId,
        String text,
        String title,
        String sourceEventId
    ) {
        return new Intent(context, AssistantVoiceRuntimeService.class)
            .setAction(ACTION_PLAY_TEXT)
            .putExtra(EXTRA_PLAY_TEXT_SESSION_ID, trim(sessionId))
            .putExtra(EXTRA_PLAY_TEXT_TEXT, trim(text))
            .putExtra(EXTRA_PLAY_TEXT_TITLE, trim(title))
            .putExtra(EXTRA_PLAY_TEXT_SOURCE_EVENT_ID, trim(sourceEventId));
    }

    static Intent notificationSpeakerIntent(
        Context context,
        AssistantVoiceNotificationRecord notification
    ) {
        return buildNotificationActionIntent(context, ACTION_NOTIFICATION_SPEAKER, notification);
    }

    static Intent notificationMicIntent(Context context, AssistantVoiceNotificationRecord notification) {
        return buildNotificationActionIntent(context, ACTION_NOTIFICATION_MIC, notification);
    }

    static Intent notificationDismissIntent(
        Context context,
        AssistantVoiceNotificationRecord notification
    ) {
        return buildNotificationActionIntent(context, ACTION_NOTIFICATION_DISMISS, notification);
    }

    private static Intent buildNotificationActionIntent(
        Context context,
        String action,
        AssistantVoiceNotificationRecord notification
    ) {
        Intent intent = new Intent(context, AssistantVoiceRuntimeService.class);
        intent.setAction(action);
        intent.putExtra(EXTRA_NOTIFICATION_ID, notification.id);
        intent.putExtra(EXTRA_NOTIFICATION_KIND, notification.kind);
        intent.putExtra(EXTRA_NOTIFICATION_SOURCE, notification.source);
        intent.putExtra(EXTRA_NOTIFICATION_TITLE, notification.title);
        intent.putExtra(EXTRA_NOTIFICATION_BODY, notification.body);
        intent.putExtra(EXTRA_NOTIFICATION_SESSION_ID, notification.sessionId);
        intent.putExtra(EXTRA_NOTIFICATION_SESSION_TITLE, notification.sessionTitle);
        intent.putExtra(EXTRA_NOTIFICATION_VOICE_MODE, notification.voiceMode);
        intent.putExtra(EXTRA_NOTIFICATION_TTS_TEXT, notification.ttsText);
        intent.putExtra(EXTRA_NOTIFICATION_SOURCE_EVENT_ID, notification.sourceEventId);
        intent.putExtra(EXTRA_NOTIFICATION_TURN_ORIGIN_ID, notification.turnOriginId);
        intent.putExtra(EXTRA_NOTIFICATION_TURN_SOURCE, notification.turnSource);
        if (notification.sessionActivitySeq != null) {
            intent.putExtra(EXTRA_NOTIFICATION_SESSION_ACTIVITY_SEQ, notification.sessionActivitySeq);
        }
        return intent;
    }

    @Override
    public void onCreate() {
        super.onCreate();
        audioRouter = new AssistantVoiceAudioRouter(this);
        micStreamer = new AssistantVoiceMicStreamer(this);
        micStreamer.setAudioRouter(audioRouter);
        player = new AssistantVoicePcmPlayer(this);
        player.setAudioRouter(audioRouter);
        realtimeClient = new AssistantVoiceRealtimeClient(this, httpClient);
        realtimeClient.setListener(new AssistantVoiceRealtimeClient.Listener() {
            @Override
            public void onConnecting(long ownerGeneration) {
                mainHandler.post(() -> {
                    if (!isRealtimeCallbackCurrent(ownerGeneration)) {
                        return;
                    }
                    updateState(STATE_REALTIME_CONNECTING, null);
                });
            }

            @Override
            public void onConnected(String sessionId, String conversationId, long ownerGeneration) {
                mainHandler.post(() -> {
                    if (!isRealtimeCallbackCurrent(ownerGeneration)) {
                        Log.d(
                            TAG,
                            "onConnected ignored stale generation="
                                + ownerGeneration
                                + " current="
                                + controllerGeneration
                        );
                        return;
                    }
                    realtimeSessionId = sessionId == null ? "" : sessionId;
                    realtimeConversationId = conversationId == null ? "" : conversationId;
                    if (!realtimeConversationId.isEmpty() && config != null) {
                        try {
                            JSONObject patch = new JSONObject();
                            patch.put("realtimeConversationId", realtimeConversationId);
                            config = config.withVoiceSettings(patch);
                            AssistantVoiceConfig.save(AssistantVoiceRuntimeService.this, config);
                        } catch (Exception ignored) {
                        }
                    }
                    // Arming cue on ready (connected), not at preempt.
                    if (player != null && config != null && config.recognitionCueEnabled) {
                        player.playRecognitionCue(
                            "__realtime_arming__:" + controllerGeneration,
                            AssistantVoicePcmPlayer.RecognitionCueType.ARMING
                        );
                    }
                    acquireRealtimeWakeLock();
                    updateState(STATE_REALTIME_ACTIVE, null);
                });
            }

            @Override
            public void onFailed(String message, long ownerGeneration) {
                mainHandler.post(() -> {
                    // Generation match only — never let a superseded call tear down a newer one.
                    if (!isRealtimeCallbackCurrent(ownerGeneration)) {
                        Log.d(
                            TAG,
                            "onFailed ignored stale generation="
                                + ownerGeneration
                                + " current="
                                + controllerGeneration
                        );
                        return;
                    }
                    releaseRealtimeWakeLock();
                    stopRealtimeOwner("realtime_failed", false);
                    updateState(STATE_ERROR, message);
                    emitRuntimeError(message == null ? "Realtime failed" : message);
                });
            }

            @Override
            public void onClosed(String reason, long ownerGeneration) {
                mainHandler.post(() -> {
                    // Generation match only. Intentional stop already advanced the generation and
                    // ran stopRealtimeOwner; late closes from that generation must not run again
                    // against a newer Realtime call.
                    if (!isRealtimeCallbackCurrent(ownerGeneration)) {
                        Log.d(
                            TAG,
                            "onClosed ignored stale generation="
                                + ownerGeneration
                                + " current="
                                + controllerGeneration
                                + " reason="
                                + safe(reason)
                        );
                        return;
                    }
                    releaseRealtimeWakeLock();
                    stopRealtimeOwner(
                        reason == null ? "realtime_closed" : reason,
                        isRealtimeCloseSuccessful(reason)
                    );
                    if (!STATE_ERROR.equals(runtimeState)) {
                        updateState(resolveInactiveState(), null);
                    }
                });
            }

            @Override
            public void onTranscript(String role, String text, boolean isFinal) {
                // Native authority owns speech; transcript events are available for future UI sheets.
                Log.d(TAG, "realtime transcript role=" + role + " final=" + isFinal + " len=" + (text == null ? 0 : text.length()));
            }

            @Override
            public void onTool(String name, String status, String detail) {
                Log.d(TAG, "realtime tool name=" + name + " status=" + status + " detail=" + safe(detail));
            }
        });
        config = AssistantVoiceConfig.load(this);
        micStreamer.setPreferredDeviceId(config.selectedMicDeviceId);
        player.setTtsGain(config.ttsGain);
        player.setRecognitionCueGain(config.recognitionCueGain);
        player.setStartupPreRollMs(config.startupPreRollMs);
        player.setListener(requestId -> mainHandler.post(() -> handlePlaybackDrained(requestId)));
        initializeMediaSession();
        createNotificationChannel();
        startInForeground();
        syncMediaSession();
        if (!config.isEnabled()) {
            updateState(STATE_DISABLED, null);
            return;
        }
        updateState(STATE_CONNECTING, null);
        connectSpeechIfNeeded();
        refreshWatchedSessionsAsync();
        connectAssistantSocketIfNeeded();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null) {
            return START_STICKY;
        }

        String action = intent.getAction();
        if (ACTION_STOP_SERVICE.equals(action)) {
            updateState(STATE_DISABLED, null);
            cancelAllDurableNotifications();
            stopSelf();
            return START_NOT_STICKY;
        }
        if (ACTION_STOP_CURRENT_INTERACTION.equals(action)) {
            recordVoiceEvent("service_action_stop_current_interaction", null);
            handleUserStopAndSuppressRequest("notification_stop");
            return START_STICKY;
        }
        if (ACTION_SKIP_CURRENT_PLAYBACK.equals(action)) {
            recordVoiceEvent("service_action_skip_current_playback", null);
            handleUserSkipRequest("notification_skip");
            return START_STICKY;
        }
        if (ACTION_START_MANUAL_LISTEN.equals(action)) {
            String sessionId = intent.getStringExtra(EXTRA_MANUAL_LISTEN_SESSION_ID);
            JSONObject details = AssistantVoiceEventLog.details();
            AssistantVoiceEventLog.put(details, "sessionId", safe(sessionId));
            recordVoiceEvent("service_action_start_manual_listen", details);
            handleUserStartRequest(sessionId, "notification_speak");
            return START_STICKY;
        }
        if (ACTION_RETARGET_ACTIVE_RECOGNITION.equals(action)) {
            String sessionId = intent.getStringExtra(EXTRA_MANUAL_LISTEN_SESSION_ID);
            JSONObject details = AssistantVoiceEventLog.details();
            AssistantVoiceEventLog.put(details, "sessionId", safe(sessionId));
            recordVoiceEvent("service_action_retarget_active_recognition", details);
            retargetActiveRecognition(sessionId);
            return START_STICKY;
        }
        if (ACTION_TOGGLE_AUTO_LISTEN.equals(action)) {
            applyConfig(config.withAutoListenEnabled(!config.autoListenEnabled));
            broadcastVoiceSettingsChanged();
            return START_STICKY;
        }
        if (ACTION_TOGGLE_AUDIO_MODE.equals(action)) {
            String currentMode = intent != null && intent.hasExtra(AssistantVoiceConfig.EXTRA_AUDIO_MODE)
                ? intent.getStringExtra(AssistantVoiceConfig.EXTRA_AUDIO_MODE)
                : config.audioMode;
            applyConfig(config.withAudioMode(nextNotificationAudioMode(currentMode)));
            broadcastVoiceSettingsChanged();
            return START_STICKY;
        }
        if (ACTION_PLAY_TEXT.equals(action)) {
            recordVoiceEvent("service_action_play_text", eventDetailsWithPlayText(intent));
            handlePlayTextAction(intent);
            return START_STICKY;
        }
        if (ACTION_NOTIFICATION_SPEAKER.equals(action)) {
            recordVoiceEvent("service_action_notification_play", eventDetailsWithNotification(intent));
            handleManualNotificationAction(intent, false);
            return START_STICKY;
        }
        if (ACTION_NOTIFICATION_MIC.equals(action)) {
            recordVoiceEvent("service_action_notification_speak", eventDetailsWithNotification(intent));
            handleManualNotificationAction(intent, true);
            return START_STICKY;
        }
        if (ACTION_NOTIFICATION_DISMISS.equals(action)) {
            recordVoiceEvent("service_action_notification_dismiss", eventDetailsWithNotification(intent));
            dismissDurableNotification(intent);
            return START_STICKY;
        }
        if (ACTION_APPLY_CONFIG.equals(action)) {
            AssistantVoiceConfig updated = AssistantVoiceConfig.fromIntent(intent, config);
            applyConfig(updated, intent.getBooleanExtra(EXTRA_SPEECH_CREDENTIAL_CHANGED, false));
            return START_STICKY;
        }
        if (ACTION_START_REALTIME.equals(action)) {
            startRealtimeCall("intent_start");
            return START_STICKY;
        }
        if (ACTION_STOP_REALTIME.equals(action)) {
            stopRealtimeCall("intent_stop");
            return START_STICKY;
        }
        if (ACTION_SET_REALTIME_MUTED.equals(action)) {
            boolean muted = intent != null && intent.getBooleanExtra(EXTRA_REALTIME_MUTED, false);
            if (isRealtimeActiveState(runtimeState)) {
                // Live duplex call: gate uplink audio only.
                setRealtimeMuted(muted);
            } else {
                // Idle Realtime mode: persist mute-on-start so the next call honors it.
                applyConfig(config.withRealtimeMuteOnStart(muted));
                realtimeMuted = muted;
                refreshNotification();
            }
            return START_STICKY;
        }

        return START_STICKY;
    }

    public static Intent startRealtimeIntent(Context context) {
        return new Intent(context, AssistantVoiceRuntimeService.class).setAction(ACTION_START_REALTIME);
    }

    public static Intent stopRealtimeIntent(Context context) {
        return new Intent(context, AssistantVoiceRuntimeService.class).setAction(ACTION_STOP_REALTIME);
    }

    public static Intent setRealtimeMutedIntent(Context context, boolean muted) {
        return new Intent(context, AssistantVoiceRuntimeService.class)
            .setAction(ACTION_SET_REALTIME_MUTED)
            .putExtra(EXTRA_REALTIME_MUTED, muted);
    }

    @Override
    public void onDestroy() {
        destroyed = true;
        mainHandler.removeCallbacksAndMessages(null);
        stopCurrentInteraction(false, "service_destroy");
        disconnectSpeech();
        disconnectAssistantSocket();
        releaseMediaSession();
        cancelAllDurableNotifications();
        player.release();
        if (micStreamer != null) {
            micStreamer.release();
        }
        if (realtimeClient != null) {
            realtimeClient.release();
            realtimeClient = null;
        }
        releaseRealtimeWakeLock();
        if (audioRouter != null) {
            audioRouter.shutdown();
        }
        networkExecutor.shutdownNow();
        httpClient.dispatcher().cancelAll();
        httpClient.dispatcher().executorService().shutdownNow();
        assistantSocketClient.dispatcher().cancelAll();
        assistantSocketClient.dispatcher().executorService().shutdownNow();
        updateState(STATE_DISABLED, null);
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    private void applyConfig(AssistantVoiceConfig updated) {
        applyConfig(updated, false);
    }

    private void applyConfig(AssistantVoiceConfig updated, boolean credentialChanged) {
        AssistantVoiceConfig previous = config;
        config = updated;
        AssistantVoiceConfig.save(this, updated);
        if (micStreamer != null) {
            micStreamer.setPreferredDeviceId(updated.selectedMicDeviceId);
        }
        player.setTtsGain(updated.ttsGain);
        player.setRecognitionCueGain(updated.recognitionCueGain);
        player.setStartupPreRollMs(updated.startupPreRollMs);

        boolean preferredSessionChanged =
            !previous.preferredVoiceSessionId.equals(updated.preferredVoiceSessionId);
        boolean selectedSessionChanged =
            !previous.selectedSessionId.equals(updated.selectedSessionId);
        boolean audioModeChanged = !previous.audioMode.equals(updated.audioMode);
        boolean runtimeModeChanged = !previous.voiceRuntimeMode.equals(updated.voiceRuntimeMode);
        boolean speechConfigChanged =
            !previous.speechServerBaseUrl.equals(updated.speechServerBaseUrl)
            || !previous.speechRecognitionModel.equals(updated.speechRecognitionModel)
            || !previous.speechSynthesisModel.equals(updated.speechSynthesisModel)
            || !previous.speechVoice.equals(updated.speechVoice);
        boolean assistantUrlChanged = !previous.assistantBaseUrl.equals(updated.assistantBaseUrl);
        boolean credentialBindingChanged = assistantUrlChanged
            || !previous.speechServerBaseUrl.equals(updated.speechServerBaseUrl);
        boolean speechCredentialChanged = false;
        if (credentialBindingChanged) {
            speechCredential = "";
            speechCredentialLoaded = false;
        } else if (credentialChanged) {
            String updatedCredential = readSpeechCredential();
            if (updatedCredential != null) {
                speechCredentialChanged = !speechCredential.equals(updatedCredential);
                speechCredential = updatedCredential;
                speechCredentialLoaded = true;
            } else {
                // A failed read must not turn a valid, loaded credential into a removal.
                emitRuntimeError("Speech token storage is unavailable");
            }
        }

        // Leaving Realtime preference (or an active Realtime owner) must fully stop the call —
        // owner fence alone leaves WebRTC/media live and the next mic press can race.
        if (
            AssistantVoiceControllerPolicy.shouldStopRealtimeForConfig(
                previous.voiceRuntimeMode,
                updated.voiceRuntimeMode,
                liveOwner
            )
            || (AssistantVoiceControllerPolicy.isRealtimeRuntimeMode(previous.voiceRuntimeMode)
                && !AssistantVoiceControllerPolicy.isRealtimeRuntimeMode(updated.voiceRuntimeMode)
                && isRealtimeActiveState(runtimeState))
        ) {
            stopRealtimeCall("config_runtime_mode");
        }

        // Thread mode must not keep a stale Realtime owner fence (blocks IDLE after sockets connect).
        if (!AssistantVoiceControllerPolicy.isRealtimeRuntimeMode(updated.voiceRuntimeMode)) {
            recoverStaleRealtimeOwnerIfNeeded("config_thread_mode");
        }

        if (!updated.isEnabled()) {
            clearQueuedVoiceItems();
            stopCurrentInteraction(false, "voice_mode_disabled");
            disconnectSpeech();
            disconnectAssistantSocket();
            syncMediaSession();
            updateState(STATE_DISABLED, null);
            return;
        }

        if (runtimeModeChanged) {
            Log.d(
                TAG,
                "applyConfig voiceRuntimeMode "
                    + safe(previous.voiceRuntimeMode)
                    + " -> "
                    + safe(updated.voiceRuntimeMode)
            );
        }

        boolean switchedToManualMode =
            updated.isManualMode()
                && !previous.isManualMode()
                && (previous.isToolMode() || previous.isResponseMode());
        if (switchedToManualMode) {
            if (!activeSttRequestId.isEmpty()) {
                Log.d(TAG, "applyConfig stopping active listening for manual mode transition");
                stopCurrentInteraction(false, "manual_mode_enabled");
            }
            clearQueuedVoiceItems();
        }

        startInForeground();
        syncMediaSession();

        if (speechConfigChanged || speechCredentialChanged || assistantUrlChanged) {
            // Fence admission before cleanup, so queued work cannot start on the old client.
            speechReady = false;
            speechSetupError = "";
            reportedSpeechSetupError = "";
            stopCurrentInteraction(false, "config_changed");
        }

        if (speechConfigChanged || speechCredentialChanged || assistantUrlChanged) {
            disconnectSpeech();
        }

        if (assistantUrlChanged) {
            disconnectAssistantSocket();
        } else if (audioModeChanged) {
            syncAssistantSessionSubscriptions(previous.watchedSessionIds, updated.watchedSessionIds, true);
        }

        if (!speechReady) {
            if (isThreadSpeechPreferred()) updateState(STATE_CONNECTING, null);
            connectSpeechIfNeeded();
        }

        if (!assistantSocketConnected) {
            updateState(STATE_CONNECTING, null);
            connectAssistantSocketIfNeeded();
            refreshWatchedSessionsAsync();
        } else if (preferredSessionChanged) {
            refreshNotification();
        } else if (selectedSessionChanged && hasActiveInteraction()) {
            refreshNotification();
        } else if (!hasActiveInteraction()) {
            updateState(resolveInactiveState(), null);
        }
    }

    private void initializeMediaSession() {
        mediaSession = new MediaSession(this, TAG + ":media_buttons");
        mediaSession.setFlags(
            MediaSession.FLAG_HANDLES_MEDIA_BUTTONS
                | MediaSession.FLAG_HANDLES_TRANSPORT_CONTROLS
        );
        mediaSession.setCallback(new MediaSession.Callback() {
            @Override
            public void onPlay() {
                Log.d(TAG, "MediaSession onPlay");
                mainHandler.post(() -> {
                    if (!config.mediaButtonsEnabled) {
                        Log.d(TAG, "MediaSession onPlay ignored: media buttons disabled");
                        return;
                    }
                    handleMediaButtonStart("media_session_play");
                });
            }

            @Override
            public void onPause() {
                Log.d(TAG, "MediaSession onPause");
                mainHandler.post(() -> handleMediaSessionStop());
            }

            @Override
            public void onStop() {
                Log.d(TAG, "MediaSession onStop");
                mainHandler.post(() -> handleMediaSessionStop());
            }

            @Override
            public boolean onMediaButtonEvent(Intent mediaButtonIntent) {
                Log.d(TAG, "MediaSession onMediaButtonEvent intent=" + mediaButtonIntent);
                if (!config.mediaButtonsEnabled) {
                    Log.d(TAG, "MediaSession media button ignored: media buttons disabled");
                    return false;
                }
                KeyEvent event =
                    mediaButtonIntent == null
                        ? null
                        : mediaButtonIntent.getParcelableExtra(Intent.EXTRA_KEY_EVENT);
                Log.d(TAG, "MediaSession media button event=" + describeKeyEvent(event));
                if (!shouldHandleMediaButtonKeyEvent(event)) {
                    Log.d(TAG, "MediaSession media button ignored: unsupported event");
                    return false;
                }
                mainHandler.post(() -> handleMediaButtonKeyCode(event.getKeyCode()));
                return true;
            }
        });
    }

    private void handleMediaButtonKeyCode(int keyCode) {
        boolean activeInteraction = hasActiveInteraction() || isRealtimeMediaInteractionActive();
        Log.d(
            TAG,
            "handleMediaButtonKeyCode keyCode="
                + KeyEvent.keyCodeToString(keyCode)
                + " runtimeState="
                + runtimeState
                + " runtimeMode="
                + (config == null ? "" : config.voiceRuntimeMode)
                + " hasActiveInteraction="
                + activeInteraction
        );
        switch (keyCode) {
            case KeyEvent.KEYCODE_MEDIA_PLAY:
            case KeyEvent.KEYCODE_MEDIA_PAUSE:
            case KeyEvent.KEYCODE_MEDIA_STOP:
            case KeyEvent.KEYCODE_HEADSETHOOK:
            case KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE:
                if (shouldToggleMediaButtonToStop(runtimeState, activeInteraction)) {
                    handleMediaSessionStop();
                } else {
                    handleMediaButtonStart("media_button");
                }
                return;
            default:
                return;
        }
    }

    private void handleMediaButtonStart(String reason) {
        if (config == null || !config.mediaButtonsEnabled) {
            Log.d(TAG, "handleMediaButtonStart ignored: media buttons disabled");
            return;
        }
        handleUserStartRequest("", reason);
    }

    private void handleMediaSessionStop() {
        if (config == null || !config.mediaButtonsEnabled) {
            Log.d(TAG, "handleMediaSessionStop ignored: media buttons disabled");
            return;
        }
        handleUserSkipRequest("media_button");
    }

    /**
     * Shared start entry for headset media buttons and the notification Speak action.
     * Realtime mode starts a Realtime call; Thread mode starts bounded STT listen.
     */
    private void handleUserStartRequest(String sessionId, String reason) {
        if (config == null || !config.isEnabled()) {
            Log.d(TAG, "handleUserStartRequest ignored: voice disabled reason=" + safe(reason));
            return;
        }
        if (shouldStartRealtimeFromMediaButton(config.voiceRuntimeMode)) {
            Log.d(TAG, "handleUserStartRequest realtime reason=" + safe(reason));
            startRealtimeCall(reason);
            return;
        }
        Log.d(TAG, "handleUserStartRequest thread reason=" + safe(reason));
        startManualListen(sessionId == null ? "" : sessionId);
    }

    private void handleUserSkipRequest(String reason) {
        handleUserInteractionControl(true, reason);
    }

    private void handleUserStopAndSuppressRequest(String reason) {
        handleUserInteractionControl(false, reason);
    }

    private void handleUserInteractionControl(boolean continueToRecognition, String reason) {
        Log.d(
            TAG,
            "handleUserInteractionControl reason="
                + safe(reason)
                + " continueToRecognition="
                + continueToRecognition
                + " runtimeState="
                + runtimeState
                + " runtimeMode="
                + (config == null ? "" : config.voiceRuntimeMode)
                + " liveOwner="
                + liveOwner
                + " promptPlaybackActive="
                + isPromptPlaybackActive()
                + " activeSttRequestId="
                + !activeSttRequestId.isEmpty()
        );
        if (hasActiveRealtimeInteraction(runtimeState, liveOwner)) {
            stopRealtimeCall(reason);
            return;
        }
        stopCurrentInteraction(
            shouldContinueToRecognitionAfterInteractionControl(
                continueToRecognition,
                isPromptPlaybackActive()
            ),
            "manual_stop"
        );
    }

    static boolean shouldContinueToRecognitionAfterInteractionControl(
        boolean continueRequested,
        boolean promptPlaybackActive
    ) {
        return continueRequested && promptPlaybackActive;
    }

    private boolean isRealtimeMediaInteractionActive() {
        return hasActiveRealtimeInteraction(runtimeState, liveOwner);
    }

    static boolean shouldHandleMediaButtonKeyEvent(KeyEvent event) {
        return event != null
            && event.getAction() == KeyEvent.ACTION_DOWN
            && event.getRepeatCount() == 0;
    }

    static boolean isRealtimeRuntimeMode(String voiceRuntimeMode) {
        return AssistantVoiceConfig.RUNTIME_MODE_REALTIME.equals(trim(voiceRuntimeMode));
    }

    static boolean isRealtimeActiveState(String state) {
        String normalized = trim(state);
        return STATE_REALTIME_ACTIVE.equals(normalized)
            || STATE_REALTIME_CONNECTING.equals(normalized);
    }

    /**
     * Headset/media start uses Realtime when the user selected Realtime runtime mode.
     * Thread mode continues to start bounded STT listen.
     */
    static boolean shouldStartRealtimeFromMediaButton(String voiceRuntimeMode) {
        return isRealtimeRuntimeMode(voiceRuntimeMode);
    }

    /**
     * True while a Realtime call is connecting/active or ownership is still Realtime
     * (covers brief transition windows where state lags owner).
     */
    static boolean hasActiveRealtimeInteraction(String state, String liveOwner) {
        return isRealtimeActiveState(state)
            || AssistantVoiceControllerPolicy.OWNER_REALTIME.equals(trim(liveOwner));
    }

    /**
     * While a Realtime call is live, Thread socket handlers must not force IDLE/CONNECTING.
     * If {@code liveOwner} is stale REALTIME but UI is already a Thread state, allow recovery
     * so Thread mode is not stuck on "connecting" forever.
     */
    static boolean shouldAcceptStateUpdateWhileRealtimeOwner(
        boolean realtimeOwnerActive,
        String currentState,
        String nextState
    ) {
        if (!realtimeOwnerActive) {
            return true;
        }
        String next = trim(nextState);
        if (isRealtimeActiveState(next)
            || STATE_ERROR.equals(next)
            || STATE_DISABLED.equals(next)) {
            return true;
        }
        // Stale owner (not actually in a Realtime UI state): allow Thread recovery transitions.
        if (!isRealtimeActiveState(currentState)) {
            return true;
        }
        // Live Realtime call: reject Thread idle/connecting/speaking/listening stomps.
        return false;
    }

    /** @deprecated Prefer {@link #hasActiveRealtimeInteraction(String, String)}. */
    static boolean shouldStopRealtimeFromMediaButton(String state, String liveOwner) {
        return hasActiveRealtimeInteraction(state, liveOwner);
    }

    static boolean shouldStopForMediaButtonToggle(String state, boolean hasActiveInteraction) {
        // Callers should OR realtime activity into hasActiveInteraction; state checks cover
        // Thread listening/speaking and Realtime connecting/active when the flag lags.
        return hasActiveInteraction
            || STATE_LISTENING.equals(trim(state))
            || STATE_SPEAKING.equals(trim(state))
            || isRealtimeActiveState(state);
    }

    static boolean shouldToggleMediaButtonToStop(String state, boolean hasActiveInteraction) {
        return shouldStopForMediaButtonToggle(state, hasActiveInteraction);
    }

    static boolean shouldDrainQueueAfterStop(String reason) {
        String normalizedReason = trim(reason);
        return !"manual_notification_preempt".equals(normalizedReason)
            && !"voice_mode_disabled".equals(normalizedReason);
    }

    private static String describeKeyEvent(KeyEvent event) {
        if (event == null) {
            return "null";
        }
        return "action="
            + event.getAction()
            + ",keyCode="
            + KeyEvent.keyCodeToString(event.getKeyCode())
            + ",repeat="
            + event.getRepeatCount();
    }

    private void syncMediaSession() {
        if (mediaSession == null) {
            return;
        }
        boolean enabled = config.isEnabled() && config.mediaButtonsEnabled && !destroyed;
        int mediaPlaybackState = resolveMediaSessionPlaybackState(runtimeState);
        boolean playingForSpeed =
            STATE_SPEAKING.equals(runtimeState)
                || STATE_LISTENING.equals(runtimeState)
                || STATE_REALTIME_ACTIVE.equals(runtimeState);
        PlaybackState.Builder playbackState = new PlaybackState.Builder()
            .setActions(enabled ? MEDIA_SESSION_PLAYBACK_ACTIONS : 0L)
            .setState(
                mediaPlaybackState,
                PlaybackState.PLAYBACK_POSITION_UNKNOWN,
                playingForSpeed ? 1.0f : 0.0f
            );
        mediaSession.setPlaybackState(playbackState.build());
        mediaSession.setActive(enabled);
        Log.d(
            TAG,
            "syncMediaSession enabled="
                + enabled
                + " runtimeState="
                + runtimeState
                + " playbackState="
                + mediaPlaybackState
                + " hasActiveInteraction="
                + hasActiveInteraction()
        );
    }

    private void releaseMediaSession() {
        if (mediaSession == null) {
            return;
        }
        try {
            mediaSession.setActive(false);
            mediaSession.release();
        } catch (Exception ignored) {
        }
        mediaSession = null;
    }

    private void startInForeground() {
        Notification notification = buildNotification(runtimeState);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(
                NOTIFICATION_ID,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
                    | ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
            );
        } else {
            startForeground(NOTIFICATION_ID, notification);
        }
    }

    private Notification buildNotification(String state) {
        Intent launchIntent = new Intent(this, MainActivity.class)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent launchPendingIntent = PendingIntent.getActivity(
            this,
            0,
            launchIntent,
            PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT
        );
        PendingIntent stopInteractionPendingIntent = PendingIntent.getService(
            this,
            2,
            stopCurrentInteractionIntent(this),
            PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT
        );
        PendingIntent skipPlaybackPendingIntent = PendingIntent.getService(
            this,
            5,
            skipCurrentPlaybackIntent(this),
            PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT
        );

        // Realtime preference: Realtime chrome whether idle or in a call (not Thread speak/mode).
        // Exception: Thread SPEAKING/LISTENING (e.g. notification replay) still needs Stop chrome.
        boolean threadMediaActive =
            STATE_SPEAKING.equals(trim(state)) || STATE_LISTENING.equals(trim(state));
        if (isRealtimeRuntimeMode(config.voiceRuntimeMode)
            && !(threadMediaActive && !isRealtimeActiveState(state))) {
            boolean callActive = isRealtimeActiveState(state);
            boolean mutedForUi = callActive ? realtimeMuted : config.realtimeMuteOnStart;
            PendingIntent muteTogglePendingIntent = PendingIntent.getService(
                this,
                6,
                setRealtimeMutedIntent(this, !mutedForUi),
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT
            );
            if (callActive) {
                return buildRealtimeNotification(
                    this,
                    state,
                    launchPendingIntent,
                    muteTogglePendingIntent,
                    stopInteractionPendingIntent,
                    null,
                    true,
                    mutedForUi
                );
            }
            PendingIntent startCallPendingIntent = PendingIntent.getService(
                this,
                7,
                startRealtimeIntent(this),
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT
            );
            return buildRealtimeNotification(
                this,
                state,
                launchPendingIntent,
                muteTogglePendingIntent,
                null,
                startCallPendingIntent,
                false,
                mutedForUi
            );
        }

        String displayedAudioMode = resolveDisplayedNotificationAudioMode(config.audioMode);
        PendingIntent startListenPendingIntent = PendingIntent.getService(
            this,
            1,
            startManualListenIntent(this, null),
            PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT
        );
        PendingIntent toggleAudioModePendingIntent = PendingIntent.getService(
            this,
            3,
            toggleAudioModeIntent(this, displayedAudioMode),
            PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT
        );
        PendingIntent toggleAutoListenPendingIntent = PendingIntent.getService(
            this,
            4,
            toggleAutoListenIntent(this),
            PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT
        );

        boolean realtimeActive = isRealtimeMediaInteractionActive();
        boolean showSpeakAction = AssistantVoiceInteractionRules.shouldShowNotificationSpeakAction(
            config.allowsNotificationSpeak(),
            config.preferredVoiceSessionId,
            isPromptPlaybackActive(),
            !activeSttRequestId.isEmpty(),
            isRuntimeConnected(),
            isRealtimeRuntimeMode(config.voiceRuntimeMode),
            realtimeActive
        );
        boolean showStopAction = AssistantVoiceInteractionRules.shouldShowNotificationStopAction(
            isPromptPlaybackActive(),
            !activeSttRequestId.isEmpty(),
            realtimeActive
        );
        boolean showSkipAction =
            isPromptPlaybackActive()
                && !activeVoiceSessionId.isEmpty()
                && (activeQueueItem != null
                    ? activeQueueItem.startsListeningAfterPlayback()
                    : AssistantVoiceInteractionRules.shouldStartRecognitionAfterPlayback(
                        activePromptToolName,
                        config.autoListenEnabled
                    ));
        String notificationSessionTitle = resolveNotificationSessionTitle();

        return buildNotification(
            this,
            state,
            notificationSessionTitle,
            launchPendingIntent,
            startListenPendingIntent,
            stopInteractionPendingIntent,
            skipPlaybackPendingIntent,
            toggleAudioModePendingIntent,
            toggleAutoListenPendingIntent,
            showSpeakAction,
            showStopAction,
            showSkipAction,
            displayedAudioMode,
            config.autoListenEnabled
        );
    }

    /**
     * Realtime-mode foreground notification (preference is Realtime, not only while a call is live).
     * Idle: Start. Active: Stop.
     * Thread speak / audio-mode / media-button actions are omitted in this mode.
     */
    static Notification buildRealtimeNotification(
        Context context,
        String state,
        PendingIntent launchPendingIntent,
        PendingIntent muteTogglePendingIntent,
        PendingIntent stopInteractionPendingIntent,
        PendingIntent startCallPendingIntent,
        boolean callActive,
        boolean muted
    ) {
        String stateLabel = formatNotificationStateLabel(context, state, muted, true, callActive);
        boolean showPromotedControl = callActive || startCallPendingIntent != null;
        NotificationCompat.Builder builder = new NotificationCompat.Builder(context, NOTIFICATION_CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_btn_speak_now)
            .setContentTitle(
                showPromotedControl
                    ? stateLabel
                    : context.getString(R.string.assistant_voice_notification_title, stateLabel)
            )
            .setContentIntent(launchPendingIntent)
            .setPriority(NOTIFICATION_PRIORITY)
            .setVisibility(NOTIFICATION_VISIBILITY)
            .setCategory(NOTIFICATION_CATEGORY)
            .setOnlyAlertOnce(true)
            .setOngoing(true);

        if (callActive && stopInteractionPendingIntent != null) {
            builder.addAction(
                R.drawable.ic_notification_stop,
                context.getString(R.string.assistant_voice_notification_action_stop),
                stopInteractionPendingIntent
            );
            builder.setShortCriticalText(
                context.getString(R.string.assistant_voice_notification_chip_text)
            );
            builder.setRequestPromotedOngoing(true);
            return builder.build();
        }

        if (startCallPendingIntent != null) {
            builder.addAction(
                android.R.drawable.ic_btn_speak_now,
                context.getString(R.string.assistant_voice_notification_action_start),
                startCallPendingIntent
            );
            builder.setShortCriticalText(
                context.getString(R.string.assistant_voice_notification_chip_text)
            );
            builder.setRequestPromotedOngoing(true);
            return builder.build();
        }

        builder.setContentText(
            context.getString(
                muted
                    ? R.string.assistant_voice_notification_realtime_body_muted
                    : R.string.assistant_voice_notification_realtime_body_idle
            )
        );
        // Icon reflects current state (muted → mic-off), matching the in-app mute FAB.
        // Label still describes the action taken on tap (Mute / Unmute).
        builder.addAction(
            muted ? R.drawable.ic_notification_mic_off : R.drawable.ic_notification_mic,
            context.getString(
                muted
                    ? R.string.assistant_voice_notification_action_unmute
                    : R.string.assistant_voice_notification_action_mute
            ),
            muteTogglePendingIntent
        );
        builder.setStyle(new MediaStyle().setShowActionsInCompactView(0));
        return builder.build();
    }

    static Notification buildNotification(
        Context context,
        String state,
        String sessionTitle,
        PendingIntent launchPendingIntent,
        PendingIntent startListenPendingIntent,
        PendingIntent stopInteractionPendingIntent,
        PendingIntent skipPlaybackPendingIntent,
        PendingIntent toggleAudioModePendingIntent,
        PendingIntent toggleAutoListenPendingIntent,
        boolean showSpeakAction,
        boolean showStopAction,
        boolean showSkipAction,
        String audioMode,
        boolean autoListenEnabled
    ) {
        String stateLabel = formatNotificationStateLabel(context, state);
        boolean showPromotedControl = showStopAction || showSpeakAction;
        String normalizedSessionTitle = trim(sessionTitle);
        String promotedTitle = normalizedSessionTitle.isEmpty()
            ? stateLabel
            : stateLabel + " · " + normalizedSessionTitle;
        NotificationCompat.Builder builder = new NotificationCompat.Builder(context, NOTIFICATION_CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_btn_speak_now)
            .setContentTitle(
                showPromotedControl
                    ? promotedTitle
                    : context.getString(R.string.assistant_voice_notification_title, stateLabel)
            )
            .setContentIntent(launchPendingIntent)
            .setPriority(NOTIFICATION_PRIORITY)
            .setVisibility(NOTIFICATION_VISIBILITY)
            .setCategory(NOTIFICATION_CATEGORY)
            .setOnlyAlertOnce(true)
            .setOngoing(true);
        if (!showPromotedControl && !normalizedSessionTitle.isEmpty()) {
            builder.setContentText(normalizedSessionTitle);
        }
        String displayedAudioMode = trim(audioMode);
        if (showStopAction) {
            if (showSkipAction) {
                builder.addAction(
                    R.drawable.ic_notification_skip,
                    context.getString(R.string.assistant_voice_notification_action_skip),
                    skipPlaybackPendingIntent
                );
            }
            builder.addAction(
                R.drawable.ic_notification_stop,
                context.getString(R.string.assistant_voice_notification_action_stop),
                stopInteractionPendingIntent
            );
            builder.setShortCriticalText(
                context.getString(R.string.assistant_voice_notification_chip_text)
            );
            builder.setRequestPromotedOngoing(true);
            return builder.build();
        }
        if (showSpeakAction) {
            builder.addAction(
                android.R.drawable.ic_btn_speak_now,
                context.getString(R.string.assistant_voice_notification_action_start),
                startListenPendingIntent
            );
            builder.addAction(
                resolveNotificationAudioModeActionIcon(displayedAudioMode),
                resolveNotificationAudioModeActionLabel(context, displayedAudioMode),
                toggleAudioModePendingIntent
            );
            builder.addAction(
                autoListenEnabled ? R.drawable.ic_notification_mic : R.drawable.ic_notification_mic_off,
                context.getString(
                    autoListenEnabled
                        ? R.string.assistant_voice_notification_rearm_on
                        : R.string.assistant_voice_notification_rearm_off
                ),
                toggleAutoListenPendingIntent
            );
            builder.setShortCriticalText(
                context.getString(R.string.assistant_voice_notification_chip_text)
            );
            builder.setRequestPromotedOngoing(true);
            return builder.build();
        }
        return builder.build();
    }

    static int resolveNotificationAudioModeActionIcon(String audioMode) {
        switch (trim(audioMode)) {
            case AssistantVoiceConfig.AUDIO_MODE_RESPONSE:
                return R.drawable.ic_notification_mode_response;
            case AssistantVoiceConfig.AUDIO_MODE_MANUAL:
            default:
                return R.drawable.ic_notification_mode_manual;
        }
    }

    static String resolveNotificationAudioModeActionLabel(Context context, String audioMode) {
        switch (trim(audioMode)) {
            case AssistantVoiceConfig.AUDIO_MODE_RESPONSE:
                return context.getString(R.string.assistant_voice_notification_audio_mode_response);
            case AssistantVoiceConfig.AUDIO_MODE_MANUAL:
            default:
                return context.getString(R.string.assistant_voice_notification_audio_mode_manual);
        }
    }

    static String nextNotificationAudioMode(String audioMode) {
        switch (trim(audioMode)) {
            case AssistantVoiceConfig.AUDIO_MODE_MANUAL:
                return AssistantVoiceConfig.AUDIO_MODE_RESPONSE;
            case AssistantVoiceConfig.AUDIO_MODE_RESPONSE:
            default:
                return AssistantVoiceConfig.AUDIO_MODE_MANUAL;
        }
    }

    static String resolveDisplayedNotificationAudioMode(String audioMode) {
        return AssistantVoiceConfig.AUDIO_MODE_RESPONSE.equals(trim(audioMode))
            ? AssistantVoiceConfig.AUDIO_MODE_RESPONSE
            : AssistantVoiceConfig.AUDIO_MODE_MANUAL;
    }

    private void createNotificationChannel() {
        NotificationManager manager = getSystemService(NotificationManager.class);
        ensureNotificationChannel(this, manager);
        ensureDurableNotificationChannel(this, manager);
    }

    static void ensureNotificationChannel(Context context, NotificationManager manager) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O || manager == null) {
            return;
        }
        boolean migratedLegacyChannel = false;
        // Channel importance and lock-screen visibility are sticky after first creation.
        if (!LEGACY_NOTIFICATION_CHANNEL_ID.equals(NOTIFICATION_CHANNEL_ID)
            && manager.getNotificationChannel(LEGACY_NOTIFICATION_CHANNEL_ID) != null) {
            manager.deleteNotificationChannel(LEGACY_NOTIFICATION_CHANNEL_ID);
            migratedLegacyChannel = true;
        }
        NotificationChannel existingChannel = manager.getNotificationChannel(NOTIFICATION_CHANNEL_ID);
        if (!migratedLegacyChannel && notificationChannelMatches(existingChannel, context)) {
            return;
        }
        manager.createNotificationChannel(buildNotificationChannel(context));
    }

    static NotificationChannel buildNotificationChannel(Context context) {
        NotificationChannel channel = new NotificationChannel(
            NOTIFICATION_CHANNEL_ID,
            context.getString(R.string.assistant_voice_notification_channel_name),
            NOTIFICATION_CHANNEL_IMPORTANCE
        );
        channel.setDescription(context.getString(R.string.assistant_voice_notification_channel_description));
        channel.setLockscreenVisibility(NOTIFICATION_LOCKSCREEN_VISIBILITY);
        return channel;
    }

    static void ensureDurableNotificationChannel(Context context, NotificationManager manager) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O || manager == null) {
            return;
        }
        NotificationChannel channel = manager.getNotificationChannel(DURABLE_NOTIFICATION_CHANNEL_ID);
        if (channel != null) {
            return;
        }
        manager.createNotificationChannel(
            new NotificationChannel(
                DURABLE_NOTIFICATION_CHANNEL_ID,
                context.getString(R.string.assistant_voice_durable_notification_channel_name),
                DURABLE_NOTIFICATION_CHANNEL_IMPORTANCE
            )
        );
    }

    private String resolveNotificationSessionTitle() {
        if (hasActiveInteraction()) {
            return config.getSessionTitle(activeVoiceSessionId);
        }
        String preferredTitle = config.getSessionTitle(config.preferredVoiceSessionId);
        if (!preferredTitle.isEmpty()) {
            return preferredTitle;
        }
        return config.getSessionTitle(config.selectedSessionId);
    }

    static String formatNotificationStateLabel(Context context, String state) {
        return formatNotificationStateLabel(context, state, false, false, false);
    }

    static String formatNotificationStateLabel(Context context, String state, boolean realtimeMuted) {
        return formatNotificationStateLabel(context, state, realtimeMuted, false, true);
    }

    static String formatNotificationStateLabel(
        Context context,
        String state,
        boolean realtimeMuted,
        boolean realtimeModePreference,
        boolean callActive
    ) {
        if (realtimeModePreference && !callActive && !isRealtimeActiveState(state)) {
            if (realtimeMuted) {
                return context.getString(R.string.assistant_voice_notification_state_realtime_muted);
            }
            if (STATE_DISABLED.equals(trim(state))) {
                return context.getString(R.string.assistant_voice_notification_state_disabled);
            }
            return context.getString(R.string.assistant_voice_notification_state_realtime_idle);
        }
        switch (trim(state)) {
            case STATE_CONNECTING:
                return context.getString(R.string.assistant_voice_notification_state_connecting);
            case STATE_IDLE:
                return context.getString(R.string.assistant_voice_notification_state_idle);
            case STATE_SPEAKING:
                return context.getString(R.string.assistant_voice_notification_state_speaking);
            case STATE_LISTENING:
                return context.getString(R.string.assistant_voice_notification_state_listening);
            case STATE_REALTIME_CONNECTING:
                return context.getString(R.string.assistant_voice_notification_state_realtime_connecting);
            case STATE_REALTIME_ACTIVE:
                return context.getString(
                    realtimeMuted
                        ? R.string.assistant_voice_notification_state_realtime_muted
                        : R.string.assistant_voice_notification_state_realtime
                );
            case STATE_ERROR:
                return context.getString(R.string.assistant_voice_notification_state_error);
            case STATE_DISABLED:
            default:
                return context.getString(R.string.assistant_voice_notification_state_disabled);
        }
    }

    static int resolveMediaSessionPlaybackState(String state) {
        switch (trim(state)) {
            case STATE_LISTENING:
            case STATE_SPEAKING:
            case STATE_REALTIME_ACTIVE:
                return PlaybackState.STATE_PLAYING;
            case STATE_REALTIME_CONNECTING:
                return PlaybackState.STATE_BUFFERING;
            case STATE_DISABLED:
                return PlaybackState.STATE_STOPPED;
            case STATE_ERROR:
                return PlaybackState.STATE_ERROR;
            case STATE_CONNECTING:
            case STATE_IDLE:
            default:
                return PlaybackState.STATE_PAUSED;
        }
    }

    private static boolean notificationChannelMatches(
        NotificationChannel channel,
        Context context
    ) {
        if (channel == null) {
            return false;
        }
        CharSequence expectedName = context.getString(R.string.assistant_voice_notification_channel_name);
        String expectedDescription =
            context.getString(R.string.assistant_voice_notification_channel_description);
        return channel.getImportance() == NOTIFICATION_CHANNEL_IMPORTANCE
            && channel.getLockscreenVisibility() == NOTIFICATION_LOCKSCREEN_VISIBILITY
            && expectedName.toString().contentEquals(channel.getName())
            && expectedDescription.equals(channel.getDescription());
    }

    /**
     * If liveOwner is still Realtime but we are not in a Realtime call UI state (or preference is
     * Thread), clear the owner fence so Thread sockets can reach IDLE again.
     */
    private void recoverStaleRealtimeOwnerIfNeeded(String reason) {
        if (!AssistantVoiceControllerPolicy.OWNER_REALTIME.equals(liveOwner)) {
            return;
        }
        if (isRealtimeActiveState(runtimeState)
            && AssistantVoiceControllerPolicy.isRealtimeRuntimeMode(
                config == null ? "" : config.voiceRuntimeMode
            )) {
            return;
        }
        Log.w(TAG, "recoverStaleRealtimeOwner reason=" + safe(reason) + " state=" + runtimeState);
        if (realtimeClient != null && isRealtimeActiveState(runtimeState)) {
            realtimeClient.stop(reason, false);
        }
        releaseRealtimeWakeLock();
        stopRealtimeOwner(reason, true);
        if (threadAdmissionPaused) {
            resumeThreadAdmission();
        }
    }

    private String readSpeechCredential() {
        try {
            String token = new AssistantSpeechCredentialStore(this).get(config.speechServerBaseUrl);
            return token == null ? "" : token;
        } catch (Exception error) {
            return null;
        }
    }

    private boolean isThreadSpeechPreferred() {
        return !AssistantVoiceControllerPolicy.isRealtimeRuntimeMode(config.voiceRuntimeMode);
    }

    private void reportSpeechSetupError(String message) {
        speechSetupError = message;
        if (isThreadSpeechPreferred() && !isRealtimeActiveState(runtimeState)) {
            updateState(STATE_ERROR, message);
        }
    }

    private void scheduleSpeechDiscoveryRetry() {
        if (config.isEnabled())
            mainHandler.postDelayed(reconnectRunnable, 30000L);
    }

    private void connectSpeechIfNeeded() {
        if (destroyed || !config.isEnabled() || speechClient != null) return;
        mainHandler.removeCallbacks(reconnectRunnable);
        if (!speechCredentialLoaded) {
            String loadedCredential = readSpeechCredential();
            if (loadedCredential == null) {
                reportSpeechSetupError("Speech token storage is unavailable");
                scheduleSpeechDiscoveryRetry();
                return;
            }
            speechCredential = loadedCredential;
            speechCredentialLoaded = true;
        }
        if (speechCredential.isEmpty()) {
            reportSpeechSetupError("Save a speech server token in Voice settings");
            return;
        }
        final long generation = ++speechConnectionGeneration;
        try {
            speechClient = new AssistantSpeechClient(config.speechServerBaseUrl, speechCredential,
                config.speechRecognitionModel, config.speechSynthesisModel, config.speechVoice,
                android.os.SystemClock::elapsedRealtime, getCacheDir());
            speechClient.discover(new AssistantSpeechClient.DiscoveryListener() {
                @Override public void ready(JSONObject catalog) {
                    mainHandler.post(() -> {
                        if (destroyed || generation != speechConnectionGeneration) return;
                        try {
                            AssistantSpeechCapabilities.validateAvailable(catalog, config.speechRecognitionModel,
                                config.speechSynthesisModel, config.speechVoice);
                        } catch (IllegalArgumentException unsupported) {
                            disconnectSpeech();
                            reportSpeechSetupError("Selected speech models or voice are unavailable");
                            scheduleSpeechDiscoveryRetry();
                            return;
                        }
                        speechSetupError = "";
                        reportedSpeechSetupError = "";
                        speechReady = true;
                        if (!hasActiveInteraction() && !isRealtimeActiveState(runtimeState)) {
                            updateState(resolveInactiveState(), null);
                            drainVoiceQueueIfPossible();
                        }
                    });
                }
                @Override public void failed(String message) {
                    mainHandler.post(() -> {
                        if (destroyed || generation != speechConnectionGeneration) return;
                        disconnectSpeech();
                        reportSpeechSetupError(describeSpeechFailure(message));
                        // A manual settings/credential update reconnects immediately. Network
                        // recovery refreshes only discovery; it never replays media or input.
                        scheduleSpeechDiscoveryRetry();
                    });
                }
            });
        } catch (IllegalArgumentException invalid) {
            disconnectSpeech();
            reportSpeechSetupError("Speech server configuration is invalid");
        }
    }

    private void disconnectSpeech() {
        ++speechConnectionGeneration;
        mainHandler.removeCallbacks(reconnectRunnable);
        speechReady = false;
        if (speechClient != null) speechClient.close();
        speechClient = null;
        speechPlayback = null;
        recognition = null;
        capturePolicy = null;
    }

    private void connectAssistantSocketIfNeeded() {
        if (destroyed || !config.isEnabled() || assistantSocket != null) {
            return;
        }
        if (config != null
            && !AssistantVoiceControllerPolicy.isRealtimeRuntimeMode(config.voiceRuntimeMode)) {
            recoverStaleRealtimeOwnerIfNeeded("assistant_connect");
        }

        mainHandler.removeCallbacks(assistantReconnectRunnable);
        if (!hasActiveInteraction()) {
            updateState(STATE_CONNECTING, null);
        }

        Request request = new Request.Builder()
            .url(AssistantVoiceUrlUtils.assistantWebSocketUrl(config.assistantBaseUrl))
            .build();
        assistantSocket = assistantSocketClient.newWebSocket(request, new WebSocketListener() {
            @Override
            public void onOpen(WebSocket webSocket, Response response) {
                mainHandler.post(() -> {
                    if (assistantSocket != webSocket || destroyed) {
                        return;
                    }
                    Log.d(TAG, "assistant socket opened watchedSessionCount=" + config.watchedSessionIds.size());
                    assistantSocketConnected = true;
                    assistantSubscribedSessionIds.clear();
                    webSocket.send(
                        AssistantVoiceSessionSocketProtocol.buildHelloMessage(
                            config.watchedSessionIds,
                            config.audioMode
                        )
                    );
                    refreshWatchedSessionsAsync();
                    refreshDurableNotificationsAsync();
                    if (!hasActiveInteraction() && (isRuntimeConnected() || !isThreadSpeechPreferred())) {
                        updateState(resolveInactiveState(), null);
                        drainVoiceQueueIfPossible();
                    }
                });
            }

            @Override
            public void onMessage(WebSocket webSocket, String text) {
                mainHandler.post(() -> handleAssistantSocketMessage(webSocket, text));
            }

            @Override
            public void onClosing(WebSocket webSocket, int code, String reason) {
                // OkHttp waits for our close acknowledgment before invoking onClosed.
                // Release the socket now so a peer close cannot strand automatic speech.
                webSocket.close(1000, null);
                mainHandler.post(() -> handleAssistantSocketClosed(webSocket, "closed"));
            }

            @Override
            public void onClosed(WebSocket webSocket, int code, String reason) {
                Log.d(TAG, "assistant socket closed code=" + code + " reason=" + safe(reason));
                mainHandler.post(() -> handleAssistantSocketClosed(webSocket, "closed"));
            }

            @Override
            public void onFailure(WebSocket webSocket, Throwable t, Response response) {
                Log.w(
                    TAG,
                    "assistant socket failure responseCode=" + (response == null ? 0 : response.code()),
                    t
                );
                mainHandler.post(() -> handleAssistantSocketClosed(
                    webSocket,
                    t == null ? "assistant_connection_failed" : t.getMessage()
                ));
            }
        });
    }

    private void disconnectAssistantSocket() {
        mainHandler.removeCallbacks(assistantReconnectRunnable);
        WebSocket socket = assistantSocket;
        assistantSocket = null;
        assistantSocketConnected = false;
        assistantSubscribedSessionIds.clear();
        if (socket != null) {
            socket.close(1000, "config update");
        }
    }

    private void handleAssistantSocketClosed(WebSocket webSocket, String reason) {
        if (assistantSocket != webSocket) {
            return;
        }
        assistantSocket = null;
        assistantSocketConnected = false;
        assistantSubscribedSessionIds.clear();
        if (config.isEnabled() && !destroyed) {
            if (!hasActiveInteraction()) {
                updateState(STATE_CONNECTING, reason);
            }
            mainHandler.removeCallbacks(assistantReconnectRunnable);
            mainHandler.postDelayed(assistantReconnectRunnable, ASSISTANT_RECONNECT_DELAY_MS);
        }
    }

    private void handleAssistantSocketMessage(WebSocket webSocket, String rawText) {
        if (assistantSocket != webSocket || destroyed) {
            return;
        }

        AssistantVoiceNotificationEventParser.NotificationUpdate notificationUpdate =
            AssistantVoiceNotificationEventParser.parsePanelEvent(rawText);
        if (notificationUpdate != null) {
            Log.d(
                TAG,
                "assistant socket notification event type=" + safe(notificationUpdate.eventType)
                    + " id=" + safe(notificationUpdate.id)
                    + " count=" + (notificationUpdate.notifications == null ? 0 : notificationUpdate.notifications.size())
                    + (notificationUpdate.notification == null
                        ? ""
                        : " " + describeNotification(notificationUpdate.notification))
            );
            handleNotificationUpdate(notificationUpdate);
            return;
        }

        String subscribedSessionId =
            AssistantVoiceSessionSocketProtocol.parseSubscriptionSessionId(rawText, "subscribed");
        if (!subscribedSessionId.isEmpty()) {
            Log.d(TAG, "assistant socket subscribed sessionId=" + subscribedSessionId);
            assistantSubscribedSessionIds.add(subscribedSessionId);
            if (!hasActiveInteraction() && (isRuntimeConnected() || !isThreadSpeechPreferred())) {
                updateState(resolveInactiveState(), null);
            }
            return;
        }

        String unsubscribedSessionId =
            AssistantVoiceSessionSocketProtocol.parseSubscriptionSessionId(rawText, "unsubscribed");
        if (!unsubscribedSessionId.isEmpty()) {
            Log.d(TAG, "assistant socket unsubscribed sessionId=" + unsubscribedSessionId);
            assistantSubscribedSessionIds.remove(unsubscribedSessionId);
            return;
        }

        String messageType = "";
        try {
            messageType = trim(new JSONObject(rawText).optString("type"));
        } catch (Exception ignored) {
        }
        // These lifecycle messages are global broadcasts from the assistant
        // server, so they still arrive even when per-session subscriptions are masked.
        if ("session_created".equals(messageType) || "session_deleted".equals(messageType)) {
            refreshWatchedSessionsAsync();
            return;
        }

        AssistantVoicePromptEvent prompt =
            AssistantVoiceSessionSocketProtocol.parsePlaybackMessage(rawText);
        if (prompt != null) {
            Log.d(
                TAG,
                "assistant socket prompt event sessionId=" + safe(prompt.sessionId)
                    + " toolName=" + safe(prompt.toolName)
                    + " eventId=" + safe(prompt.eventId)
                    + " toolCallId=" + safe(prompt.toolCallId)
                    + " textLength=" + trim(prompt.text).length()
            );
            handlePromptEvent(prompt);
            return;
        }

        AssistantVoiceTurnSettledEvent turnSettled =
            AssistantVoiceTurnSettledEvent.parse(rawText);
        if (turnSettled != null) {
            handleTurnSettledEvent(turnSettled);
            return;
        }

        if (!messageType.isEmpty()) {
            Log.d(TAG, "assistant socket unhandled message type=" + messageType);
        }
    }

    private void refreshDurableNotificationsAsync() {
        if (destroyed) {
            return;
        }
        final List<AssistantVoiceNotificationRecord> fallbackNotifications =
            new ArrayList<>(durableNotifications.values());
        final int baselineMutationVersion = durableNotificationMutationVersion;
        networkExecutor.execute(() -> {
            List<AssistantVoiceNotificationRecord> notifications =
                fetchDurableNotifications(fallbackNotifications);
            mainHandler.post(() -> {
                if (destroyed) {
                    return;
                }
                if (durableNotificationMutationVersion != baselineMutationVersion) {
                    Log.d(TAG, "skipping stale durable notification snapshot after live updates");
                    return;
                }
                applyDurableNotificationSnapshot(notifications);
            });
        });
    }

    private List<AssistantVoiceNotificationRecord> fetchDurableNotifications(
        List<AssistantVoiceNotificationRecord> fallbackNotifications
    ) {
        try {
            JSONObject body = new JSONObject();
            String response = postJson(
                AssistantVoiceUrlUtils.assistantNotificationListUrl(config.assistantBaseUrl),
                body
            );
            return AssistantVoiceNotificationEventParser.parseListResponse(response);
        } catch (Exception error) {
            Log.w(TAG, "Failed to refresh durable notifications", error);
            return fallbackNotifications;
        }
    }

    private void handleNotificationUpdate(
        AssistantVoiceNotificationEventParser.NotificationUpdate update
    ) {
        if (update == null) {
            return;
        }
        switch (update.eventType) {
            case "snapshot":
                applyDurableNotificationSnapshot(update.notifications);
                return;
            case "created":
            case "upserted":
                if (update.notification == null) {
                    return;
                }
                durableNotifications.put(update.notification.id, update.notification);
                durableNotificationMutationVersion += 1;
                showDurableNotification(update.notification);
                enqueueAutomaticNotification(update.notification);
                return;
            case "updated":
                if (update.notification == null) {
                    return;
                }
                durableNotifications.put(update.notification.id, update.notification);
                durableNotificationMutationVersion += 1;
                if (shouldDisplayDurableNotification(update.notification)) {
                    showDurableNotification(update.notification);
                } else {
                    cancelDurableNotification(update.notification.id);
                }
                return;
            case "removed":
                if (update.id.isEmpty()) {
                    return;
                }
                durableNotifications.remove(update.id);
                durableNotificationMutationVersion += 1;
                cancelDurableNotification(update.id);
                removeQueuedItemsForNotification(update.id);
                return;
            default:
                return;
        }
    }

    private void handlePromptEvent(AssistantVoicePromptEvent prompt) {
        if (prompt == null) {
            return;
        }
        if (!isWatchedSessionId(prompt.sessionId)) {
            Log.d(TAG, "handlePromptEvent skipped unwatched sessionId=" + safe(prompt.sessionId));
            return;
        }
        if (prompt.isTurnStart()) {
            cancelTurnSettledAutoListen(prompt.sessionId);
            return;
        }
        if (prompt.isInteractionEnd()) {
            interactionEndTracker.remember(prompt.sessionId, prompt.requestId);
            Log.d(
                TAG,
                "interaction_end armed sessionId="
                    + safe(prompt.sessionId)
                    + " requestId="
                    + safe(prompt.requestId)
            );
            return;
        }
        if (prompt.startsListeningAfterPlayback()) {
            voiceAskTracker.remember(prompt.sessionId, prompt.requestId);
        }
        AssistantResponseAdmission responseAdmission = evaluateAssistantResponseAdmission(
            prompt,
            interactionEndTracker,
            voiceAskTracker,
            config.localResponseVoiceOnlyEnabled,
            AssistantVoiceTurnOrigin.get()
        );
        if (config.ttsPreferredSessionOnly
            && !config.preferredVoiceSessionId.isEmpty()
            && !prompt.sessionId.equals(config.preferredVoiceSessionId)) {
            Log.d(
                TAG,
                "handlePromptEvent skipped preferred-session filter sessionId=" + safe(prompt.sessionId)
                    + " preferred=" + safe(config.preferredVoiceSessionId)
            );
            return;
        }
        if (!responseAdmission.admitted) {
            Log.d(
                TAG,
                "handlePromptEvent skipped non-local assistant response sessionId="
                    + safe(prompt.sessionId)
            );
            return;
        }
        boolean suppressAutoListen = responseAdmission.suppressAutoListen;
        boolean autoListenForPrompt = config.autoListenEnabled && !suppressAutoListen;
        boolean idle = !hasActiveInteraction() && !isManualPreemptStopInFlight();
        boolean shouldAutoListenAfterManualAssistantMessage =
            AssistantVoiceInteractionRules.shouldAutoListenAfterManualAssistantMessage(
                config.audioMode,
                autoListenForPrompt,
                prompt,
                idle
            );
        boolean shouldAutoplay = AssistantVoiceInteractionRules.shouldAutoplayEvent(
            config.audioMode,
            prompt,
            idle
        );
        Log.d(
            TAG,
            "handlePromptEvent decision shouldAutoplay=" + shouldAutoplay
                + " shouldAutoListenAfterManualAssistantMessage=" + shouldAutoListenAfterManualAssistantMessage
                + " suppressAutoListen=" + suppressAutoListen
                + " audioMode=" + safe(config.audioMode)
                + " autoListenEnabled=" + config.autoListenEnabled
                + " hasActiveInteraction=" + hasActiveInteraction()
                + " pendingPreemptStop=" + isManualPreemptStopInFlight()
        );
        if (shouldAutoListenAfterManualAssistantMessage) {
            AssistantVoiceQueueItem item =
                AssistantVoiceQueueItem.fromManualAutoListenPrompt(
                    prompt,
                    config.getSessionTitle(prompt.sessionId)
                );
            if (item == null) {
                Log.d(TAG, "handlePromptEvent skipped manual auto-listen prompt with no queue item");
                return;
            }
            enqueueQueueItem(item, false);
            return;
        }
        if (!shouldAutoplay) {
            return;
        }
        AssistantVoiceQueueItem item =
            AssistantVoiceQueueItem.fromPrompt(
                prompt,
                autoListenForPrompt,
                config.notificationTitlePlaybackEnabled,
                config.getSessionTitle(prompt.sessionId)
            );
        if (item == null) {
            Log.d(TAG, "handlePromptEvent skipped prompt with no queue item");
            return;
        }
        enqueueQueueItem(item, false);
    }

    static AssistantResponseAdmission evaluateAssistantResponseAdmission(
        AssistantVoicePromptEvent prompt,
        AssistantVoiceRequestTracker interactionEndTracker,
        AssistantVoiceRequestTracker voiceAskTracker,
        boolean localResponseVoiceOnlyEnabled,
        String localTurnOriginId
    ) {
        if (prompt == null || !prompt.isAssistantResponse()) {
            return new AssistantResponseAdmission(true, false);
        }
        boolean interactionEnded =
            interactionEndTracker != null
                && interactionEndTracker.consume(prompt.sessionId, prompt.requestId);
        boolean voiceAskStarted =
            voiceAskTracker != null
                && voiceAskTracker.consume(prompt.sessionId, prompt.requestId);
        boolean suppressAutoListen =
            interactionEnded
                || voiceAskStarted
                || AssistantVoiceInteractionRules.shouldSuppressAutoListenForAutomaticResponse(
                    prompt.turnOriginId,
                    prompt.turnSource
                );
        boolean admitted = AssistantVoiceInteractionRules.shouldAdmitAutomaticResponse(
            localResponseVoiceOnlyEnabled,
            localTurnOriginId,
            prompt.turnOriginId
        );
        return new AssistantResponseAdmission(admitted, suppressAutoListen);
    }

    private void handleTurnSettledEvent(AssistantVoiceTurnSettledEvent event) {
        if (event == null || !isWatchedSessionId(event.sessionId)) {
            return;
        }
        boolean interactionEnded = interactionEndTracker.consume(event.sessionId, event.requestId);
        boolean voiceAskStarted = voiceAskTracker.consume(event.sessionId, event.requestId);
        boolean shouldAutoListen =
            AssistantVoiceInteractionRules.shouldAutoListenForSettledTurn(
                config.autoListenEnabled,
                config.localResponseVoiceOnlyEnabled,
                AssistantVoiceTurnOrigin.get(),
                event,
                interactionEnded,
                voiceAskStarted
            );
        if (
            !shouldAutoListen
                || (!AssistantVoiceConfig.AUDIO_MODE_RESPONSE.equals(config.audioMode)
                    && !AssistantVoiceConfig.AUDIO_MODE_MANUAL.equals(config.audioMode))
                || (config.ttsPreferredSessionOnly
                    && !config.preferredVoiceSessionId.isEmpty()
                    && !event.sessionId.equals(config.preferredVoiceSessionId))
        ) {
            return;
        }
        AssistantVoiceQueueItem item = AssistantVoiceQueueItem.fromTurnSettled(
            event,
            config.getSessionTitle(event.sessionId)
        );
        if (item != null) {
            enqueueQueueItem(item, false);
        }
    }

    private void cancelTurnSettledAutoListen(String sessionId) {
        String normalizedSessionId = trim(sessionId);
        for (int index = queuedVoiceItems.size() - 1; index >= 0; index -= 1) {
            AssistantVoiceQueueItem item = queuedVoiceItems.get(index);
            if (
                item.isTurnSettledAutoListen()
                    && normalizedSessionId.equals(item.sessionId)
            ) {
                queuedVoiceItems.remove(index);
            }
        }
        if (
            activeQueueItem != null
                && activeQueueItem.isTurnSettledAutoListen()
                && normalizedSessionId.equals(activeQueueItem.sessionId)
        ) {
            stopCurrentInteraction(false, "new_turn_started");
        }
    }

    private void applyDurableNotificationSnapshot(List<AssistantVoiceNotificationRecord> notifications) {
        Set<String> previousIds = new LinkedHashSet<>(durableNotifications.keySet());
        durableNotifications.clear();
        durableNotificationMutationVersion += 1;
        if (notifications != null) {
            for (AssistantVoiceNotificationRecord notification : notifications) {
                if (notification != null) {
                    durableNotifications.put(notification.id, notification);
                }
            }
        }
        reconcileDurableNotifications(previousIds);
    }

    private void reconcileDurableNotifications(Set<String> previousIds) {
        if (previousIds != null) {
            for (String previousId : previousIds) {
                if (!durableNotifications.containsKey(previousId)) {
                    cancelDurableNotification(previousId);
                }
            }
        }
        for (AssistantVoiceNotificationRecord notification : durableNotifications.values()) {
            if (shouldDisplayDurableNotification(notification)) {
                showDurableNotification(notification);
            } else {
                cancelDurableNotification(notification.id);
            }
        }
    }

    private boolean shouldDisplayDurableNotification(AssistantVoiceNotificationRecord notification) {
        return notification != null
            && notification.isUnread()
            && (notification.isSessionAttention()
                || notification.isSessionLinked()
                || notification.target != null
                || !"none".equals(notification.voiceMode));
    }

    static Intent notificationLaunchIntent(
        Context context,
        AssistantVoiceNotificationRecord notification
    ) {
        Intent intent = new Intent(context, MainActivity.class)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        if (notification.target != null) {
            intent.putExtra(EXTRA_OPEN_NOTIFICATION_TARGET, notification.target.toString());
        } else if (notification.isSessionLinked()) {
            intent.putExtra(EXTRA_OPEN_SESSION_ID, notification.sessionId);
        }
        return intent;
    }

    private void showDurableNotification(AssistantVoiceNotificationRecord notification) {
        if (!shouldDisplayDurableNotification(notification)) {
            return;
        }
        NotificationManager manager = getSystemService(NotificationManager.class);
        if (manager == null) {
            return;
        }
        PendingIntent contentIntent = PendingIntent.getActivity(
            this,
            durableNotificationRequestCode(notification.id, 0),
            notificationLaunchIntent(this, notification),
            PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT
        );
        String displayTitle = resolveDurableNotificationTitle(notification);
        String displaySessionTitle = resolveFriendlySessionTitle(notification);
        CharSequence displayBody = AssistantNotificationTextFormatter.format(notification.body);
        NotificationCompat.Builder builder =
            new NotificationCompat.Builder(this, DURABLE_NOTIFICATION_CHANNEL_ID)
                .setSmallIcon(android.R.drawable.ic_dialog_info)
                .setContentText(displayBody)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(displayBody))
                .setPriority(NotificationCompat.PRIORITY_DEFAULT)
                .setAutoCancel(true)
                .setContentIntent(contentIntent)
                .setDeleteIntent(
                    PendingIntent.getService(
                        this,
                        durableNotificationRequestCode(notification.id, 1),
                        notificationDismissIntent(this, notification),
                        PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT
                    )
                );
        if (!displayTitle.isEmpty()) {
            builder.setContentTitle(displayTitle);
        }
        if (!displaySessionTitle.isEmpty() && !displayTitle.equals(displaySessionTitle)) {
            builder.setSubText(displaySessionTitle);
        }
        if (!resolveNotificationSpokenText(notification).isEmpty()) {
            builder.addAction(
                android.R.drawable.ic_btn_speak_now,
                getString(R.string.assistant_voice_notification_action_play),
                PendingIntent.getService(
                    this,
                    durableNotificationRequestCode(notification.id, 2),
                    notificationSpeakerIntent(this, notification),
                    PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT
                )
            );
        }
        if (notification.isSessionLinked()) {
            builder.addAction(
                android.R.drawable.ic_btn_speak_now,
                getString(R.string.assistant_voice_notification_action_speak),
                PendingIntent.getService(
                    this,
                    durableNotificationRequestCode(notification.id, 3),
                    notificationMicIntent(this, notification),
                    PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT
                )
            );
        }
        manager.notify(durableNotificationId(notification.id), builder.build());
    }

    private String resolveDurableNotificationTitle(AssistantVoiceNotificationRecord notification) {
        if (notification.isSessionAttention()) {
            return resolveFriendlySessionTitle(notification);
        }
        return notification.title;
    }

    private String resolveFriendlySessionTitle(AssistantVoiceNotificationRecord notification) {
        if (notification == null || !notification.isSessionLinked()) {
            return "";
        }
        String configTitle = config.getSessionTitle(notification.sessionId);
        if (!configTitle.isEmpty()) {
            return configTitle;
        }
        if (
            !notification.sessionTitle.isEmpty()
                && !notification.sessionTitle.equals(notification.sessionId)
        ) {
            return notification.sessionTitle;
        }
        return "";
    }

    private String resolveNotificationSpokenTitle(AssistantVoiceNotificationRecord notification) {
        if (notification == null) {
            return "";
        }
        if (notification.isSessionLinked()) {
            String sessionTitle = resolveFriendlySessionTitle(notification);
            if (!sessionTitle.isEmpty()) {
                return sessionTitle;
            }
        }
        return notification.title;
    }

    private String resolveNotificationSpokenText(AssistantVoiceNotificationRecord notification) {
        if (notification == null) {
            return "";
        }
        return notification.resolveSpokenText(
            config.notificationTitlePlaybackEnabled,
            resolveNotificationSpokenTitle(notification)
        );
    }

    private void cancelDurableNotification(String notificationId) {
        NotificationManager manager = getSystemService(NotificationManager.class);
        if (manager != null) {
            manager.cancel(durableNotificationId(notificationId));
        }
    }

    private void enqueueAutomaticNotification(AssistantVoiceNotificationRecord notification) {
        if (!AssistantVoiceInteractionRules.shouldAdmitAutomaticNotification(
                config.localResponseVoiceOnlyEnabled,
                AssistantVoiceTurnOrigin.get(),
                notification
            )) {
            Log.d(
                TAG,
                "enqueueAutomaticNotification skipped non-local assistant response notificationId="
                    + safe(notification.id)
            );
            return;
        }
        boolean suppressAutoListen =
            notification != null
                && notification.isAssistantResponseNotification()
                && AssistantVoiceInteractionRules.shouldSuppressAutoListenForAutomaticResponse(
                    notification.turnOriginId,
                    notification.turnSource
                );
        boolean autoListenForNotification = config.autoListenEnabled && !suppressAutoListen;
        boolean shouldAutoplayNotification =
            AssistantVoiceInteractionRules.shouldAutoplayNotification(
                config.audioMode,
                config.standaloneNotificationPlaybackEnabled,
                notification
            );
        boolean shouldAutoListenAfterManualAssistantNotification =
            AssistantVoiceInteractionRules.shouldAutoListenAfterManualAssistantNotification(
                config.audioMode,
                autoListenForNotification,
                notification
            );
        if (!config.isEnabled()
            || notification == null
            || (!shouldAutoplayNotification && !shouldAutoListenAfterManualAssistantNotification)) {
            return;
        }
        if (config.ttsPreferredSessionOnly
            && !config.preferredVoiceSessionId.isEmpty()
            && !config.preferredVoiceSessionId.equals(notification.sessionId)) {
            return;
        }
        String spokenTitle = resolveNotificationSpokenTitle(notification);
        AssistantVoiceQueueItem item = shouldAutoListenAfterManualAssistantNotification
            ? notification.toManualAutoListenQueueItem(spokenTitle)
            : notification.toAutomaticQueueItem(
                AssistantVoiceInteractionRules.shouldAutoListenAfterAutomaticNotification(
                    config.audioMode,
                    autoListenForNotification
                ),
                config.notificationTitlePlaybackEnabled,
                spokenTitle
            );
        if (item == null) {
            return;
        }
        enqueueQueueItem(item, false);
    }

    private void enqueueQueueItem(AssistantVoiceQueueItem item, boolean front) {
        if (item == null || (item.requiresSession() && item.sessionId.isEmpty())) {
            Log.d(TAG, "enqueueQueueItem dropped invalid item=" + describeQueueItem(item));
            return;
        }
        if (threadAdmissionPaused && !front) {
            // Automatic admission is paused while Realtime owns media; manual front-of-queue
            // recovery is still allowed when Thread is live again (front used after resume).
            Log.d(TAG, "enqueueQueueItem dropped admission_paused " + describeQueueItem(item));
            return;
        }
        if (item.manual && !speechReady) {
            connectSpeechIfNeeded();
            if (!speechSetupError.isEmpty() || speechClient == null) {
                emitRuntimeError(speechSetupError.isEmpty()
                    ? "Speech server is not ready. Check Voice settings." : speechSetupError);
            }
        }
        if (shouldDedupManualAutoListenQueueItem(item, activeQueueItem)) {
            Log.d(TAG, "enqueueQueueItem deduped active manual auto-listen item=" + describeQueueItem(item));
            return;
        }
        for (AssistantVoiceQueueItem queued : queuedVoiceItems) {
            if (shouldDedupManualAutoListenQueueItem(item, queued)) {
                Log.d(TAG, "enqueueQueueItem deduped queued manual auto-listen item=" + describeQueueItem(item));
                return;
            }
        }
        String dedupKey = item.dedupKey();
        if (!dedupKey.isEmpty()) {
            if (activeQueueItem != null && dedupKey.equals(activeQueueItem.dedupKey())) {
                Log.d(TAG, "enqueueQueueItem deduped active item=" + describeQueueItem(item));
                return;
            }
            for (AssistantVoiceQueueItem queued : queuedVoiceItems) {
                if (dedupKey.equals(queued.dedupKey())) {
                    Log.d(TAG, "enqueueQueueItem deduped queued item=" + describeQueueItem(item));
                    return;
                }
            }
        }
        if (item.isSessionAttention()) {
            removePendingSessionAttention(item.sessionId);
        }
        while (queuedVoiceItems.size() >= MAX_PENDING_QUEUE_ITEMS) {
            queuedVoiceItems.remove(queuedVoiceItems.size() - 1);
        }
        if (front) {
            queuedVoiceItems.add(0, item);
        } else {
            queuedVoiceItems.add(item);
        }
        Log.d(
            TAG,
            "enqueueQueueItem queued front=" + front
                + " size=" + queuedVoiceItems.size()
                + " " + describeQueueItem(item)
        );
        drainVoiceQueueIfPossible();
    }

    private void removePendingSessionAttention(String sessionId) {
        String normalizedSessionId = trim(sessionId);
        for (int index = queuedVoiceItems.size() - 1; index >= 0; index -= 1) {
            AssistantVoiceQueueItem item = queuedVoiceItems.get(index);
            if (item.isSessionAttention() && normalizedSessionId.equals(item.sessionId)) {
                queuedVoiceItems.remove(index);
            }
        }
    }

    private void removeQueuedItemsForNotification(String notificationId) {
        String normalizedId = trim(notificationId);
        for (int index = queuedVoiceItems.size() - 1; index >= 0; index -= 1) {
            if (normalizedId.equals(queuedVoiceItems.get(index).notificationId)) {
                queuedVoiceItems.remove(index);
            }
        }
    }

    private void clearQueuedVoiceItems() {
        queuedVoiceItems.clear();
    }

    /**
     * Stops the active Thread interaction and clears the local FIFO only.
     * Durable notifications are intentionally retained for later manual recovery.
     */
    void stopAndClearQueue(String reason) {
        Log.d(TAG, "stopAndClearQueue reason=" + safe(reason));
        clearQueuedVoiceItems();
        clearPendingManualPreemptState("stop_and_clear:" + safe(reason));
        stopCurrentInteraction(false, "stop_and_clear_queue:" + safe(reason));
    }

    void pauseThreadAdmission() {
        threadAdmissionPaused = true;
        Log.d(TAG, "pauseThreadAdmission generation=" + controllerGeneration);
    }

    void resumeThreadAdmission() {
        threadAdmissionPaused = false;
        Log.d(TAG, "resumeThreadAdmission generation=" + controllerGeneration);
        drainVoiceQueueIfPossible();
    }

    boolean isThreadAdmissionPaused() {
        return threadAdmissionPaused;
    }

    long controllerGeneration() {
        return controllerGeneration;
    }

    String liveOwner() {
        return liveOwner;
    }

    /**
     * Waits for Thread media to become idle after stop. Phase 1 is synchronous: stop releases
     * local player/mic immediately; stale transport callbacks are ignored via request fencing.
     */
    boolean awaitMediaQuiescence() {
        if (hasActiveInteraction()) {
            stopCurrentInteraction(false, "await_media_quiescence");
        }
        if (audioRouter != null) {
            audioRouter.releaseAll(activeMediaGeneration == 0L ? controllerGeneration : activeMediaGeneration);
        }
        activeMediaGeneration = 0L;
        if (player != null) {
            player.setRouterOwnerGeneration(controllerGeneration);
        }
        if (micStreamer != null) {
            micStreamer.setRouterOwnerGeneration(controllerGeneration);
        }
        return !hasActiveInteraction();
    }

    long advanceControllerGeneration(String reason) {
        controllerGeneration = AssistantVoiceControllerPolicy.nextGeneration(controllerGeneration);
        activeMediaGeneration = 0L;
        if (player != null) {
            player.setRouterOwnerGeneration(controllerGeneration);
        }
        if (micStreamer != null) {
            micStreamer.setRouterOwnerGeneration(controllerGeneration);
        }
        Log.d(
            TAG,
            "advanceControllerGeneration reason=" + safe(reason) + " generation=" + controllerGeneration
        );
        return controllerGeneration;
    }

    boolean isCurrentMediaGeneration(long generation) {
        return AssistantVoiceControllerPolicy.isCurrentGeneration(activeMediaGeneration, generation)
            || (activeMediaGeneration == 0L
                && AssistantVoiceControllerPolicy.isCurrentGeneration(controllerGeneration, generation));
    }

    private long admitThreadMediaGeneration() {
        activeMediaGeneration = controllerGeneration;
        if (player != null) {
            player.setRouterOwnerGeneration(activeMediaGeneration);
        }
        if (micStreamer != null) {
            micStreamer.setRouterOwnerGeneration(activeMediaGeneration);
        }
        liveOwner = AssistantVoiceControllerPolicy.OWNER_THREAD;
        return activeMediaGeneration;
    }

    /**
     * Preempts Thread (stop + clear FIFO + pause admission) and advances generation so Realtime
     * media can own the audio path. Arming cue plays later on connected+ready.
     */
    void prepareRealtimeOwnerPreempt(String reason) {
        stopAndClearQueue(reason);
        awaitMediaQuiescence();
        pauseThreadAdmission();
        liveOwner = AssistantVoiceControllerPolicy.OWNER_REALTIME;
        advanceControllerGeneration("prepare_realtime:" + safe(reason));
        if (player != null) {
            player.setPreferVoiceCommunicationCueFocus(true);
        }
    }

    void stopRealtimeOwner(String reason) {
        stopRealtimeOwner(reason, isRealtimeCloseSuccessful(reason));
    }

    void stopRealtimeOwner(String reason, boolean success) {
        if (!AssistantVoiceControllerPolicy.OWNER_REALTIME.equals(liveOwner)) {
            return;
        }
        Log.d(TAG, "stopRealtimeOwner reason=" + safe(reason) + " success=" + success);
        if (audioRouter != null) {
            audioRouter.releaseAll(controllerGeneration);
        }
        if (player != null) {
            player.setPreferVoiceCommunicationCueFocus(false);
            if (config != null && config.recognitionCueEnabled) {
                player.playRecognitionCue(
                    "__realtime_completion__:" + controllerGeneration,
                    success
                        ? AssistantVoicePcmPlayer.RecognitionCueType.SUCCESS_COMPLETION
                        : AssistantVoicePcmPlayer.RecognitionCueType.FAILURE_COMPLETION
                );
            }
        }
        liveOwner = AssistantVoiceControllerPolicy.OWNER_THREAD;
        realtimeSessionId = "";
        advanceControllerGeneration("stop_realtime:" + safe(reason));
        resumeThreadAdmission();
    }

    /**
     * Explicit success/failure for completion cues. Avoid free-text substring sniffing so provider
     * drops like {@code sideband_closed} are not mislabeled as success.
     */
    static boolean isRealtimeCloseSuccessful(String reason) {
        String normalized = trim(reason);
        if (normalized.isEmpty()) {
            return true;
        }
        if (normalized.startsWith("intent_")
            || normalized.startsWith("config_")
            || "client_stop".equals(normalized)
            || "user_stop".equals(normalized)
            || "manual_stop".equals(normalized)
            || "stale_owner_recover".equals(normalized)
            || "agent_end".equals(normalized)
            || "user_request".equals(normalized)
            || "done".equals(normalized)) {
            return true;
        }
        return false;
    }

    private boolean isRealtimeCallbackCurrent(long ownerGeneration) {
        return AssistantVoiceControllerPolicy.OWNER_REALTIME.equals(liveOwner)
            && AssistantVoiceControllerPolicy.isCurrentGeneration(controllerGeneration, ownerGeneration);
    }

    private void startRealtimeCall(String reason) {
        if (config == null || !config.isEnabled()) {
            emitRuntimeError("Enable native voice before starting Realtime");
            return;
        }
        if (STATE_REALTIME_ACTIVE.equals(runtimeState)
            || STATE_REALTIME_CONNECTING.equals(runtimeState)) {
            Log.d(TAG, "startRealtimeCall ignored already active state=" + runtimeState);
            return;
        }
        // If a previous call left liveOwner stuck without an active connection (failed restart),
        // recover by forcing a clean Thread owner before pre-empting again. Suppress onClosed so
        // the async teardown of the old client cannot tear down the new call.
        if (AssistantVoiceControllerPolicy.OWNER_REALTIME.equals(liveOwner)) {
            Log.d(TAG, "startRealtimeCall recovering stale realtime owner before restart");
            if (realtimeClient != null) {
                realtimeClient.stop("stale_owner_recover", false);
            }
            releaseRealtimeWakeLock();
            stopRealtimeOwner("stale_owner_recover");
        }
        if (realtimeClient == null) {
            emitRuntimeError("Realtime client unavailable");
            return;
        }
        prepareRealtimeOwnerPreempt(reason);
        realtimeMuted = config.realtimeMuteOnStart;
        AssistantVoiceConfig.saveRuntimeRealtimeMuted(this, realtimeMuted);
        updateState(STATE_REALTIME_CONNECTING, null);
        // Speakerphone preference is applied inside RealtimeClient via the audio router
        // (call mode defaults to quiet earpiece without it).
        realtimeClient.start(
            config.assistantBaseUrl,
            config.realtimeConversationId,
            config.realtimeListsInstanceId,
            config.preferredVoiceSessionId,
            config.realtimeMuteOnStart,
            controllerGeneration,
            audioRouter,
            config.realtimeSpeakerphone
        );
    }

    private void stopRealtimeCall(String reason) {
        if (realtimeClient != null) {
            realtimeClient.stop(reason);
        }
        releaseRealtimeWakeLock();
        // Owner fence returns to Thread immediately; client async teardown must not leave us
        // stuck in REALTIME_ACTIVE so the next start is ignored.
        stopRealtimeOwner(reason, isRealtimeCloseSuccessful(reason));
        updateState(resolveInactiveState(), null);
    }

    private void setRealtimeMuted(boolean muted) {
        realtimeMuted = muted;
        AssistantVoiceConfig.saveRuntimeRealtimeMuted(this, muted);
        if (realtimeClient != null) {
            realtimeClient.setMuted(muted);
        }
        refreshNotification();
        // Notify WebView so the mute FAB tracks notification-initiated toggles.
        broadcastStateChanged();
    }

    @SuppressWarnings("deprecation")
    private void acquireRealtimeWakeLock() {
        if (realtimeWakeLock != null && realtimeWakeLock.isHeld()) {
            return;
        }
        PowerManager powerManager = (PowerManager) getSystemService(POWER_SERVICE);
        if (powerManager == null) {
            return;
        }
        realtimeWakeLock = powerManager.newWakeLock(
            PowerManager.PARTIAL_WAKE_LOCK,
            "assistant:voice-realtime"
        );
        realtimeWakeLock.setReferenceCounted(false);
        // No fixed timeout: long background calls must not lose the lock after 1h.
        // Released generation-scoped in releaseRealtimeWakeLock()/stop paths.
        realtimeWakeLock.acquire();
    }

    private void releaseRealtimeWakeLock() {
        if (realtimeWakeLock != null && realtimeWakeLock.isHeld()) {
            try {
                realtimeWakeLock.release();
            } catch (Exception ignored) {
            }
        }
        realtimeWakeLock = null;
    }

    private void drainVoiceQueueIfPossible() {
        if (threadAdmissionPaused) {
            Log.d(TAG, "drainVoiceQueueIfPossible blocked reason=admission_paused " + describeRuntimeState());
            return;
        }
        String blockedReason = explainQueueDrainBlock();
        if (!blockedReason.isEmpty()) {
            Log.d(TAG, "drainVoiceQueueIfPossible blocked reason=" + blockedReason + " " + describeRuntimeState());
            return;
        }
        AssistantVoiceQueueItem next = queuedVoiceItems.remove(0);
        Log.d(TAG, "drainVoiceQueueIfPossible starting " + describeQueueItem(next));
        if (next.isListenOnly()) {
            activeQueueItem = next;
            if (next.requiresListenValidation()) {
                validateQueuedRecognitionAndMaybeStart(next.dedupKey());
                return;
            }
            startRecognition(next.sessionId, resolveQueueRecognitionReason(next));
            return;
        }
        beginQueuedPlayback(next);
    }

    private void syncAssistantSessionSubscriptions(
        List<String> previousSessionIds,
        List<String> nextSessionIds,
        boolean replaceExistingMasks
    ) {
        if (!assistantSocketConnected || assistantSocket == null) {
            assistantSubscribedSessionIds.clear();
            return;
        }

        LinkedHashSet<String> previous = normalizeSessionIdSet(previousSessionIds);
        LinkedHashSet<String> next = normalizeSessionIdSet(nextSessionIds);

        for (String sessionId : previous) {
            if (next.contains(sessionId)) {
                continue;
            }
            assistantSocket.send(AssistantVoiceSessionSocketProtocol.buildUnsubscribeMessage(sessionId));
            assistantSubscribedSessionIds.remove(sessionId);
        }

        for (String sessionId : next) {
            if (!replaceExistingMasks && previous.contains(sessionId) && assistantSubscribedSessionIds.contains(sessionId)) {
                continue;
            }
            assistantSocket.send(
                AssistantVoiceSessionSocketProtocol.buildSubscribeMessage(sessionId, config.audioMode)
            );
        }
    }

    private void refreshWatchedSessionsAsync() {
        mainHandler.post(() -> scheduleWatchedSessionsRefresh());
    }

    private void scheduleWatchedSessionsRefresh() {
        if (!config.isEnabled() || destroyed) {
            return;
        }
        if (watchedSessionRefreshInFlight) {
            watchedSessionRefreshPending = true;
            return;
        }
        watchedSessionRefreshInFlight = true;
        networkExecutor.execute(() -> {
            List<String> sessionIds = fetchWatchedSessionIds();
            mainHandler.post(() -> {
                try {
                    applyWatchedSessionIds(sessionIds);
                } finally {
                    finishWatchedSessionsRefresh();
                }
            });
        });
    }

    private void finishWatchedSessionsRefresh() {
        watchedSessionRefreshInFlight = false;
        if (!watchedSessionRefreshPending) {
            return;
        }
        watchedSessionRefreshPending = false;
        scheduleWatchedSessionsRefresh();
    }

    private List<String> fetchWatchedSessionIds() {
        try {
            JSONObject body = new JSONObject();
            String response = postJson(
                AssistantVoiceUrlUtils.assistantSessionListUrl(config.assistantBaseUrl),
                body
            );
            return parseWatchedSessionIds(response);
        } catch (Exception error) {
            Log.w(TAG, "Failed to refresh watched sessions", error);
            return config.watchedSessionIds;
        }
    }

    private List<String> parseWatchedSessionIds(String rawJson) {
        LinkedHashSet<String> sessionIds = new LinkedHashSet<>();
        try {
            JSONObject payload = new JSONObject(rawJson);
            JSONObject result =
                payload.has("result") && payload.optJSONObject("result") != null
                    ? payload.optJSONObject("result")
                    : payload;
            if (result == null) {
                return new ArrayList<>(sessionIds);
            }
            org.json.JSONArray sessions = result.optJSONArray("sessions");
            if (sessions == null) {
                return new ArrayList<>(sessionIds);
            }
            for (int index = 0; index < sessions.length(); index += 1) {
                JSONObject session = sessions.optJSONObject(index);
                if (session == null) {
                    continue;
                }
                String sessionId = trim(session.optString("sessionId"));
                if (!sessionId.isEmpty()) {
                    sessionIds.add(sessionId);
                }
            }
        } catch (Exception error) {
            Log.w(TAG, "Failed to parse watched session ids", error);
            return config.watchedSessionIds;
        }
        return new ArrayList<>(sessionIds);
    }

    private void applyWatchedSessionIds(List<String> sessionIds) {
        if (destroyed) {
            return;
        }
        LinkedHashSet<String> nextSessionIds = normalizeSessionIdSet(sessionIds);
        LinkedHashSet<String> previousSessionIds = normalizeSessionIdSet(config.watchedSessionIds);
        if (
            config.preferredVoiceSessionId.isEmpty()
            || nextSessionIds.contains(config.preferredVoiceSessionId)
        ) {
            if (previousSessionIds.equals(nextSessionIds)) {
                return;
            }
            config = config.withWatchedSessionIds(new ArrayList<>(nextSessionIds));
            AssistantVoiceConfig.save(this, config);
            syncAssistantSessionSubscriptions(
                new ArrayList<>(previousSessionIds),
                config.watchedSessionIds,
                false
            );
            return;
        }

        AssistantVoiceConfig updated = config
            .withWatchedSessionIds(new ArrayList<>(nextSessionIds))
            .withPreferredVoiceSessionId("");
        List<String> previous = config.watchedSessionIds;
        config = updated;
        AssistantVoiceConfig.save(this, updated);
        syncAssistantSessionSubscriptions(previous, updated.watchedSessionIds, false);
        refreshNotification();
    }

    private LinkedHashSet<String> normalizeSessionIdSet(List<String> sessionIds) {
        LinkedHashSet<String> normalized = new LinkedHashSet<>();
        if (sessionIds == null) {
            return normalized;
        }
        for (String sessionId : sessionIds) {
            String trimmed = trim(sessionId);
            if (!trimmed.isEmpty()) {
                normalized.add(trimmed);
            }
        }
        return normalized;
    }

    private boolean isWatchedSessionId(String sessionId) {
        String expected = trim(sessionId);
        if (expected.isEmpty()) {
            return false;
        }
        for (String watchedSessionId : config.watchedSessionIds) {
            if (expected.equals(trim(watchedSessionId))) {
                return true;
            }
        }
        return false;
    }

    private void handleTtsEnd(String requestId, String status, String error) {
        boolean matchesActiveRequest = requestId.equals(activeTtsRequestId);
        boolean matchesManualPreemptStop = requestId.equals(pendingManualPreemptStopRequestId);
        if (!matchesActiveRequest && !matchesManualPreemptStop) {
            Log.d(
                TAG,
                "ignoring speech_end requestId=" + requestId
                    + " active=" + activeTtsRequestId
                    + " pendingPreemptStop=" + pendingManualPreemptStopRequestId
            );
            return;
        }
        if (threadAdmissionPaused && !matchesManualPreemptStop && activeMediaGeneration != controllerGeneration) {
            Log.d(
                TAG,
                "ignoring speech_end stale generation requestId=" + requestId
                    + " mediaGeneration=" + activeMediaGeneration
                    + " controllerGeneration=" + controllerGeneration
            );
            return;
        }
        boolean startsListening =
            activeQueueItem != null
                ? activeQueueItem.startsListeningAfterPlayback()
                : AssistantVoiceInteractionRules.shouldStartRecognitionAfterPlayback(
                    activePromptToolName,
                    config.autoListenEnabled
                );
        Log.d(
            TAG,
            "handleTtsEnd requestId=" + requestId
                + " status=" + safe(status)
                + " error=" + safe(error)
                + " startsListening=" + startsListening
                + " activeQueueItem=" + describeQueueItem(activeQueueItem)
        );
        JSONObject details = AssistantVoiceEventLog.details();
        AssistantVoiceEventLog.put(details, "requestId", safe(requestId));
        AssistantVoiceEventLog.put(details, "status", safe(status));
        AssistantVoiceEventLog.put(details, "error", safe(error));
        AssistantVoiceEventLog.put(details, "startsListening", startsListening);
        AssistantVoiceEventLog.put(details, "textLength", activeTtsTextLength);
        AssistantVoiceEventLog.put(details, "sampleRate", activeTtsSampleRate);
        AssistantVoiceEventLog.put(details, "audioChunkCount", activeTtsAudioChunkCount);
        AssistantVoiceEventLog.put(details, "audioBytes", activeTtsAudioBytes);
        recordVoiceEvent("tts_end", details);
        if (matchesManualPreemptStop && !matchesActiveRequest) {
            pendingManualPreemptStopRequestId = "";
            mainHandler.removeCallbacks(manualPreemptStopTimeoutRunnable);
            enqueuePendingManualPreemptQueueItem("speech_end:" + safe(status));
            return;
        }
        activeTtsRequestId = "";

        if ("completed".equals(status)) {
            pendingPlaybackDrainRequestId = requestId;
            pendingPlaybackDrainStartsListening = startsListening;
            schedulePlaybackDrainTimeout(
                requestId,
                activeTtsAudioBytes,
                activeTtsSampleRate
            );
            player.finishStream(requestId);
            return;
        }

        player.stop();
        clearPlaybackDrainTimeout(requestId);
        pendingPlaybackDrainRequestId = "";
        pendingPlaybackDrainStartsListening = false;
        clearActivePromptContext();
        finishActiveQueueItem(true);
        if ("failed".equals(status)) {
            emitRuntimeError(
                error.isEmpty() ? "Voice playback failed" : "Voice playback failed: " + error
            );
        }
        if (!hasActiveInteraction()) {
            updateState(resolveInactiveState(), null);
        }
    }

    private void handlePlaybackDrained(String requestId) {
        clearPlaybackDrainTimeout(requestId);
        String completionCueRequestId = extractRecognitionCompletionCueRequestId(requestId);
        if (!completionCueRequestId.isEmpty()) {
            if (!requestId.equals(trim(pendingRecognitionCompletionCuePlaybackRequestId))) {
                return;
            }
            handleRecognitionCompletionCueFinished(requestId, "");
            return;
        }
        String failureRetrySessionId = extractRecognitionFailureRetrySessionId(requestId);
        if (!failureRetrySessionId.isEmpty()) {
            if (!failureRetrySessionId.equals(trim(pendingRecognitionFailureRetrySessionId))) {
                return;
            }
            pendingRecognitionFailureRetrySessionId = "";
            JSONObject details = AssistantVoiceEventLog.details();
            AssistantVoiceEventLog.put(details, "requestId", safe(requestId));
            AssistantVoiceEventLog.put(details, "sessionId", safe(failureRetrySessionId));
            recordVoiceEvent("recognition_retry_start", details);
            startRecognition(failureRetrySessionId, "empty_transcript_retry");
            return;
        }
        String recognitionRequestId = extractRecognitionArmingCueRequestId(requestId);
        if (!recognitionRequestId.isEmpty()) {
            if (!shouldStartRecognitionAfterArmingCue(
                pendingRecognitionArmingCueRequestId,
                requestId
            )) {
                return;
            }
            mainHandler.postDelayed(
                () -> {
                    if (!recognitionRequestId.equals(pendingRecognitionArmingCueRequestId)) {
                        return;
                    }
                    startRecognitionCapture(recognitionRequestId);
                },
                RECOGNITION_CUE_POST_ARMING_DELAY_MS
            );
            return;
        }
        if (!requestId.equals(pendingPlaybackDrainRequestId)) {
            return;
        }
        boolean shouldStartListening = pendingPlaybackDrainStartsListening;
        pendingPlaybackDrainRequestId = "";
        pendingPlaybackDrainStartsListening = false;
        if (shouldStartListening) {
            if (activeQueueItem == null) {
                Log.d(
                    TAG,
                    "handlePlaybackDrained starting recognition for prompt sessionId="
                        + safe(activeVoiceSessionId)
                );
                startRecognition(activeVoiceSessionId, "playback_completion");
                return;
            }
            JSONObject details = AssistantVoiceEventLog.details();
            AssistantVoiceEventLog.put(details, "requestId", safe(requestId));
            AssistantVoiceEventLog.put(details, "queueItem", describeQueueItem(activeQueueItem));
            recordVoiceEvent("playback_drained_queue_validation", details);
            validateQueuedRecognitionAndMaybeStart(requestId);
            return;
        }
        clearActivePromptContext();
        finishActiveQueueItem(true);
        if (!hasActiveInteraction()) {
            updateState(resolveInactiveState(), null);
        }
    }

    private void handleSttResult(String requestId, boolean success, boolean canceled,
        String text, String error, int durationMs) {
        if (!requestId.equals(activeSttRequestId)) {
            Log.d(TAG, "ignoring recognition_result requestId=" + requestId + " active=" + activeSttRequestId);
            return;
        }

        String sessionId = resolveRecognitionSubmitSessionId(activeVoiceSessionId);
        cancelRecognition(requestId);
        text = trim(text);
        boolean localStopCommand = shouldHandleRecognizedStopCommand(
            success,
            text,
            config.recognizeStopCommandEnabled
        );
        boolean shouldRetryAfterFailure = shouldRetryRecognitionAfterEmptyTranscript(
            success,
            canceled,
            error,
            sessionId
        );
        boolean positiveCue = shouldUsePositiveRecognitionCue(success, text);
        boolean captureAlreadyStopped =
            !requestId.equals(microphoneRequestId)
            || shouldScheduleQueuedRecognitionCompletionCueAfterResult(
                stoppedRecognitionRequestId,
                requestId
            );

        activeSttRequestId = "";
        queueRecognitionCompletionCue(
            requestId,
            positiveCue && !localStopCommand,
            shouldRetryAfterFailure
                ? buildRecognitionFailureRetryCueRequestId(sessionId)
                : ""
        );
        if (captureAlreadyStopped) {
            stoppedRecognitionRequestId = "";
            player.endRecognitionCaptureFocus();
            scheduleQueuedRecognitionCompletionCueIfNeeded(requestId);
        } else if (micStreamer != null) {
            finishedSttRequestId = requestId;
            micStreamer.stop(requestId);
        }

        Log.d(
            TAG,
            "handleSttResult requestId=" + requestId
                + " success=" + success
                + " canceled=" + canceled
                + " textLength=" + text.length()
                + " durationMs=" + durationMs
                + " sessionId=" + sessionId
                + " localStopCommand=" + localStopCommand
                + " error=" + error
        );
        JSONObject details = AssistantVoiceEventLog.details();
        AssistantVoiceEventLog.put(details, "requestId", safe(requestId));
        AssistantVoiceEventLog.put(details, "sessionId", safe(sessionId));
        AssistantVoiceEventLog.put(details, "success", success);
        AssistantVoiceEventLog.put(details, "canceled", canceled);
        AssistantVoiceEventLog.put(details, "textLength", text.length());
        AssistantVoiceEventLog.put(details, "durationMs", durationMs);
        AssistantVoiceEventLog.put(details, "localStopCommand", localStopCommand);
        AssistantVoiceEventLog.put(details, "error", safe(error));
        recordVoiceEvent("stt_result", details);

        clearActivePromptContext();
        if (shouldBlockQueueDuringRecognitionSubmit(config.audioMode, sessionId, positiveCue)) {
            beginPendingRecognitionSubmit(sessionId);
        }
        finishActiveQueueItem(true);
        if (!hasActiveInteraction()) {
            updateState(resolveInactiveState(), null);
        }

        if (localStopCommand) {
            return;
        }
        if (positiveCue && !sessionId.isEmpty()) {
            submitRecognizedSpeech(sessionId, text, durationMs);
            return;
        }
        if (shouldRetryAfterFailure) {
            JSONObject retryDetails = AssistantVoiceEventLog.details();
            AssistantVoiceEventLog.put(retryDetails, "requestId", safe(requestId));
            AssistantVoiceEventLog.put(retryDetails, "sessionId", safe(sessionId));
            AssistantVoiceEventLog.put(retryDetails, "error", safe(error));
            recordVoiceEvent("recognition_retry_scheduled", retryDetails);
            return;
        }
        if (!canceled) {
            emitRuntimeError(describeSttFailure(error));
        }
    }

    private String describeSttFailure(String error) {
        if (error == null) {
            return "Voice recognition failed";
        }
        switch (error.trim()) {
            case "empty_transcript":
                return "Voice recognition returned an empty transcript";
            case "no_usable_speech":
                return "Voice recognition did not detect usable speech";
            case "Recognition audio payload is empty":
                return "Voice recognition captured empty audio";
            case "canceled":
                return "Voice recognition was canceled";
            default:
                return describeSpeechFailure(error);
        }
    }

    static String describeSpeechFailure(String code) {
        switch (trim(code)) {
            case "speech_authentication_failed":
                return "The speech server rejected the token. Manage the token in Voice settings.";
            case "speech_server_configuration_unsupported":
            case "speech_discovery_invalid":
            case "speech_invalid_base_url":
            case "recognition_session_timing_unsupported":
                return "The speech server does not support the selected configuration. Check its models and API root.";
            case "speech_rate_limited":
            case "speech_request_limit":
                return "The speech server is busy. Try again shortly.";
            case "speech_discovery_unavailable":
            case "speech_network_error":
            case "speech_service_unavailable":
            case "recognition_network_error":
            case "recognition_disconnected":
                return "The speech server connection failed. Check the API root and network connection.";
            case "speech_timeout":
            case "speech_discovery_timeout":
            case "recognition_handshake_timeout":
            case "recognition_result_timeout":
            case "recognition_idle_timeout":
            case "recognition_session_expired":
                return "The speech server did not finish in time. Try recording again.";
            case "recognition_buffer_limit":
            case "recognition_transport_overflow":
            case "recognition_message_limit":
            case "speech_duration_limit":
            case "speech_invalid_input":
                return "The speech exceeded the supported size or duration.";
            case "microphone_read_failed":
            case "microphone_capture_failed":
            case "Microphone capture is unavailable":
            case "Microphone capture timed out":
                return "Microphone capture failed. Check microphone permissions and the selected input device.";
            case "Audio focus is unavailable":
                return "Microphone access is busy. Stop other audio and try again.";
            default:
                return "Speech processing failed. Check Voice settings and try again.";
        }
    }

    private void beginQueuedPlayback(AssistantVoiceQueueItem item) {
        if (item == null) {
            Log.d(TAG, "beginQueuedPlayback skipped item=<null>");
            return;
        }
        if (!config.isEnabled()) {
            Log.d(TAG, "beginQueuedPlayback skipped voice mode disabled " + describeQueueItem(item));
            return;
        }
        if (hasActiveInteraction()) {
            Log.d(TAG, "beginQueuedPlayback skipped active interaction " + describeRuntimeState());
            return;
        }
        if (!item.hasSpeech()) {
            Log.d(TAG, "beginQueuedPlayback skipped no speech " + describeQueueItem(item));
            return;
        }
        if (!speechReady) {
            Log.d(TAG, "beginQueuedPlayback waiting for speech server " + describeQueueItem(item));
            return;
        }

        String requestId = UUID.randomUUID().toString();
        Log.d(
            TAG,
            "beginQueuedPlayback requestId=" + requestId
                + " " + describeQueueItem(item)
        );
        JSONObject details = AssistantVoiceEventLog.details();
        AssistantVoiceEventLog.put(details, "requestId", safe(requestId));
        AssistantVoiceEventLog.put(details, "queueItem", describeQueueItem(item));
        AssistantVoiceEventLog.put(details, "textLength", trim(item.spokenText).length());
        recordVoiceEvent("tts_begin", details);
        admitThreadMediaGeneration();
        activeQueueItem = item;
        activeVoiceSessionId = item.sessionId;
        activePromptToolName = item.executionMode;
        activeTtsRequestId = requestId;
        activeTtsTextLength = trim(item.spokenText).length();
        activeTtsAudioChunkCount = 0;
        activeTtsAudioBytes = 0;
        activeTtsSampleRate = 0;
        pendingPlaybackDrainRequestId = "";
        pendingPlaybackDrainStartsListening = false;
        if (STATE_SPEAKING.equals(runtimeState)) {
            syncRuntimeSnapshot(true);
        }
        player.startStream(requestId);
        updateState(STATE_SPEAKING, null);

        speechPlayback = speechClient.speak(item.spokenText, new AssistantSpeechClient.SpeechListener() {
            @Override public void pcm(byte[] chunk, int sampleRate) {
                // This callback runs on the HTTP producer. AudioTrack backpressure bounds
                // queued PCM and cancellation releases a producer waiting for capacity.
                if (!player.writeStreamPcm(requestId, chunk, sampleRate)) return;
                mainHandler.post(() -> {
                    if (!requestId.equals(activeTtsRequestId) || destroyed) return;
                    activeTtsSampleRate = sampleRate;
                    activeTtsAudioChunkCount++;
                    activeTtsAudioBytes += chunk.length;
                });
            }
            @Override public void completed() {
                mainHandler.post(() -> {
                    if (!requestId.equals(activeTtsRequestId) || destroyed) return;
                    speechPlayback = null;
                    handleTtsEnd(requestId, "completed", "");
                });
            }
            @Override public void failed(String message) {
                mainHandler.post(() -> {
                    if (!requestId.equals(activeTtsRequestId) || destroyed) return;
                    speechPlayback = null;
                    handleTtsEnd(requestId, "failed", describeSpeechFailure(message));
                });
            }
        });
    }

    private void stopCurrentInteraction(boolean transitionToRecognition, String reason) {
        String ttsRequestId = activeTtsRequestId;
        String listeningRequestId = activeSttRequestId;
        String speakingSessionId = activeVoiceSessionId;
        AssistantVoiceQueueItem interruptedQueueItem = activeQueueItem;
        Log.d(
            TAG,
            "stopCurrentInteraction reason=" + reason
                + " transitionToRecognition=" + transitionToRecognition
                + " ttsRequestId=" + safe(ttsRequestId)
                + " sttRequestId=" + safe(listeningRequestId)
                + " activeSessionId=" + safe(speakingSessionId)
                + " activeQueueItem=" + describeQueueItem(interruptedQueueItem)
        );
        JSONObject details = AssistantVoiceEventLog.details();
        AssistantVoiceEventLog.put(details, "reason", safe(reason));
        AssistantVoiceEventLog.put(details, "transitionToRecognition", transitionToRecognition);
        AssistantVoiceEventLog.put(details, "ttsRequestId", safe(ttsRequestId));
        AssistantVoiceEventLog.put(details, "sttRequestId", safe(listeningRequestId));
        AssistantVoiceEventLog.put(details, "activeSessionId", safe(speakingSessionId));
        AssistantVoiceEventLog.put(details, "interruptedQueueItem", describeQueueItem(interruptedQueueItem));
        recordVoiceEvent("stop_current_interaction", details);
        boolean playManualStopCue =
            "manual_stop".equals(reason) && !listeningRequestId.isEmpty();
        boolean pendingArmingCue =
            listeningRequestId.equals(pendingRecognitionArmingCueRequestId);

        activeTtsRequestId = "";
        pendingPlaybackDrainRequestId = "";
        pendingPlaybackDrainStartsListening = false;
        clearPlaybackDrainTimeout("");
        pendingRecognitionArmingCueRequestId = "";
        player.stop();

        if (!ttsRequestId.isEmpty()) {
            if ("manual_notification_preempt".equals(reason)) {
                pendingManualPreemptStopRequestId = ttsRequestId;
                mainHandler.removeCallbacks(manualPreemptStopTimeoutRunnable);
                mainHandler.postDelayed(
                    manualPreemptStopTimeoutRunnable,
                    MANUAL_PREEMPT_STOP_TIMEOUT_MS
                );
            } else {
                clearPendingManualPreemptState("stop_current_interaction:" + reason);
            }
            cancelSpeechPlayback(ttsRequestId);
        } else if (!"manual_notification_preempt".equals(reason)) {
            clearPendingManualPreemptState("stop_current_interaction_no_tts:" + reason);
        }

        if (!listeningRequestId.isEmpty()) {
            activeSttRequestId = "";
            if (playManualStopCue) {
                if (pendingArmingCue || !listeningRequestId.equals(microphoneRequestId)) {
                    playRecognitionCompletionCueIfNeeded(false);
                } else {
                    queueRecognitionCompletionCue(listeningRequestId, false);
                }
            }
            if (micStreamer != null) {
                micStreamer.stop(listeningRequestId);
            }
            cancelRecognition(listeningRequestId);
        }

        if (transitionToRecognition && !speakingSessionId.isEmpty()) {
            boolean allowPromptFollowup =
                interruptedQueueItem != null
                    ? interruptedQueueItem.startsListeningAfterPlayback()
                        || "manual_listen".equals(reason)
                    : AssistantVoiceInteractionRules.shouldStartRecognitionAfterManualStop(
                        activePromptToolName,
                        "manual_listen".equals(reason),
                        config.autoListenEnabled
                    );
            if (allowPromptFollowup) {
                activeQueueItem = interruptedQueueItem != null ? interruptedQueueItem : activeQueueItem;
                startRecognition(speakingSessionId, reason);
                return;
            }
        }

        clearActivePromptContext();
        boolean shouldDrainQueue = shouldDrainQueueAfterStop(reason);
        finishActiveQueueItem(shouldDrainQueue);
        if (!hasActiveInteraction()) {
            updateState(resolveInactiveState(), null);
        }
    }

    private void startManualListen(String requestedSessionId) {
        String targetSessionId = trim(requestedSessionId);
        if (targetSessionId.isEmpty()) {
            targetSessionId = config.preferredVoiceSessionId;
        }
        if (!config.isEnabled() || targetSessionId.isEmpty()) {
            Log.d(
                TAG,
                "startManualListen skipped enabled=" + config.isEnabled()
                    + " manualMode=" + config.isManualMode()
                    + " requestedSessionId=" + safe(requestedSessionId)
                    + " targetSessionId=" + safe(targetSessionId)
            );
            JSONObject details = AssistantVoiceEventLog.details();
            AssistantVoiceEventLog.put(details, "requestedSessionId", safe(requestedSessionId));
            AssistantVoiceEventLog.put(details, "targetSessionId", safe(targetSessionId));
            AssistantVoiceEventLog.put(details, "manualMode", config.isManualMode());
            recordVoiceEvent("manual_listen_skipped", details);
            return;
        }
        if (isPromptPlaybackActive()) {
            Log.d(TAG, "startManualListen interrupting active playback targetSessionId=" + targetSessionId);
            JSONObject details = AssistantVoiceEventLog.details();
            AssistantVoiceEventLog.put(details, "targetSessionId", safe(targetSessionId));
            recordVoiceEvent("manual_listen_interrupt_playback", details);
            stopCurrentInteraction(true, "manual_listen");
            return;
        }
        if (!activeSttRequestId.isEmpty()) {
            Log.d(TAG, "startManualListen skipped activeSttRequestId=" + activeSttRequestId);
            JSONObject details = AssistantVoiceEventLog.details();
            AssistantVoiceEventLog.put(details, "targetSessionId", safe(targetSessionId));
            AssistantVoiceEventLog.put(details, "activeSttRequestId", safe(activeSttRequestId));
            recordVoiceEvent("manual_listen_skipped_active_stt", details);
            return;
        }
        Log.d(TAG, "startManualListen starting targetSessionId=" + targetSessionId);
        JSONObject details = AssistantVoiceEventLog.details();
        AssistantVoiceEventLog.put(details, "targetSessionId", safe(targetSessionId));
        recordVoiceEvent("manual_listen_start", details);
        startRecognition(targetSessionId, "manual_listen");
    }

    private void startRecognition(String sessionId, String reason) {
        if (sessionId == null || sessionId.trim().isEmpty()) {
            Log.d(TAG, "startRecognition skipped empty sessionId reason=" + reason);
            JSONObject details = AssistantVoiceEventLog.details();
            AssistantVoiceEventLog.put(details, "reason", safe(reason));
            recordVoiceEvent("recognition_start_skipped_empty_session", details);
            return;
        }
        if (!config.isEnabled() || !speechReady || speechClient == null) {
            updateState(STATE_ERROR, "Speech server is not ready. Check Voice settings.");
            return;
        }
        if (!activeSttRequestId.isEmpty()) {
            Log.d(TAG, "startRecognition skipped activeSttRequestId=" + activeSttRequestId + " reason=" + reason);
            JSONObject details = AssistantVoiceEventLog.details();
            AssistantVoiceEventLog.put(details, "sessionId", trim(sessionId));
            AssistantVoiceEventLog.put(details, "reason", safe(reason));
            AssistantVoiceEventLog.put(details, "activeSttRequestId", safe(activeSttRequestId));
            recordVoiceEvent("recognition_start_skipped_active_stt", details);
            return;
        }

        String requestId = UUID.randomUUID().toString();
        admitThreadMediaGeneration();
        activeVoiceSessionId = sessionId.trim();
        activePromptToolName = "manual_listen".equals(reason) ? "voice_manual" : activePromptToolName;
        activeSttRequestId = requestId;
        resetRecognitionCueState();
        Log.d(TAG, "startRecognition requestId=" + requestId + " sessionId=" + activeVoiceSessionId + " reason=" + reason);
        JSONObject details = AssistantVoiceEventLog.details();
        AssistantVoiceEventLog.put(details, "requestId", safe(requestId));
        AssistantVoiceEventLog.put(details, "sessionId", safe(activeVoiceSessionId));
        AssistantVoiceEventLog.put(details, "reason", safe(reason));
        recordVoiceEvent("recognition_start", details);

        if (micStreamer == null) {
            activeSttRequestId = "";
            playRecognitionCompletionCueIfNeeded(false);
            resetRecognitionCueState();
            clearActivePromptContext();
            updateState(resolveInactiveState(), null);
            emitRuntimeError("Microphone capture is unavailable");
            return;
        }

        // Recognition owns the Stop control while discovery and the session handshake run.
        updateState(STATE_LISTENING, null);
        recognitionCommitted = false;
        recognition = speechClient.recognize(new AssistantSpeechClient.RecognitionListener() {
            @Override public void ready() {
                mainHandler.post(() -> {
                    if (!requestId.equals(activeSttRequestId) || destroyed || recognition == null) return;
                    capturePolicy = new AssistantSpeechCapturePolicy(config.recognitionStartTimeoutMs,
                        config.recognitionCompletionTimeoutMs, config.recognitionEndSilenceMs,
                        recognition.maxBufferBytes());
                    pendingRecognitionArmingCueRequestId = requestId;
                    if (!playRecognitionReadyCueIfNeeded()) {
                        pendingRecognitionArmingCueRequestId = "";
                        startRecognitionCapture(requestId);
                    }
                });
            }
            @Override public void completed(String text, int durationMs) {
                mainHandler.post(() -> {
                    if (!requestId.equals(activeSttRequestId) || destroyed) return;
                    handleSttResult(requestId, !trim(text).isEmpty(), false, text,
                        trim(text).isEmpty() ? "empty_transcript" : "", durationMs);
                });
            }
            @Override public void failed(String message) {
                mainHandler.post(() -> {
                    if (!requestId.equals(activeSttRequestId) || destroyed) return;
                    handleSttResult(requestId, false, false, "", message, 0);
                });
            }
        });
    }

    private void startRecognitionCapture(String requestId) {
        if (!requestId.equals(activeSttRequestId) || micStreamer == null) {
            Log.d(
                TAG,
                "startRecognitionCapture skipped requestId=" + safe(requestId)
                    + " activeSttRequestId=" + safe(activeSttRequestId)
                    + " micStreamerPresent=" + (micStreamer != null)
            );
            return;
        }

        pendingRecognitionArmingCueRequestId = "";
        if (recognition == null || capturePolicy == null) return;
        final AssistantSpeechClient.Recognition currentRecognition = recognition;
        final AssistantSpeechCapturePolicy currentPolicy = capturePolicy;
        final java.util.concurrent.atomic.AtomicBoolean ended = new java.util.concurrent.atomic.AtomicBoolean();
        if (!player.beginRecognitionCaptureFocus()) {
            handleSttResult(requestId, false, false, "", "Audio focus is unavailable", 0);
            return;
        }
        captureTimeout = () -> {
            if (requestId.equals(activeSttRequestId) && !recognitionCommitted) {
                handleSttResult(requestId, false, false, "", "Microphone capture timed out", 0);
            }
        };
        mainHandler.postDelayed(captureTimeout,
            Math.min(120000L, currentRecognition.maxBufferBytes() * 1000L / 48000L + 30000L));
        microphoneRequestId = requestId;
        boolean started = micStreamer.start(requestId, new AssistantVoiceMicStreamer.Listener() {
            @Override
            public void onStarted(int sampleRate, int channels, String encoding) {
                mainHandler.post(() -> handleMicCaptureStarted(
                    requestId,
                    sampleRate,
                    channels,
                    encoding
                ));
            }

            @Override
            public void onChunk(byte[] chunk) {
                if (ended.get()) return;
                AssistantSpeechCapturePolicy.End endpoint = currentPolicy.accept(chunk);
                int accepted = currentPolicy.acceptedBytes();
                if (accepted > 0 && !currentRecognition.append(
                    accepted == chunk.length ? chunk : java.util.Arrays.copyOf(chunk, accepted))) {
                    ended.set(true);
                    mainHandler.post(() -> {
                        if (!requestId.equals(activeSttRequestId)) return;
                        handleSttResult(requestId, false, false, "", "Speech upload failed", 0);
                    });
                    return;
                }
                if (endpoint != AssistantSpeechCapturePolicy.End.CONTINUE && ended.compareAndSet(false, true)) {
                    mainHandler.post(() -> {
                        if (!requestId.equals(activeSttRequestId)) return;
                        micStreamer.stop(requestId);
                    });
                }
            }

            @Override
            public void onError(String message) {
                ended.set(true);
                mainHandler.post(() -> {
                    if (requestId.equals(activeSttRequestId))
                        handleSttResult(requestId, false, false, "", message, 0);
                });
            }

            @Override
            public void onStopped() {
                ended.set(true);
                mainHandler.post(() -> handleMicCaptureStopped(requestId));
            }
        });

        if (!started) {
            microphoneRequestId = "";
            Log.w(TAG, "startRecognitionCapture failed requestId=" + requestId);
            handleSttResult(requestId, false, false, "", "Microphone capture is unavailable", 0);
        }
    }

    private void cancelSpeechPlayback(String requestId) {
        if (speechPlayback != null) speechPlayback.cancel();
        speechPlayback = null;
        // Cancellation is local and final. The server has no separate stop route.
        if (requestId.equals(pendingManualPreemptStopRequestId)) {
            // Advance after stopCurrentInteraction has released the old queue owner.
            mainHandler.post(() -> {
                if (destroyed || !requestId.equals(pendingManualPreemptStopRequestId)) return;
                pendingManualPreemptStopRequestId = "";
                mainHandler.removeCallbacks(manualPreemptStopTimeoutRunnable);
                enqueuePendingManualPreemptQueueItem("speech_cancelled");
            });
        }
    }

    private void cancelAllDurableNotifications() {
        if (durableNotifications.isEmpty()) {
            return;
        }
        List<String> notificationIds = new ArrayList<>(durableNotifications.keySet());
        for (String notificationId : notificationIds) {
            cancelDurableNotification(notificationId);
        }
        durableNotifications.clear();
        durableNotificationMutationVersion += 1;
    }

    private void cancelRecognition(String requestId) {
        if (captureTimeout != null) mainHandler.removeCallbacks(captureTimeout);
        captureTimeout = null;
        if (recognition != null) recognition.cancel();
        recognition = null;
        capturePolicy = null;
    }

    private void commitRecognition(String requestId) {
        if (!requestId.equals(activeSttRequestId) || recognition == null || recognitionCommitted) return;
        if (capturePolicy == null || !capturePolicy.sawSpeech()) {
            handleSttResult(requestId, false, false, "", "no_usable_speech", 0);
            return;
        }
        recognitionCommitted = true;
        if (captureTimeout != null) mainHandler.removeCallbacks(captureTimeout);
        captureTimeout = null;
        recognition.commit();
    }

    private void handleMicCaptureStarted(
        String requestId,
        int sampleRate,
        int channels,
        String encoding
    ) {
        if (!requestId.equals(activeSttRequestId)) {
            return;
        }
        Log.d(
            TAG,
            "handleMicCaptureStarted requestId=" + requestId
                + " sampleRate=" + sampleRate
                + " channels=" + channels
                + " encoding=" + safe(encoding)
                + " startTimeoutMs=" + config.recognitionStartTimeoutMs
                + " completionTimeoutMs=" + config.recognitionCompletionTimeoutMs
                + " endSilenceMs=" + config.recognitionEndSilenceMs
        );
        JSONObject details = AssistantVoiceEventLog.details();
        AssistantVoiceEventLog.put(details, "requestId", safe(requestId));
        AssistantVoiceEventLog.put(details, "sampleRate", sampleRate);
        AssistantVoiceEventLog.put(details, "channels", channels);
        AssistantVoiceEventLog.put(details, "encoding", safe(encoding));
        recordVoiceEvent("mic_capture_started", details);
        updateState(STATE_LISTENING, null);

    }

    private void handleMicCaptureStopped(String requestId) {
        Log.d(TAG, "handleMicCaptureStopped requestId=" + safe(requestId) + " active=" + safe(activeSttRequestId));
        JSONObject details = AssistantVoiceEventLog.details();
        AssistantVoiceEventLog.put(details, "requestId", safe(requestId));
        AssistantVoiceEventLog.put(details, "activeSttRequestId", safe(activeSttRequestId));
        recordVoiceEvent("mic_capture_stopped", details);
        if (!activeSttRequestId.isEmpty() && !requestId.equals(activeSttRequestId)) return;
        if (requestId.equals(microphoneRequestId)) microphoneRequestId = "";
        stoppedRecognitionRequestId = trim(requestId);
        player.endRecognitionCaptureFocus();
        if (scheduleQueuedRecognitionCompletionCueIfNeeded(requestId)) {
            stoppedRecognitionRequestId = "";
        }
        if (requestId != null && requestId.equals(finishedSttRequestId)) {
            Log.d(TAG, "skip recognition_commit for completed requestId=" + requestId);
            finishedSttRequestId = "";
            return;
        }
        if (!AssistantVoiceInteractionRules.shouldSendSttEndAfterMicStops(activeSttRequestId, requestId)) {
            Log.d(TAG, "skip recognition_commit for inactive requestId=" + requestId + " active=" + activeSttRequestId);
            return;
        }
        Log.d(TAG, "send recognition_commit requestId=" + requestId);
        commitRecognition(requestId);
    }

    private void submitRecognizedSpeech(String sessionId, String text, int durationMs) {
        Log.d(TAG, "submitRecognizedSpeech sessionId=" + sessionId + " textLength=" + text.length() + " durationMs=" + durationMs);
        JSONObject details = AssistantVoiceEventLog.details();
        AssistantVoiceEventLog.put(details, "sessionId", safe(sessionId));
        AssistantVoiceEventLog.put(details, "textLength", text.length());
        AssistantVoiceEventLog.put(details, "durationMs", durationMs);
        recordVoiceEvent("recognition_submit", details);
        networkExecutor.execute(() -> {
            try {
                String content = text;
                if (config.inputContextEnabled && !config.inputContextLine.isEmpty()) {
                    content = config.inputContextLine + "\n" + text;
                }
                JSONObject body = new JSONObject();
                body.put("sessionId", sessionId);
                body.put("content", content);
                body.put("mode", "async");
                body.put("inputType", "audio");
                body.put("durationMs", durationMs);
                body.put("turnOriginId", AssistantVoiceTurnOrigin.get());
                postJson(AssistantVoiceUrlUtils.assistantSessionMessageUrl(config.assistantBaseUrl), body);
                recordVoiceEvent("recognition_submit_sent", details);
                mainHandler.post(() -> clearPendingRecognitionSubmit("submit_sent", true));
            } catch (Exception error) {
                Log.w(TAG, "submitRecognizedSpeech failed", error);
                JSONObject errorDetails = AssistantVoiceEventLog.details();
                AssistantVoiceEventLog.put(errorDetails, "sessionId", safe(sessionId));
                AssistantVoiceEventLog.put(errorDetails, "textLength", text.length());
                AssistantVoiceEventLog.put(errorDetails, "durationMs", durationMs);
                AssistantVoiceEventLog.put(errorDetails, "error", safe(error.getMessage()));
                recordVoiceEvent("recognition_submit_failed", errorDetails);
                mainHandler.post(() -> {
                    clearPendingRecognitionSubmit("submit_failed", true);
                    emitRuntimeError("Failed to submit recognized speech");
                });
            }
        });
    }

    static String resolveRecognitionSubmitSessionId(String activeSessionId) {
        return trim(activeSessionId);
    }

    static boolean shouldRetargetActiveRecognition(
        String previousSelectedSessionId,
        String updatedSelectedSessionId,
        String activeSttRequestId,
        String activePromptToolName
    ) {
        if (trim(activeSttRequestId).isEmpty()) {
            return false;
        }
        String normalizedActivePromptToolName = trim(activePromptToolName);
        if (
            !normalizedActivePromptToolName.isEmpty()
                && !"voice_manual".equals(normalizedActivePromptToolName)
                && !"speak_then_listen".equals(normalizedActivePromptToolName)
        ) {
            return false;
        }
        String normalizedUpdatedSelectedSessionId = trim(updatedSelectedSessionId);
        if (normalizedUpdatedSelectedSessionId.isEmpty()) {
            return false;
        }
        return !normalizedUpdatedSelectedSessionId.equals(trim(previousSelectedSessionId));
    }

    private void retargetActiveRecognition(String sessionId) {
        String normalizedSessionId = trim(sessionId);
        if (
            !shouldRetargetActiveRecognition(
                activeVoiceSessionId,
                normalizedSessionId,
                activeSttRequestId,
                activePromptToolName
            )
        ) {
            return;
        }
        String previousSessionId = activeVoiceSessionId;
        activeVoiceSessionId = normalizedSessionId;
        JSONObject details = AssistantVoiceEventLog.details();
        AssistantVoiceEventLog.put(details, "previousSelectedSessionId", safe(previousSessionId));
        AssistantVoiceEventLog.put(details, "updatedSelectedSessionId", safe(normalizedSessionId));
        AssistantVoiceEventLog.put(details, "activeSttRequestId", safe(activeSttRequestId));
        recordVoiceEvent("active_recognition_retarget", details);
        syncRuntimeSnapshot(true);
    }

    private void finishActiveQueueItem(boolean drainQueue) {
        activeQueueItem = null;
        if (drainQueue) {
            drainVoiceQueueIfPossible();
        }
    }

    static String resolveQueueRecognitionReason(AssistantVoiceQueueItem item) {
        if (item != null && item.manual) {
            return "manual_notification_mic";
        }
        if (isManualAutoListenQueueItem(item)) {
            return "manual_auto_listen";
        }
        return "playback_completion";
    }

    static boolean isManualAutoListenQueueItem(AssistantVoiceQueueItem item) {
        return item != null
            && item.isListenOnly()
            && !item.manual
            && (
                "manual_auto_listen".equals(item.notificationKind)
                    || item.isSessionAttention()
                    || item.isTurnSettledAutoListen()
            );
    }

    static boolean shouldDedupManualAutoListenQueueItem(
        AssistantVoiceQueueItem incoming,
        AssistantVoiceQueueItem existing
    ) {
        return isManualAutoListenQueueItem(incoming)
            && isManualAutoListenQueueItem(existing)
            && !incoming.sessionId.isEmpty()
            && incoming.sessionId.equals(existing.sessionId);
    }

    private void validateQueuedRecognitionAndMaybeStart(String requestId) {
        AssistantVoiceQueueItem queueItem = activeQueueItem;
        if (queueItem == null) {
            Log.d(TAG, "validateQueuedRecognitionAndMaybeStart missing active queue item requestId=" + requestId);
            JSONObject details = AssistantVoiceEventLog.details();
            AssistantVoiceEventLog.put(details, "requestId", safe(requestId));
            recordVoiceEvent("queued_recognition_missing_item", details);
            clearActivePromptContext();
            finishActiveQueueItem(true);
            updateStateIfNoActiveInteraction();
            return;
        }
        if (!queueItem.requiresListenValidation()) {
            Log.d(TAG, "validateQueuedRecognitionAndMaybeStart bypassed validation " + describeQueueItem(queueItem));
            JSONObject details = AssistantVoiceEventLog.details();
            AssistantVoiceEventLog.put(details, "requestId", safe(requestId));
            AssistantVoiceEventLog.put(details, "queueItem", describeQueueItem(queueItem));
            recordVoiceEvent("queued_recognition_validation_bypassed", details);
            startRecognition(queueItem.sessionId, resolveQueueRecognitionReason(queueItem));
            return;
        }
        Integer expectedSeq = queueItem.sessionActivitySeq;
        Log.d(TAG, "validateQueuedRecognitionAndMaybeStart fetching current revision expectedSeq=" + expectedSeq + " " + describeQueueItem(queueItem));
        JSONObject details = AssistantVoiceEventLog.details();
        AssistantVoiceEventLog.put(details, "requestId", safe(requestId));
        AssistantVoiceEventLog.put(details, "expectedSeq", expectedSeq);
        AssistantVoiceEventLog.put(details, "queueItem", describeQueueItem(queueItem));
        recordVoiceEvent("queued_recognition_validation_fetch", details);
        networkExecutor.execute(() -> {
            Integer currentSeq = fetchSessionActivityRevision(queueItem.sessionId);
            mainHandler.post(() -> {
                boolean playbackDrainStillPending =
                    !trim(requestId).isEmpty() && requestId.equals(pendingPlaybackDrainRequestId);
                if (!playbackDrainStillPending && activeQueueItem != queueItem) {
                    Log.d(TAG, "validateQueuedRecognitionAndMaybeStart stale requestId=" + requestId);
                    return;
                }
                Log.d(
                    TAG,
                    "validateQueuedRecognitionAndMaybeStart currentSeq=" + currentSeq
                        + " expectedSeq=" + expectedSeq
                        + " " + describeQueueItem(queueItem)
                );
                JSONObject resultDetails = AssistantVoiceEventLog.details();
                AssistantVoiceEventLog.put(resultDetails, "requestId", safe(requestId));
                AssistantVoiceEventLog.put(resultDetails, "expectedSeq", expectedSeq);
                AssistantVoiceEventLog.put(resultDetails, "currentSeq", currentSeq);
                AssistantVoiceEventLog.put(resultDetails, "queueItem", describeQueueItem(queueItem));
                if (expectedSeq != null && currentSeq != null && currentSeq.intValue() > expectedSeq.intValue()) {
                    Log.d(TAG, "validateQueuedRecognitionAndMaybeStart skipped stale notification " + describeQueueItem(queueItem));
                    recordVoiceEvent("queued_recognition_validation_stale", resultDetails);
                    clearActivePromptContext();
                    finishActiveQueueItem(true);
                    updateStateIfNoActiveInteraction();
                    return;
                }
                recordVoiceEvent("queued_recognition_validation_passed", resultDetails);
                startRecognition(queueItem.sessionId, resolveQueueRecognitionReason(queueItem));
            });
        });
    }

    private Integer fetchSessionActivityRevision(String sessionId) {
        try {
            JSONObject body = new JSONObject();
            String response = postJson(
                AssistantVoiceUrlUtils.assistantSessionListUrl(config.assistantBaseUrl),
                body
            );
            JSONObject payload = new JSONObject(response);
            JSONObject result =
                payload.has("result") && payload.optJSONObject("result") != null
                    ? payload.optJSONObject("result")
                    : payload;
            if (result == null) {
                return null;
            }
            org.json.JSONArray sessions = result.optJSONArray("sessions");
            if (sessions == null) {
                return null;
            }
            for (int index = 0; index < sessions.length(); index += 1) {
                JSONObject session = sessions.optJSONObject(index);
                if (session == null) {
                    continue;
                }
                if (trim(session.optString("sessionId")).equals(trim(sessionId))) {
                    return session.has("revision") ? Integer.valueOf(session.optInt("revision")) : null;
                }
            }
        } catch (Exception error) {
            Log.w(TAG, "Failed to fetch session activity revision", error);
        }
        return null;
    }

    private void handleManualNotificationAction(Intent intent, boolean microphoneAction) {
        AssistantVoiceNotificationRecord notification = notificationFromIntent(intent);
        if (!canHandleManualNotificationAction(notification, microphoneAction)) {
            Log.w(
                TAG,
                "handleManualNotificationAction missing notification microphoneAction=" + microphoneAction
            );
            return;
        }
        String voiceModeBlock = explainVoiceModeBlock(config);
        if (!voiceModeBlock.isEmpty()) {
            Log.d(TAG, "handleManualNotificationAction skipped voice blocked=" + voiceModeBlock + " " + describeNotification(notification));
            emitRuntimeError(voiceModeBlock);
            return;
        }
        String playActionBlock = explainPlayActionBlock(config);
        if (microphoneAction && !config.allowsNotificationSpeak()) {
            Log.d(TAG, "handleManualNotificationAction skipped speak not allowed in " + config.audioMode + " " + describeNotification(notification));
            emitRuntimeError("Speak is not available in this audio mode");
            return;
        }
        if (!microphoneAction && !playActionBlock.isEmpty()) {
            Log.d(TAG, "handleManualNotificationAction skipped play blocked=" + playActionBlock + " " + describeNotification(notification));
            emitRuntimeError(playActionBlock);
            return;
        }
        Log.d(
            TAG,
            "handleManualNotificationAction microphoneAction=" + microphoneAction
                + " " + describeNotification(notification)
        );
        JSONObject details = AssistantVoiceEventLog.details();
        AssistantVoiceEventLog.put(details, "microphoneAction", microphoneAction);
        AssistantVoiceEventLog.put(details, "notification", describeNotification(notification));
        recordVoiceEvent("manual_notification_action", details);
        AssistantVoiceQueueItem item = microphoneAction
            ? notification.toManualMicQueueItem()
            : notification.toManualSpeakerQueueItem(
                config.notificationTitlePlaybackEnabled,
                resolveNotificationSpokenTitle(notification)
            );
        if (item == null) {
            if (microphoneAction) {
                Log.d(TAG, "handleManualNotificationAction falling back to manual listen sessionId=" + notification.sessionId);
                startManualListen(notification.sessionId);
            } else {
                Log.d(TAG, "handleManualNotificationAction no speaker queue item " + describeNotification(notification));
            }
            return;
        }
        if (isManualPreemptStopInFlight()) {
            Log.d(TAG, "handleManualNotificationAction updating pending preempt item " + describeQueueItem(item));
            pendingManualPreemptQueueItem = item;
            return;
        }
        if (!activeTtsRequestId.isEmpty()) {
            Log.d(TAG, "handleManualNotificationAction deferring until current TTS stops");
            pendingManualPreemptQueueItem = item;
            stopCurrentInteraction(false, "manual_notification_preempt");
            return;
        }
        if (hasActiveInteraction()) {
            Log.d(TAG, "handleManualNotificationAction preempting active interaction");
            stopCurrentInteraction(false, "manual_notification_preempt");
        }
        enqueueQueueItem(item, true);
    }

    private void handlePlayTextAction(Intent intent) {
        if (intent == null) {
            return;
        }
        String playActionBlock = explainPlayActionBlock(config);
        if (!playActionBlock.isEmpty()) {
            Log.d(TAG, "handlePlayTextAction skipped play blocked=" + playActionBlock);
            emitRuntimeError(playActionBlock);
            return;
        }
        String sessionId = trim(intent.getStringExtra(EXTRA_PLAY_TEXT_SESSION_ID));
        String text = trim(intent.getStringExtra(EXTRA_PLAY_TEXT_TEXT));
        String title = trim(intent.getStringExtra(EXTRA_PLAY_TEXT_TITLE));
        String sourceEventId = trim(intent.getStringExtra(EXTRA_PLAY_TEXT_SOURCE_EVENT_ID));
        String sessionTitle = sessionId.isEmpty() ? "" : config.getSessionTitle(sessionId);
        String displayTitle = title.isEmpty() ? sessionTitle : title;
        AssistantVoiceQueueItem item = AssistantVoiceQueueItem.fromManualText(
            sourceEventId,
            sessionId,
            sessionTitle,
            displayTitle,
            text
        );
        if (item == null) {
            Log.d(TAG, "handlePlayTextAction skipped empty text");
            emitRuntimeError("Nothing to play");
            return;
        }
        Log.d(TAG, "handlePlayTextAction enqueueing " + describeQueueItem(item));
        JSONObject details = AssistantVoiceEventLog.details();
        AssistantVoiceEventLog.put(details, "queueItem", describeQueueItem(item));
        AssistantVoiceEventLog.put(details, "textLength", text.length());
        recordVoiceEvent("manual_text_action", details);
        enqueueQueueItem(item, true);
    }

    static boolean canHandleManualNotificationAction(
        AssistantVoiceNotificationRecord notification,
        boolean microphoneAction
    ) {
        if (notification == null) {
            return false;
        }
        return !microphoneAction || !notification.sessionId.isEmpty();
    }

    static String explainPlayActionBlock(AssistantVoiceConfig config) {
        String voiceModeBlock = explainVoiceModeBlock(config);
        if (!voiceModeBlock.isEmpty()) {
            return voiceModeBlock;
        }
        if (!config.allowsNotificationPlay()) {
            return "Play is not available in this audio mode";
        }
        return "";
    }

    static String explainVoiceModeBlock(AssistantVoiceConfig config) {
        if (config == null || !config.isEnabled()) {
            return "Voice mode is off";
        }
        return "";
    }

    private void dismissDurableNotification(Intent intent) {
        String notificationId =
            intent == null ? "" : trim(intent.getStringExtra(EXTRA_NOTIFICATION_ID));
        if (notificationId.isEmpty()) {
            return;
        }
        durableNotifications.remove(notificationId);
        cancelDurableNotification(notificationId);
        removeQueuedItemsForNotification(notificationId);
        networkExecutor.execute(() -> {
            try {
                JSONObject body = new JSONObject();
                body.put("id", notificationId);
                postJson(AssistantVoiceUrlUtils.assistantNotificationClearUrl(config.assistantBaseUrl), body);
            } catch (Exception error) {
                Log.w(TAG, "Failed to clear dismissed durable notification", error);
            }
        });
    }

    private AssistantVoiceNotificationRecord notificationFromIntent(Intent intent) {
        if (intent == null) {
            return null;
        }
        Integer sessionActivitySeq =
            intent.hasExtra(EXTRA_NOTIFICATION_SESSION_ACTIVITY_SEQ)
                ? Integer.valueOf(intent.getIntExtra(EXTRA_NOTIFICATION_SESSION_ACTIVITY_SEQ, 0))
                : null;
        return new AssistantVoiceNotificationRecord(
            intent.getStringExtra(EXTRA_NOTIFICATION_ID),
            intent.getStringExtra(EXTRA_NOTIFICATION_KIND),
            intent.getStringExtra(EXTRA_NOTIFICATION_SOURCE),
            intent.getStringExtra(EXTRA_NOTIFICATION_TITLE),
            intent.getStringExtra(EXTRA_NOTIFICATION_BODY),
            "",
            intent.getStringExtra(EXTRA_NOTIFICATION_SESSION_ID),
            intent.getStringExtra(EXTRA_NOTIFICATION_SESSION_TITLE),
            intent.getStringExtra(EXTRA_NOTIFICATION_VOICE_MODE),
            intent.getStringExtra(EXTRA_NOTIFICATION_TTS_TEXT),
            intent.getStringExtra(EXTRA_NOTIFICATION_SOURCE_EVENT_ID),
            sessionActivitySeq,
            intent.getStringExtra(EXTRA_NOTIFICATION_TURN_ORIGIN_ID),
            intent.getStringExtra(EXTRA_NOTIFICATION_TURN_SOURCE)
        );
    }

    private static int durableNotificationId(String notificationId) {
        return DURABLE_NOTIFICATION_ID_OFFSET + (trim(notificationId).hashCode() & 0x7FFFFFFF);
    }

    static int durableNotificationRequestCode(String notificationId, int actionIndex) {
        int baseId = trim(notificationId).hashCode() & 0x7FFFFFFF;
        long requestCode =
            (long) DURABLE_NOTIFICATION_ID_OFFSET
                + ((long) baseId * 4L)
                + Math.max(0, actionIndex);
        return (int) (requestCode & 0x7FFFFFFF);
    }

    private String postJson(String url, JSONObject body) throws IOException {
        Request request = new Request.Builder()
            .url(url)
            .post(RequestBody.create(body.toString(), JSON))
            .build();
        try (Response response = httpClient.newCall(request).execute()) {
            String responseText = response.body() == null ? "" : response.body().string();
            if (!response.isSuccessful()) {
                throw new IOException(
                    "HTTP " + response.code()
                        + " url=" + safe(url)
                        + " body=" + abbreviateForLog(responseText)
                );
            }
            return responseText.isEmpty() ? "{}" : responseText;
        }
    }

    private void clearActivePromptContext() {
        activeVoiceSessionId = "";
        activePromptToolName = "";
    }

    private boolean hasActiveInteraction() {
        return !activeTtsRequestId.isEmpty() || !activeSttRequestId.isEmpty();
    }

    static boolean shouldUpdateStateAfterQueueAdvance(boolean hasActiveInteraction) {
        return !hasActiveInteraction;
    }

    private void updateStateIfNoActiveInteraction() {
        if (shouldUpdateStateAfterQueueAdvance(hasActiveInteraction())) {
            updateState(resolveInactiveState(), null);
        }
    }

    private String resolveInactiveState() {
        if (!config.isEnabled()) {
            return STATE_DISABLED;
        }
        if (!isThreadSpeechPreferred()) return assistantSocketConnected ? STATE_IDLE : STATE_CONNECTING;
        if (!speechReady && !speechSetupError.isEmpty()) return STATE_ERROR;
        return isRuntimeConnected() ? STATE_IDLE : STATE_CONNECTING;
    }

    private boolean isRuntimeConnected() {
        return speechReady && assistantSocketConnected;
    }

    private boolean isPromptPlaybackActive() {
        return !activeTtsRequestId.isEmpty() || !pendingPlaybackDrainRequestId.isEmpty();
    }

    private boolean isManualPreemptStopInFlight() {
        return !pendingManualPreemptStopRequestId.isEmpty();
    }

    private void refreshNotification() {
        NotificationManager manager = getSystemService(NotificationManager.class);
        if (manager != null) {
            manager.notify(NOTIFICATION_ID, buildNotification(runtimeState));
        }
        syncMediaSession();
    }

    private void broadcastStateChanged() {
        Intent stateIntent = new Intent(BROADCAST_STATE_CHANGED);
        stateIntent.setPackage(getPackageName());
        stateIntent.putExtra(EXTRA_STATE, runtimeState);
        sendBroadcast(stateIntent);
    }

    private void broadcastVoiceSettingsChanged() {
        Intent settingsIntent = new Intent(BROADCAST_VOICE_SETTINGS_CHANGED);
        settingsIntent.setPackage(getPackageName());
        sendBroadcast(settingsIntent);
    }

    private void syncRuntimeSnapshot(boolean broadcastState) {
        AssistantVoiceConfig.saveRuntimeSnapshot(
            this,
            runtimeState,
            STATE_ERROR.equals(runtimeState) && isThreadSpeechPreferred() ? speechSetupError : null,
            activeVoiceSessionId,
            resolveActiveDisplayTitle()
        );
        refreshNotification();
        if (broadcastState) {
            broadcastStateChanged();
        }
    }

    private String resolveActiveDisplayTitle() {
        AssistantVoiceQueueItem item = activeQueueItem;
        if (item != null) {
            if (!item.displayTitle.isEmpty()) {
                return item.displayTitle;
            }
            if (!item.sessionTitle.isEmpty()) {
                return item.sessionTitle;
            }
        }
        if (!activeVoiceSessionId.isEmpty()) {
            return config.getSessionTitle(activeVoiceSessionId);
        }
        return "";
    }

    private void updateState(String nextState, String maybeErrorMessage) {
        String previousState = runtimeState;
        String normalizedState = trim(nextState);
        String normalizedError = trim(maybeErrorMessage);
        if (normalizedState.isEmpty()) {
            normalizedState = STATE_DISABLED;
        }
        if (config.isEnabled() && isThreadSpeechPreferred() && !speechReady && !speechSetupError.isEmpty()
            && !isRealtimeActiveState(previousState)
            && (STATE_CONNECTING.equals(normalizedState)
                || (STATE_ERROR.equals(normalizedState) && normalizedError.isEmpty()))) {
            normalizedState = STATE_ERROR;
            normalizedError = speechSetupError;
        }
        // Repeated discovery retries and socket reconnects keep the same setup error quiet.
        if (STATE_ERROR.equals(runtimeState) && STATE_ERROR.equals(normalizedState)
            && !reportedSpeechSetupError.isEmpty() && reportedSpeechSetupError.equals(normalizedError)) return;
        // While a Realtime call is live, ignore Thread-path idle/connecting/speaking/listening
        // stomps from speech/assistant connection lifecycle (reconnects during a live call).
        if (!shouldAcceptStateUpdateWhileRealtimeOwner(
            AssistantVoiceControllerPolicy.OWNER_REALTIME.equals(liveOwner),
            previousState,
            normalizedState
        )) {
            Log.d(
                TAG,
                "updateState ignored while realtime owner previous="
                    + previousState
                    + " next="
                    + normalizedState
                    + " liveOwner="
                    + liveOwner
            );
            return;
        }
        if (runtimeState.equals(normalizedState) && normalizedError.isEmpty()) {
            return;
        }
        JSONObject details = AssistantVoiceEventLog.details();
        AssistantVoiceEventLog.put(details, "previousState", safe(previousState));
        AssistantVoiceEventLog.put(details, "nextState", safe(normalizedState));
        AssistantVoiceEventLog.put(details, "error", safe(normalizedError));
        AssistantVoiceEventLog.put(details, "activeVoiceSessionId", safe(activeVoiceSessionId));
        AssistantVoiceEventLog.put(details, "selectedSessionId", safe(config.selectedSessionId));
        AssistantVoiceEventLog.put(details, "preferredVoiceSessionId", safe(config.preferredVoiceSessionId));
        AssistantVoiceEventLog.put(details, "activePromptToolName", safe(activePromptToolName));
        AssistantVoiceEventLog.put(details, "activeTtsRequestId", safe(activeTtsRequestId));
        AssistantVoiceEventLog.put(details, "activeSttRequestId", safe(activeSttRequestId));
        AssistantVoiceEventLog.put(details, "activeQueueItem", describeQueueItem(activeQueueItem));
        AssistantVoiceEventLog.put(details, "queueSize", queuedVoiceItems.size());
        recordVoiceEvent("state_transition", details);
        runtimeState = normalizedState;
        AssistantVoiceConfig.saveRuntimeSnapshot(
            this,
            normalizedState,
            normalizedError.isEmpty() ? null : normalizedError,
            activeVoiceSessionId,
            resolveActiveDisplayTitle()
        );
        refreshNotification();
        broadcastStateChanged();
        if (!normalizedError.isEmpty()) {
            Intent errorIntent = new Intent(BROADCAST_RUNTIME_ERROR);
            errorIntent.setPackage(getPackageName());
            errorIntent.putExtra(EXTRA_MESSAGE, normalizedError);
            sendBroadcast(errorIntent);
            if (normalizedError.equals(speechSetupError)) reportedSpeechSetupError = normalizedError;
        }
    }

    private void emitRuntimeError(String message) {
        if (message == null || message.trim().isEmpty()) {
            return;
        }
        Log.w(TAG, "emitRuntimeError message=" + safe(message));
        AssistantVoiceConfig.saveRuntimeSnapshot(
            this,
            runtimeState,
            message,
            activeVoiceSessionId,
            resolveActiveDisplayTitle()
        );
        Intent errorIntent = new Intent(BROADCAST_RUNTIME_ERROR);
        errorIntent.setPackage(getPackageName());
        errorIntent.putExtra(EXTRA_MESSAGE, message);
        sendBroadcast(errorIntent);
    }

    private void recordVoiceEvent(String event, JSONObject details) {
        JSONObject payload = details == null ? AssistantVoiceEventLog.details() : details;
        AssistantVoiceEventLog.put(payload, "runtimeState", safe(runtimeState));
        AssistantVoiceEventLog.put(payload, "activeVoiceSessionId", safe(activeVoiceSessionId));
        AssistantVoiceEventLog.put(payload, "selectedSessionId", safe(config.selectedSessionId));
        AssistantVoiceEventLog.put(payload, "preferredVoiceSessionId", safe(config.preferredVoiceSessionId));
        AssistantVoiceEventLog.put(payload, "activePromptToolName", safe(activePromptToolName));
        AssistantVoiceEventLog.put(payload, "activeTtsRequestId", safe(activeTtsRequestId));
        AssistantVoiceEventLog.put(payload, "activeSttRequestId", safe(activeSttRequestId));
        AssistantVoiceEventLog.put(payload, "activeQueueItem", describeQueueItem(activeQueueItem));
        AssistantVoiceEventLog.put(payload, "queueSize", queuedVoiceItems.size());
        AssistantVoiceEventLog.record(this, event, payload);
    }

    private JSONObject eventDetailsWithNotification(Intent intent) {
        AssistantVoiceNotificationRecord notification = notificationFromIntent(intent);
        JSONObject details = AssistantVoiceEventLog.details();
        AssistantVoiceEventLog.put(details, "notification", describeNotification(notification));
        AssistantVoiceEventLog.put(
            details,
            "notificationId",
            safe(intent == null ? null : intent.getStringExtra(EXTRA_NOTIFICATION_ID))
        );
        return details;
    }

    private JSONObject eventDetailsWithPlayText(Intent intent) {
        JSONObject details = AssistantVoiceEventLog.details();
        AssistantVoiceEventLog.put(
            details,
            "sessionId",
            safe(intent == null ? null : intent.getStringExtra(EXTRA_PLAY_TEXT_SESSION_ID))
        );
        AssistantVoiceEventLog.put(
            details,
            "sourceEventId",
            safe(intent == null ? null : intent.getStringExtra(EXTRA_PLAY_TEXT_SOURCE_EVENT_ID))
        );
        String text = intent == null ? "" : trim(intent.getStringExtra(EXTRA_PLAY_TEXT_TEXT));
        AssistantVoiceEventLog.put(details, "textLength", text.length());
        return details;
    }

    static boolean shouldUsePositiveRecognitionCue(boolean success, String text) {
        return success && !trim(text).isEmpty();
    }

    static boolean shouldHandleRecognizedStopCommand(boolean success, String text) {
        return shouldHandleRecognizedStopCommand(success, text, true);
    }

    static boolean shouldHandleRecognizedStopCommand(
        boolean success,
        String text,
        boolean enabled
    ) {
        if (!enabled) {
            return false;
        }
        if (!success) {
            return false;
        }
        String normalized = trim(text).toLowerCase(java.util.Locale.US);
        if (normalized.isEmpty()) {
            return false;
        }
        String[] words = normalized.split("\\s+");
        if (words.length == 0 || words.length > 4) {
            return false;
        }
        for (String word : words) {
            String cleaned = word.replaceAll("^[^a-z0-9]+|[^a-z0-9]+$", "");
            if ("stop".equals(cleaned)) {
                return true;
            }
        }
        return false;
    }

    static boolean shouldPlayQueuedRecognitionCompletionCue(
        String pendingRequestId,
        String stoppedRequestId
    ) {
        String expected = trim(pendingRequestId);
        return !expected.isEmpty() && expected.equals(trim(stoppedRequestId));
    }

    static boolean shouldScheduleQueuedRecognitionCompletionCueAfterResult(
        String stoppedRequestId,
        String resultRequestId
    ) {
        String stopped = trim(stoppedRequestId);
        return !stopped.isEmpty() && stopped.equals(trim(resultRequestId));
    }

    private void resetRecognitionCueState() {
        pendingRecognitionCompletionCueRequestId = "";
        pendingRecognitionCompletionCuePlaybackRequestId = "";
        pendingRecognitionCompletionPlaybackRequestId = "";
        pendingRecognitionCompletionCueSuccess = false;
        pendingRecognitionArmingCueRequestId = "";
        pendingRecognitionFailureRetrySessionId = "";
        stoppedRecognitionRequestId = "";
        recognitionReadyCuePlayed = false;
        recognitionCompletionCuePlayed = false;
    }

    private void queueRecognitionCompletionCue(String requestId, boolean success) {
        queueRecognitionCompletionCue(requestId, success, "");
    }

    private void queueRecognitionCompletionCue(
        String requestId,
        boolean success,
        String playbackRequestId
    ) {
        String normalizedRequestId = trim(requestId);
        pendingRecognitionCompletionCueRequestId = normalizedRequestId;
        pendingRecognitionCompletionCuePlaybackRequestId =
            buildRecognitionCompletionCueRequestId(normalizedRequestId);
        pendingRecognitionCompletionPlaybackRequestId = trim(playbackRequestId);
        pendingRecognitionCompletionCueSuccess = success;
    }

    private void playQueuedRecognitionCompletionCueIfNeeded(String requestId) {
        if (!shouldPlayQueuedRecognitionCompletionCue(pendingRecognitionCompletionCueRequestId, requestId)) {
            return;
        }
        boolean success = pendingRecognitionCompletionCueSuccess;
        String cuePlaybackRequestId = pendingRecognitionCompletionCuePlaybackRequestId;
        String playbackRequestId = pendingRecognitionCompletionPlaybackRequestId;
        pendingRecognitionCompletionCueRequestId = "";
        pendingRecognitionCompletionCueSuccess = false;
        playRecognitionCompletionCueIfNeeded(success, cuePlaybackRequestId, playbackRequestId);
    }

    private boolean scheduleQueuedRecognitionCompletionCueIfNeeded(String requestId) {
        if (!shouldPlayQueuedRecognitionCompletionCue(pendingRecognitionCompletionCueRequestId, requestId)) {
            return false;
        }
        boolean success = pendingRecognitionCompletionCueSuccess;
        String cuePlaybackRequestId = pendingRecognitionCompletionCuePlaybackRequestId;
        String playbackRequestId = pendingRecognitionCompletionPlaybackRequestId;
        pendingRecognitionCompletionCueRequestId = "";
        pendingRecognitionCompletionCueSuccess = false;
        mainHandler.postDelayed(
            () -> playRecognitionCompletionCueIfNeeded(
                success,
                cuePlaybackRequestId,
                playbackRequestId
            ),
            RECOGNITION_CUE_POST_STOP_DELAY_MS
        );
        return true;
    }

    private boolean playRecognitionReadyCueIfNeeded() {
        if (!config.recognitionCueEnabled || recognitionReadyCuePlayed) {
            return false;
        }
        recognitionReadyCuePlayed = true;
        return playRecognitionCueWithRetry(
            buildRecognitionArmingCueRequestId(activeSttRequestId),
            AssistantVoicePcmPlayer.RecognitionCueType.ARMING,
            0
        );
    }

    private void playRecognitionCompletionCueIfNeeded(boolean success) {
        playRecognitionCompletionCueIfNeeded(success, "", "");
    }

    private void playRecognitionCompletionCueIfNeeded(boolean success, String playbackRequestId) {
        playRecognitionCompletionCueIfNeeded(success, "", playbackRequestId);
    }

    private void playRecognitionCompletionCueIfNeeded(
        boolean success,
        String cuePlaybackRequestId,
        String playbackRequestId
    ) {
        if (!config.recognitionCueEnabled || recognitionCompletionCuePlayed) {
            handleRecognitionCompletionCueFinished(cuePlaybackRequestId, playbackRequestId);
            return;
        }
        recognitionCompletionCuePlayed = true;
        playRecognitionCueWithRetry(
            cuePlaybackRequestId,
            success
                ? AssistantVoicePcmPlayer.RecognitionCueType.SUCCESS_COMPLETION
                : AssistantVoicePcmPlayer.RecognitionCueType.FAILURE_COMPLETION,
            0
        );
    }

    private void handleRecognitionCompletionCueFinished(
        String cuePlaybackRequestId,
        String playbackRequestId
    ) {
        String normalizedCuePlaybackRequestId = trim(cuePlaybackRequestId);
        if (!normalizedCuePlaybackRequestId.isEmpty()
            && normalizedCuePlaybackRequestId.equals(
                trim(pendingRecognitionCompletionCuePlaybackRequestId)
            )) {
            pendingRecognitionCompletionCuePlaybackRequestId = "";
        }
        String followupPlaybackRequestId = trim(playbackRequestId);
        if (followupPlaybackRequestId.isEmpty()) {
            followupPlaybackRequestId = trim(pendingRecognitionCompletionPlaybackRequestId);
        }
        pendingRecognitionCompletionPlaybackRequestId = "";
        if (!followupPlaybackRequestId.isEmpty()) {
            triggerRecognitionFailureRetryIfNeeded(followupPlaybackRequestId, false);
            return;
        }
        drainVoiceQueueIfPossible();
    }

    private void triggerRecognitionFailureRetryIfNeeded(
        String playbackRequestId,
        boolean cuePlaybackRequested
    ) {
        String retrySessionId = extractRecognitionFailureRetrySessionId(playbackRequestId);
        if (retrySessionId.isEmpty()) {
            return;
        }
        pendingRecognitionFailureRetrySessionId = retrySessionId;
        if (!cuePlaybackRequested) {
            mainHandler.post(() -> {
                if (!retrySessionId.equals(trim(pendingRecognitionFailureRetrySessionId))) {
                    return;
                }
                pendingRecognitionFailureRetrySessionId = "";
                JSONObject details = AssistantVoiceEventLog.details();
                AssistantVoiceEventLog.put(details, "sessionId", safe(retrySessionId));
                recordVoiceEvent("recognition_retry_start", details);
                startRecognition(retrySessionId, "empty_transcript_retry");
            });
            return;
        }
        mainHandler.postDelayed(
            () -> {
                if (!retrySessionId.equals(trim(pendingRecognitionFailureRetrySessionId))) {
                    return;
                }
                pendingRecognitionFailureRetrySessionId = "";
                JSONObject details = AssistantVoiceEventLog.details();
                AssistantVoiceEventLog.put(details, "requestId", safe(playbackRequestId));
                AssistantVoiceEventLog.put(details, "sessionId", safe(retrySessionId));
                recordVoiceEvent("recognition_retry_fallback_start", details);
                startRecognition(retrySessionId, "empty_transcript_retry");
            },
            RECOGNITION_FAILURE_RETRY_FALLBACK_DELAY_MS
        );
    }

    private boolean playRecognitionCueWithRetry(
        String requestId,
        AssistantVoicePcmPlayer.RecognitionCueType cueType,
        int attempt
    ) {
        if (!config.recognitionCueEnabled) {
            return false;
        }
        if (player.playRecognitionCue(requestId, cueType)) {
            return true;
        }
        if (attempt >= MAX_RECOGNITION_CUE_RETRIES) {
            return false;
        }
        mainHandler.postDelayed(
            () -> playRecognitionCueWithRetry(requestId, cueType, attempt + 1),
            RECOGNITION_CUE_RETRY_DELAY_MS * (attempt + 1L)
        );
        return false;
    }

    static String buildRecognitionArmingCueRequestId(String requestId) {
        String normalized = trim(requestId);
        return normalized.isEmpty() ? "" : RECOGNITION_ARMING_CUE_REQUEST_PREFIX + normalized;
    }

    static String buildRecognitionCompletionCueRequestId(String requestId) {
        String normalized = trim(requestId);
        return normalized.isEmpty()
            ? ""
            : RECOGNITION_COMPLETION_CUE_REQUEST_PREFIX + normalized;
    }

    static String extractRecognitionArmingCueRequestId(String playbackRequestId) {
        String normalized = trim(playbackRequestId);
        if (!normalized.startsWith(RECOGNITION_ARMING_CUE_REQUEST_PREFIX)) {
            return "";
        }
        return trim(normalized.substring(RECOGNITION_ARMING_CUE_REQUEST_PREFIX.length()));
    }

    static String extractRecognitionCompletionCueRequestId(String playbackRequestId) {
        String normalized = trim(playbackRequestId);
        if (!normalized.startsWith(RECOGNITION_COMPLETION_CUE_REQUEST_PREFIX)) {
            return "";
        }
        return trim(normalized.substring(RECOGNITION_COMPLETION_CUE_REQUEST_PREFIX.length()));
    }

    static String buildRecognitionFailureRetryCueRequestId(String sessionId) {
        String normalized = trim(sessionId);
        return normalized.isEmpty() ? "" : RECOGNITION_FAILURE_RETRY_CUE_REQUEST_PREFIX + normalized;
    }

    static String extractRecognitionFailureRetrySessionId(String playbackRequestId) {
        String normalized = trim(playbackRequestId);
        if (!normalized.startsWith(RECOGNITION_FAILURE_RETRY_CUE_REQUEST_PREFIX)) {
            return "";
        }
        return trim(normalized.substring(RECOGNITION_FAILURE_RETRY_CUE_REQUEST_PREFIX.length()));
    }

    static boolean shouldStartRecognitionAfterArmingCue(
        String pendingRecognitionRequestId,
        String playbackRequestId
    ) {
        return trim(pendingRecognitionRequestId).equals(
            extractRecognitionArmingCueRequestId(playbackRequestId)
        );
    }

    static boolean shouldRetryRecognitionAfterEmptyTranscript(
        boolean success,
        boolean canceled,
        String error,
        String sessionId
    ) {
        return !success
            && !canceled
            && "empty_transcript".equals(trim(error))
            && !trim(sessionId).isEmpty();
    }

    static boolean shouldBlockQueueDuringRecognitionSubmit(
        String audioMode,
        String sessionId,
        boolean submitSucceeded
    ) {
        return submitSucceeded
            && AssistantVoiceConfig.AUDIO_MODE_RESPONSE.equals(trim(audioMode))
            && !trim(sessionId).isEmpty();
    }

    static boolean shouldUsePlaybackDrainTimeoutFallback(
        String pendingPlaybackDrainRequestId,
        String activeTtsRequestId,
        String requestId
    ) {
        String normalizedRequestId = trim(requestId);
        return !normalizedRequestId.isEmpty()
            && trim(activeTtsRequestId).isEmpty()
            && normalizedRequestId.equals(trim(pendingPlaybackDrainRequestId));
    }

    private String explainQueueDrainBlock() {
        if (destroyed) {
            return "destroyed";
        }
        if (!pendingRecognitionSubmitSessionId.isEmpty()) {
            return "pending_recognition_submit";
        }
        if (!pendingRecognitionCompletionCueRequestId.isEmpty()
            || !pendingRecognitionCompletionCuePlaybackRequestId.isEmpty()) {
            return "pending_recognition_completion_cue";
        }
        if (isManualPreemptStopInFlight()) {
            return "manual_preempt_stop_in_flight";
        }
        if (hasActiveInteraction()) {
            return "active_interaction";
        }
        if (activeQueueItem != null) {
            return "active_queue_item";
        }
        if (queuedVoiceItems.isEmpty()) {
            return "queue_empty";
        }
        if (!config.isEnabled()) {
            return "voice_mode_disabled";
        }
        if (threadAdmissionPaused) {
            return "admission_paused";
        }
        if (!isRuntimeConnected()) {
            return "runtime_not_connected";
        }
        return "";
    }

    private String describeRuntimeState() {
        return "state=" + safe(runtimeState)
            + " liveOwner=" + safe(liveOwner)
            + " generation=" + controllerGeneration
            + " mediaGeneration=" + activeMediaGeneration
            + " admissionPaused=" + threadAdmissionPaused
            + " runtimeMode=" + safe(config == null ? "" : config.voiceRuntimeMode)
            + " speechReady=" + speechReady
            + " assistantSocketConnected=" + assistantSocketConnected
            + " activeTtsRequestId=" + safe(activeTtsRequestId)
            + " pendingManualPreemptStopRequestId=" + safe(pendingManualPreemptStopRequestId)
            + " activeSttRequestId=" + safe(activeSttRequestId)
            + " activeQueueItem=" + describeQueueItem(activeQueueItem)
            + " queueSize=" + queuedVoiceItems.size();
    }

    private static String describeQueueItem(AssistantVoiceQueueItem item) {
        if (item == null) {
            return "<null>";
        }
        return "notificationId=" + safe(item.notificationId)
            + " sessionId=" + safe(item.sessionId)
            + " executionMode=" + safe(item.executionMode)
            + " manual=" + item.manual
            + " hasSpeech=" + item.hasSpeech()
            + " startsListening=" + item.startsListeningAfterPlayback()
            + " sessionAttention=" + item.isSessionAttention()
            + " sessionActivitySeq=" + item.sessionActivitySeq;
    }

    private void enqueuePendingManualPreemptQueueItem(String reason) {
        AssistantVoiceQueueItem item = pendingManualPreemptQueueItem;
        pendingManualPreemptQueueItem = null;
        if (item == null) {
            Log.d(TAG, "enqueuePendingManualPreemptQueueItem skipped reason=" + reason);
            return;
        }
        Log.d(TAG, "enqueuePendingManualPreemptQueueItem reason=" + reason + " " + describeQueueItem(item));
        enqueueQueueItem(item, true);
    }

    private void clearPendingManualPreemptState(String reason) {
        if (pendingManualPreemptStopRequestId.isEmpty() && pendingManualPreemptQueueItem == null) {
            return;
        }
        Log.d(
            TAG,
            "clearPendingManualPreemptState reason=" + reason
                + " requestId=" + safe(pendingManualPreemptStopRequestId)
                + " item=" + describeQueueItem(pendingManualPreemptQueueItem)
        );
        mainHandler.removeCallbacks(manualPreemptStopTimeoutRunnable);
        pendingManualPreemptStopRequestId = "";
        pendingManualPreemptQueueItem = null;
    }

    private void beginPendingRecognitionSubmit(String sessionId) {
        String normalizedSessionId = trim(sessionId);
        if (normalizedSessionId.isEmpty()) {
            return;
        }
        pendingRecognitionSubmitSessionId = normalizedSessionId;
        mainHandler.removeCallbacks(clearPendingRecognitionSubmitRunnable);
        mainHandler.postDelayed(
            clearPendingRecognitionSubmitRunnable,
            RECOGNITION_SUBMIT_TIMEOUT_MS
        );
        JSONObject details = AssistantVoiceEventLog.details();
        AssistantVoiceEventLog.put(details, "sessionId", safe(normalizedSessionId));
        recordVoiceEvent("recognition_submit_pending", details);
    }

    private void clearPendingRecognitionSubmit(String reason, boolean drainQueue) {
        String normalizedSessionId = trim(pendingRecognitionSubmitSessionId);
        if (normalizedSessionId.isEmpty()) {
            return;
        }
        pendingRecognitionSubmitSessionId = "";
        mainHandler.removeCallbacks(clearPendingRecognitionSubmitRunnable);
        JSONObject details = AssistantVoiceEventLog.details();
        AssistantVoiceEventLog.put(details, "reason", safe(reason));
        AssistantVoiceEventLog.put(details, "sessionId", safe(normalizedSessionId));
        recordVoiceEvent("recognition_submit_cleared", details);
        if (drainQueue) {
            drainVoiceQueueIfPossible();
        }
    }

    private void schedulePlaybackDrainTimeout(String requestId, int audioBytes, int sampleRate) {
        String normalizedRequestId = trim(requestId);
        if (normalizedRequestId.isEmpty()) {
            return;
        }
        pendingPlaybackDrainTimeoutRequestId = normalizedRequestId;
        mainHandler.removeCallbacks(playbackDrainTimeoutRunnable);
        mainHandler.postDelayed(
            playbackDrainTimeoutRunnable,
            resolvePlaybackDrainTimeoutMs(audioBytes, sampleRate)
        );
    }

    static long resolvePlaybackDrainTimeoutMs(int audioBytes, int sampleRate) {
        int normalizedBytes = Math.max(0, audioBytes);
        int normalizedSampleRate = Math.max(0, sampleRate);
        if (normalizedBytes <= 0 || normalizedSampleRate <= 0) {
            return PLAYBACK_DRAIN_TIMEOUT_MS;
        }
        long bytesPerSecond = normalizedSampleRate * 2L;
        if (bytesPerSecond <= 0L) {
            return PLAYBACK_DRAIN_TIMEOUT_MS;
        }
        long estimatedPlaybackMs = (normalizedBytes * 1000L) / bytesPerSecond;
        long timeoutMs = estimatedPlaybackMs + PLAYBACK_DRAIN_TIMEOUT_MARGIN_MS;
        return Math.max(PLAYBACK_DRAIN_TIMEOUT_MS, timeoutMs);
    }

    private void clearPlaybackDrainTimeout(String requestId) {
        String normalizedRequestId = trim(requestId);
        if (!normalizedRequestId.isEmpty()
            && !normalizedRequestId.equals(trim(pendingPlaybackDrainTimeoutRequestId))) {
            return;
        }
        pendingPlaybackDrainTimeoutRequestId = "";
        mainHandler.removeCallbacks(playbackDrainTimeoutRunnable);
    }

    private void handlePlaybackDrainTimeout() {
        String requestId = trim(pendingPlaybackDrainTimeoutRequestId);
        if (!shouldUsePlaybackDrainTimeoutFallback(
            pendingPlaybackDrainRequestId,
            activeTtsRequestId,
            requestId
        )) {
            return;
        }
        pendingPlaybackDrainTimeoutRequestId = "";
        JSONObject details = AssistantVoiceEventLog.details();
        AssistantVoiceEventLog.put(details, "requestId", safe(requestId));
        AssistantVoiceEventLog.put(details, "pendingPlaybackDrainRequestId", safe(pendingPlaybackDrainRequestId));
        AssistantVoiceEventLog.put(details, "textLength", activeTtsTextLength);
        AssistantVoiceEventLog.put(details, "sampleRate", activeTtsSampleRate);
        AssistantVoiceEventLog.put(details, "audioChunkCount", activeTtsAudioChunkCount);
        AssistantVoiceEventLog.put(details, "audioBytes", activeTtsAudioBytes);
        recordVoiceEvent("playback_drain_timeout", details);
        handlePlaybackDrained(requestId);
    }

    private static int estimateBase64DecodedBytes(String value) {
        int normalizedLength = 0;
        int padding = 0;
        for (int index = 0; index < value.length(); index += 1) {
            char ch = value.charAt(index);
            if (Character.isWhitespace(ch)) {
                continue;
            }
            normalizedLength += 1;
            if (ch == '=') {
                padding += 1;
            } else {
                padding = 0;
            }
        }
        if (normalizedLength == 0) {
            return 0;
        }
        int fullQuartets = normalizedLength / 4;
        int remainder = normalizedLength % 4;
        int decodedBytes = fullQuartets * 3;
        if (remainder > 1) {
            decodedBytes += remainder - 1;
        }
        return Math.max(0, decodedBytes - Math.min(padding, 2));
    }

    private static String describeNotification(AssistantVoiceNotificationRecord notification) {
        if (notification == null) {
            return "<null>";
        }
        return "notificationId=" + safe(notification.id)
            + " sessionId=" + safe(notification.sessionId)
            + " kind=" + safe(notification.kind)
            + " voiceMode=" + safe(notification.voiceMode)
            + " unread=" + notification.isUnread()
            + " hasSpeech=" + !notification.resolveSpokenText(false).isEmpty()
            + " sessionActivitySeq=" + notification.sessionActivitySeq;
    }

    private static String safe(String value) {
        String normalized = trim(value);
        return normalized.isEmpty() ? "<empty>" : normalized;
    }

    private static String abbreviateForLog(String value) {
        String normalized = trim(value);
        if (normalized.length() <= 200) {
            return safe(normalized);
        }
        return normalized.substring(0, 200) + "...";
    }

    private static String trim(String value) {
        return value == null ? "" : value.trim();
    }

    private static void putJson(JSONObject target, String key, Object value) {
        try {
            target.put(key, value);
        } catch (Exception ignored) {
        }
    }
}
