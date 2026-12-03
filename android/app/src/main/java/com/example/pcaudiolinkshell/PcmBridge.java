package com.example.pcaudiolinkshell;

import android.util.Base64;
import android.webkit.JavascriptInterface;

/**
 * 暴露给网页的原生 PCM 桥：网页把 int16 裸数据 base64 后 postPcm，由 AudioTrack 直接播放。
 */
public class PcmBridge {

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
