package com.example.pcaudiolinkshell;

import android.os.Handler;
import android.os.Looper;
import android.util.Log;

import org.json.JSONObject;

import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.WebSocket;
import okhttp3.WebSocketListener;
import okio.ByteString;

import java.util.concurrent.TimeUnit;

/**
 * 息屏接管：原生 WebSocket 客户端。以手机身份连接信令服务，请求电脑端切中继，
 * 直接接收裸 PCM 喂给 PcmPlayer —— 整个接收过程不经过 WebView。
 *
 * 仅支持无损 PCM（Opus 需要原生解码器，暂不接管）。
 */
public final class NativePcmClient {

    private static final String TAG = "NativePcm";
    private static final NativePcmClient INSTANCE = new NativePcmClient();

    public static NativePcmClient get() {
        return INSTANCE;
    }

    private final OkHttpClient client = new OkHttpClient.Builder()
        .pingInterval(15, TimeUnit.SECONDS)
        .build();
    private final Handler handler = new Handler(Looper.getMainLooper());

    private WebSocket ws;
    private volatile boolean active = false;
    private String wsUrl;
    private String code;
    private int retries = 0;
    private boolean startedPlayer = false;

    private NativePcmClient() { }

    public boolean isActive() {
        return active;
    }

    public synchronized void start(String url, String joinCode) {
        if (active) return;
        if (url == null || url.isEmpty() || joinCode == null || joinCode.isEmpty()) {
            Log.w(TAG, "缺少会话信息，无法接管");
            return;
        }
        active = true;
        wsUrl = url;
        code = joinCode;
        retries = 0;
        startedPlayer = false;
        Log.i(TAG, "开始原生接管: " + url + " code=" + joinCode);
        connect();
    }

    private void connect() {
        if (!active) return;
        Request req;
        try {
            req = new Request.Builder().url(wsUrl).build();
        } catch (Exception e) {
            Log.w(TAG, "URL 无效: " + e.getMessage());
            stop();
            return;
        }
        ws = client.newWebSocket(req, new WebSocketListener() {
            @Override
            public void onOpen(WebSocket webSocket, Response response) {
                retries = 0;
                Log.i(TAG, "已连接信令服务");
                webSocket.send("{\"t\":\"hello\",\"role\":\"phone\",\"code\":\"" + code + "\"}");
            }

            @Override
            public void onMessage(WebSocket webSocket, String text) {
                try {
                    JSONObject o = new JSONObject(text);
                    String t = o.optString("t");
                    if ("hello-ok".equals(t)) {
                        // 请求电脑端立刻切中继（原生侧不具备 WebRTC 协商能力）
                        webSocket.send("{\"t\":\"relay\",\"action\":\"request\"}");
                        Log.i(TAG, "已请求中继");
                    } else if ("relay".equals(t) && "start".equals(o.optString("action"))) {
                        JSONObject f = o.optJSONObject("format");
                        String codec = f != null ? f.optString("codec") : "";
                        if (!"pcm".equals(codec)) {
                            Log.w(TAG, "非 PCM 中继（" + codec + "），取消原生接管");
                            stop();
                        }
                    } else if ("error".equals(t)) {
                        String errCode = o.optString("code");
                        Log.w(TAG, "服务端错误: " + errCode + " " + o.optString("message"));
                        if ("replaced".equals(errCode) || "room_not_found".equals(errCode)
                            || "room_expired".equals(errCode) || "room_closed".equals(errCode)) {
                            stop();
                        }
                    }
                } catch (Exception ignored) { }
            }

            @Override
            public void onMessage(WebSocket webSocket, ByteString bytes) {
                byte[] data = bytes.toByteArray();
                if (!startedPlayer) {
                    startedPlayer = true;
                    PcmPlayer.get().start();
                    Log.i(TAG, "收到 PCM，开始播放");
                }
                PcmPlayer.get().enqueue(data);
            }

            @Override
            public void onFailure(WebSocket webSocket, Throwable t, Response response) {
                Log.w(TAG, "连接失败: " + t.getMessage());
                if (!active) return;
                // 息屏期间无限重试（退避封顶 10s），隧道/网络恢复后自动续播
                retries++;
                long delay = Math.min(10000L, Math.max(1000L, 1000L * retries));
                handler.postDelayed(NativePcmClient.this::connect, delay);
            }

            @Override
            public void onClosed(WebSocket webSocket, int code, String reason) {
                Log.i(TAG, "连接关闭: " + code + " " + reason);
                // 非本地主动关闭（服务端/网络原因）时继续重试
                if (active) {
                    retries++;
                    long delay = Math.min(10000L, Math.max(1000L, 1000L * retries));
                    handler.postDelayed(NativePcmClient.this::connect, delay);
                }
            }
        });
    }

    public synchronized void stop() {
        if (!active && ws == null) return;
        active = false;
        if (ws != null) {
            try { ws.close(1000, "takeover end"); } catch (Exception ignored) { }
            ws = null;
        }
        handler.removeCallbacksAndMessages(null);
        PcmPlayer.get().stop();
        Log.i(TAG, "原生接管结束");
    }
}
