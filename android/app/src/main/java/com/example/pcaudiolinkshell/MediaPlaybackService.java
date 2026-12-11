package com.example.pcaudiolinkshell;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.app.KeyguardManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.ApplicationInfo;
import android.graphics.drawable.Icon;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.media.MediaMetadata;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.IBinder;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.util.Log;

/**
 * 前台媒体服务：原生 AudioTrack 播放 + MediaSession（锁屏/通知栏播放卡片）。
 * 同时持有 CPU 唤醒锁、高性能 Wi-Fi 锁与音频焦点，尽量保证息屏不断。
 */
public class MediaPlaybackService extends Service {

    private static final String TAG = "PCAudioLinkSvc";
    private static final String CHANNEL_ID = "pc_audio_link_playback";
    private static final int NOTIFY_ID = 1001;
    static final String ACTION_TOGGLE = "com.example.pcaudiolinkshell.TOGGLE";
    static final String ACTION_STOP = "com.example.pcaudiolinkshell.STOP";

    private static volatile MediaPlaybackService instance;

    public static MediaPlaybackService getInstance() {
        return instance;
    }

    /** 由 PcmPlayer 调用，同步播放状态到 MediaSession 与通知 */
    public static void notifyNativePlaying(boolean playing) {
        MediaPlaybackService s = instance;
        if (s != null) s.setPlaying(playing);
    }

    /** 播放器主动关闭：清除锁屏/通知栏媒体卡片 */
    public static void notifyStopped() {
        MediaPlaybackService s = instance;
        if (s != null) s.clearMediaSession();
    }

    private PowerManager.WakeLock wakeLock;
    private WifiManager.WifiLock wifiLock;
    private AudioManager audioManager;
    private AudioFocusRequest focusRequest;
    private MediaSession mediaSession;
    private boolean playing = false;
    private boolean mediaCardOn = true;
    private boolean appForeground = false;
    private BroadcastReceiver screenReceiver;
    private KeyguardManager keyguardManager;

    @Override
    public void onCreate() {
        super.onCreate();
        instance = this;

        PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
        wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "PCAudioLink:Playback");
        wakeLock.setReferenceCounted(false);
        wakeLock.acquire();

        // 息屏后 Wi-Fi 进入省电会断流：持有高性能 Wi-Fi 锁
        try {
            WifiManager wm = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
            wifiLock = wm.createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "PCAudioLink:Wifi");
            wifiLock.setReferenceCounted(false);
            wifiLock.acquire();
        } catch (Exception ignored) { }

        audioManager = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
        keyguardManager = (KeyguardManager) getSystemService(Context.KEYGUARD_SERVICE);
        requestAudioFocus();
        setupMediaSession();
        registerScreenReceiver();
    }

    /** 息屏或锁屏时把接收搬到原生（仅无损 PCM），解锁/亮屏时交还网页 */
    private boolean canTakeover() {
        return PcmBridge.isTakeoverEnabled()
            && "pcm".equals(PcmBridge.getCodec())
            && PcmBridge.getWsUrl() != null
            && PcmBridge.getCode() != null
            && PcmPlayer.get().isRunning()
            && !PcmPlayer.get().isPaused();
    }

    private void startTakeover(String reason) {
        if (!canTakeover()) {
            Log.i(TAG, reason + "：不满足接管条件（开关/编码/会话）");
            return;
        }
        if (NativePcmClient.get().isActive()) return;
        Log.i(TAG, reason + "：启动原生接管");
        NativePcmClient.get().start(PcmBridge.getWsUrl(), PcmBridge.getCode());
    }

    private void stopTakeover(String reason) {
        if (NativePcmClient.get().isActive()) {
            Log.i(TAG, reason + "：结束原生接管，交还网页");
            NativePcmClient.get().stop();
        }
    }

    /** App 退到后台（切到其他应用/桌面）：与息屏同样接管，避免 WebView 被冻结导致断音 */
    public void handleAppBackground() {
        appForeground = false;
        startTakeover("切到后台");
    }

    /** App 回到前台：只有屏幕亮且已解锁时才交还网页 */
    public void handleAppForeground() {
        appForeground = true;
        boolean locked = keyguardManager != null && keyguardManager.isKeyguardLocked();
        if (!locked) stopTakeover("回到前台");
    }

    /** 调试：模拟 USER_PRESENT（仅 debug），验证后台解锁不会停掉接管 */
    public void debugUserPresent() {
        if ((getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) == 0) return;
        if (appForeground) stopTakeover("调试解锁(前台)");
        else Log.i(TAG, "调试解锁：App 在后台，保持原生接管");
    }

    private void registerScreenReceiver() {
        screenReceiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                String action = intent != null ? intent.getAction() : null;
                if (Intent.ACTION_SCREEN_OFF.equals(action)) {
                    startTakeover("息屏");
                } else if (Intent.ACTION_SCREEN_ON.equals(action)) {
                    // SCREEN_ON 时锁屏状态可能还没更新，延迟 700ms 再判断
                    new Handler(Looper.getMainLooper()).postDelayed(() -> {
                        boolean locked = keyguardManager != null && keyguardManager.isKeyguardLocked();
                        if (locked) startTakeover("锁屏");
                        else if (appForeground) stopTakeover("亮屏");
                        // App 在后台：保持原生接管，后台播放在解锁后继续
                    }, 700);
                } else if (Intent.ACTION_USER_PRESENT.equals(action)) {
                    // 仅当 App 已回到前台才交还网页；在桌面/其他应用时继续保持接管
                    if (appForeground) stopTakeover("解锁");
                }
            }
        };
        IntentFilter filter = new IntentFilter();
        filter.addAction(Intent.ACTION_SCREEN_OFF);
        filter.addAction(Intent.ACTION_SCREEN_ON);
        filter.addAction(Intent.ACTION_USER_PRESENT);
        registerReceiver(screenReceiver, filter);
    }

    private void setupMediaSession() {
        try {
            mediaSession = new MediaSession(this, "PCAudioLink");
            mediaSession.setFlags(MediaSession.FLAG_HANDLES_MEDIA_BUTTONS
                | MediaSession.FLAG_HANDLES_TRANSPORT_CONTROLS);
            mediaSession.setMetadata(new MediaMetadata.Builder()
                .putString(MediaMetadata.METADATA_KEY_TITLE, "电脑声音")
                .putString(MediaMetadata.METADATA_KEY_ARTIST, "PC Audio Link")
                .putLong(MediaMetadata.METADATA_KEY_DURATION, -1)
                .build());
            mediaSession.setCallback(new MediaSession.Callback() {
                @Override
                public void onPlay() {
                    PcmPlayer.get().resume();
                    setPlaying(true);
                }

                @Override
                public void onPause() {
                    PcmPlayer.get().pause();
                    setPlaying(false);
                }

                @Override
                public void onStop() {
                    PcmPlayer.get().stop();
                    clearMediaSession();
                }
            });
            mediaSession.setActive(true);
            setPlaying(false);
            clearMediaSession();
        } catch (Exception e) {
            Log.w(TAG, "MediaSession 初始化失败: " + e.getMessage());
        }
    }

    private void requestAudioFocus() {
        if (audioManager == null) return;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            AudioAttributes attrs = new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_MEDIA)
                .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                .build();
            focusRequest = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
                .setAudioAttributes(attrs)
                .setOnAudioFocusChangeListener(change -> {
                    if (change == AudioManager.AUDIOFOCUS_LOSS
                        || change == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT) {
                        PcmPlayer.get().pause();
                        setPlaying(false);
                    } else if (change == AudioManager.AUDIOFOCUS_GAIN) {
                        PcmPlayer.get().resume();
                        setPlaying(true);
                    }
                })
                .build();
            audioManager.requestAudioFocus(focusRequest);
        } else {
            audioManager.requestAudioFocus(null, AudioManager.STREAM_MUSIC, AudioManager.AUDIOFOCUS_GAIN);
        }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent != null ? intent.getAction() : null;
        if (ACTION_TOGGLE.equals(action)) {
            if (PcmPlayer.get().isRunning() && !PcmPlayer.get().isPaused()) {
                PcmPlayer.get().pause();
                setPlaying(false);
            } else {
                PcmPlayer.get().resume();
                setPlaying(true);
            }
        } else if (ACTION_STOP.equals(action)) {
            PcmPlayer.get().stop();
            clearMediaSession();
        }
        try {
            startForeground(NOTIFY_ID, buildNotification(playing, mediaCardOn));
        } catch (Exception e) {
            // Android 12+ 后台重启服务时可能被禁止前台化，避免崩溃循环
            Log.w(TAG, "startForeground 被拒: " + e.getMessage());
            stopSelf();
            return START_NOT_STICKY;
        }
        return START_STICKY;
    }

    private void setPlaying(boolean p) {
        playing = p;
        mediaCardOn = true;
        try {
            if (mediaSession != null) {
                mediaSession.setActive(true);
                int state = p ? PlaybackState.STATE_PLAYING : PlaybackState.STATE_PAUSED;
                long actions = PlaybackState.ACTION_PLAY
                    | PlaybackState.ACTION_PAUSE
                    | PlaybackState.ACTION_PLAY_PAUSE
                    | PlaybackState.ACTION_STOP;
                mediaSession.setPlaybackState(new PlaybackState.Builder()
                    .setActions(actions)
                    .setState(state, PlaybackState.PLAYBACK_POSITION_UNKNOWN, 1.0f)
                    .build());
            }
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) nm.notify(NOTIFY_ID, buildNotification(p, true));
        } catch (Exception ignored) { }
    }

    /** 主动关闭播放：停用 MediaSession（锁屏卡片消失），通知退回普通前台提示 */
    private void clearMediaSession() {
        playing = false;
        mediaCardOn = false;
        try {
            if (mediaSession != null) {
                mediaSession.setActive(false);
                mediaSession.setPlaybackState(new PlaybackState.Builder()
                    .setState(PlaybackState.STATE_STOPPED, PlaybackState.PLAYBACK_POSITION_UNKNOWN, 0f)
                    .build());
            }
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) nm.notify(NOTIFY_ID, buildNotification(false, false));
        } catch (Exception ignored) { }
    }

    private PendingIntent serviceIntent(String action, int requestCode) {
        Intent i = new Intent(this, MediaPlaybackService.class).setAction(action);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) flags |= PendingIntent.FLAG_IMMUTABLE;
        return PendingIntent.getService(this, requestCode, i, flags);
    }

    private Notification buildNotification(boolean isPlaying, boolean mediaCard) {
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel channel = new NotificationChannel(
                CHANNEL_ID, "音频播放", NotificationManager.IMPORTANCE_LOW);
            channel.setDescription("保持息屏播放不中断");
            channel.setShowBadge(false);
            if (nm != null) nm.createNotificationChannel(channel);
        }

        Intent open = new Intent(this, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent content = PendingIntent.getActivity(
            this, 0, open,
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.M
                ? PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
                : PendingIntent.FLAG_UPDATE_CURRENT);

        Notification.Builder builder = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
            ? new Notification.Builder(this, CHANNEL_ID)
            : new Notification.Builder(this);

        builder.setContentTitle("电脑声音")
            .setContentText(mediaCard
                ? (isPlaying ? "正在播放 · 蓝牙耳机" : "已暂停（息屏保持运行）")
                : "已停止 · 可重新连接播放")
            .setSmallIcon(android.R.drawable.ic_media_play)
            .setContentIntent(content)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setVisibility(Notification.VISIBILITY_PUBLIC)
            .setDeleteIntent(serviceIntent(ACTION_STOP, 3))
            .addAction(new Notification.Action.Builder(
                Icon.createWithResource(this, isPlaying ? android.R.drawable.ic_media_pause : android.R.drawable.ic_media_play),
                isPlaying ? "暂停" : "播放",
                serviceIntent(ACTION_TOGGLE, 1)).build())
            .addAction(new Notification.Action.Builder(
                Icon.createWithResource(this, android.R.drawable.ic_menu_close_clear_cancel),
                "停止",
                serviceIntent(ACTION_STOP, 2)).build());

        if (mediaCard && mediaSession != null) {
            builder.setStyle(new Notification.MediaStyle()
                .setMediaSession(mediaSession.getSessionToken())
                .setShowActionsInCompactView(0));
        }
        return builder.build();
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        // 正在播放时从最近任务划掉 App：保活继续播放（避免系统清理任务导致息屏断流）
        if (PcmPlayer.get().isRunning()) {
            Log.i(TAG, "任务被移除，但仍在播放，保持前台服务");
            super.onTaskRemoved(rootIntent);
            return;
        }
        clearMediaSession();
        stopSelf();
        super.onTaskRemoved(rootIntent);
    }

    @Override
    public void onDestroy() {
        instance = null;
        try {
            if (screenReceiver != null) unregisterReceiver(screenReceiver);
        } catch (Exception ignored) { }
        try { NativePcmClient.get().stop(); } catch (Exception ignored) { }
        try { PcmPlayer.get().stop(); } catch (Exception ignored) { }
        try {
            if (mediaSession != null) {
                mediaSession.setActive(false);
                mediaSession.release();
                mediaSession = null;
            }
        } catch (Exception ignored) { }
        try {
            if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
        } catch (Exception ignored) { }
        try {
            if (wifiLock != null && wifiLock.isHeld()) wifiLock.release();
        } catch (Exception ignored) { }
        try {
            if (audioManager != null) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && focusRequest != null) {
                    audioManager.abandonAudioFocusRequest(focusRequest);
                } else {
                    audioManager.abandonAudioFocus(null);
                }
            }
        } catch (Exception ignored) { }
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
