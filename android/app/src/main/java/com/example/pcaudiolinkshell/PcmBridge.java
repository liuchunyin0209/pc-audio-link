package com.example.pcaudiolinkshell;

import android.util.Base64;
import android.webkit.JavascriptInterface;

/**
 * 暴露给网页的原生 PCM 桥：网页把 int16 裸数据 base64 后 postPcm，由 AudioTrack 直接播放。
 */
public class PcmBridge {

    // 息屏接管所需会话信息（由网页在连接/PCM 初始化时写入）
    private static volatile String sessionWsUrl = null;
    private static volatile String sessionCode = null;
    private static volatile String codec = "";
    private static volatile boolean takeoverEnabled = true;

    static String getWsUrl() { return sessionWsUrl; }
    static String getCode() { return sessionCode; }
    static String getCodec() { return codec; }
    static boolean isTakeoverEnabled() { return takeoverEnabled; }

    @JavascriptInterface
    public void setSessionInfo(String wsUrl, String code) {
        sessionWsUrl = wsUrl;
        sessionCode = code;
    }

    @JavascriptInterface
    public void setCodec(String name) {
        codec = name == null ? "" : name;
    }

    @JavascriptInterface
    public void setTakeoverEnabled(boolean enabled) {
        takeoverEnabled = enabled;
    }

    @JavascriptInterface
    public boolean isTakeoverActive() {
        return NativePcmClient.get().isActive();
    }

    @JavascriptInterface
    public boolean isAvailable() {
        return true;
    }

    @JavascriptInterface
    public void startPcm(int sampleRate, int channels) {
        PcmPlayer.get().start();
    }

    @JavascriptInterface
    public void stopPcm() {
        PcmPlayer.get().stop();
    }

    /** 页面主动断开：停止播放并清除锁屏/通知栏媒体卡片 */
    @JavascriptInterface
    public void stopAndClear() {
        PcmPlayer.get().stop();
        MediaPlaybackService.notifyStopped();
    }

    @JavascriptInterface
    public void postPcm(String base64) {
        try {
            byte[] data = Base64.decode(base64, Base64.DEFAULT);
            PcmPlayer.get().enqueue(data);
        } catch (Exception ignored) { }
    }

    @JavascriptInterface
    public void setVolume(float v) {
        PcmPlayer.get().setVolume(v);
    }

    @JavascriptInterface
    public int queuedMs() {
        return PcmPlayer.get().queuedMs();
    }
}
