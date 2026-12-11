package com.example.pcaudiolinkshell;

import android.app.Activity;
import android.util.Base64;
import android.webkit.JavascriptInterface;

import java.net.InetSocketAddress;
import java.net.Socket;
import java.net.URL;

/**
 * 暴露给网页的原生 PCM 桥：网页把 int16 裸数据 base64 后 postPcm，由 AudioTrack 直接播放。
 */
public class PcmBridge {

    private final Activity activity;

    public PcmBridge(Activity activity) {
        this.activity = activity;
    }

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

    /** 网页上报保存的节点（内网/外网/配对码），供原生首页一键重载 */
    @JavascriptInterface
    public void setNodes(String lan, String wan, String code) {
        if (activity == null) return;
        activity.getSharedPreferences("pcaudio", android.content.Context.MODE_PRIVATE)
            .edit()
            .putString("lan", lan == null ? "" : lan)
            .putString("wan", wan == null ? "" : wan)
            .putString("code", code == null ? "" : code)
            .apply();
    }

    /** 页面内“扫码”按钮：调起原生扫码页 */
    @JavascriptInterface
    public void scanQr() {
        if (!(activity instanceof MainActivity)) return;
        final MainActivity main = (MainActivity) activity;
        main.runOnUiThread(() -> {
            try { main.startScan(); } catch (Exception ignored) { }
        });
    }

    /** 调试：立即触发/结束原生接管（用于验证息屏逻辑，不影响正式流程） */
    @JavascriptInterface
    public void debugStartTakeover() {
        NativePcmClient.get().start(sessionWsUrl, sessionCode);
    }

    @JavascriptInterface
    public void debugStopTakeover() {
        NativePcmClient.get().stop();
    }

    /** 调试：模拟解锁事件（仅 debug） */
    @JavascriptInterface
    public void debugUserPresent() {
        MediaPlaybackService svc = MediaPlaybackService.getInstance();
        if (svc != null) svc.debugUserPresent();
    }

    @JavascriptInterface
    public boolean isTakeoverActive() {
        return NativePcmClient.get().isActive();
    }

    /** 原生 TCP 探测节点是否可达（绕开 CORS/混合内容限制），供网络切换选路 */
    @JavascriptInterface
    public boolean probeHost(String baseUrl) {
        try {
            URL u = new URL(baseUrl);
            String host = u.getHost();
            int port = u.getPort();
            if (port < 0) port = "https".equals(u.getProtocol()) ? 443 : 80;
            if (port <= 0) port = 80;
            Socket s = new Socket();
            try {
                s.connect(new InetSocketAddress(host, port), 900);
                return true;
            } finally {
                try { s.close(); } catch (Exception ignored) { }
            }
        } catch (Exception e) {
            return false;
        }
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
