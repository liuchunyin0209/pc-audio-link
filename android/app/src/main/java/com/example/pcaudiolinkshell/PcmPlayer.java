package com.example.pcaudiolinkshell;

import android.media.AudioAttributes;
import android.media.AudioFormat;
import android.media.AudioTrack;
import android.os.SystemClock;
import android.util.Log;

import java.util.ArrayDeque;

/**
 * 原生 PCM 播放器：AudioTrack 固定 48kHz/16bit/立体声，USAGE_MEDIA。
 * 队列带背压与丢弃策略（积压超过 ~500ms 丢最旧包），保证延迟可控。
 */
public final class PcmPlayer {

    private static final int SAMPLE_RATE = 48000;
    private static final int MAX_QUEUE_BYTES = 96000; // ≈500ms
    private static PcmPlayer instance;

    public static synchronized PcmPlayer get() {
        if (instance == null) instance = new PcmPlayer();
        return instance;
    }

    private AudioTrack track;
    private Thread thread;
    private volatile boolean running = false;
    private volatile boolean paused = false;
    private final Object writeLock = new Object();
    private final ArrayDeque<byte[]> queue = new ArrayDeque<>();
    private int queuedBytes = 0;
    private float volume = 1f;

    public synchronized boolean isRunning() {
        return running;
    }

    public synchronized boolean isPaused() {
        return paused;
    }

    public synchronized void start() {
        if (running) {
            resume();
            return;
        }
        int minBuf = AudioTrack.getMinBufferSize(
            SAMPLE_RATE,
            AudioFormat.CHANNEL_OUT_STEREO,
            AudioFormat.ENCODING_PCM_16BIT);
        int bufSize = Math.max(minBuf * 2, 38400); // ≈200ms

        AudioAttributes attrs = new AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_MEDIA)
            .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
            .build();
        AudioFormat format = new AudioFormat.Builder()
            .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
            .setSampleRate(SAMPLE_RATE)
            .setChannelMask(AudioFormat.CHANNEL_OUT_STEREO)
            .build();

        track = new AudioTrack.Builder()
            .setAudioAttributes(attrs)
            .setAudioFormat(format)
            .setTransferMode(AudioTrack.MODE_STREAM)
            .setBufferSizeInBytes(bufSize)
            .build();
        track.setVolume(volume);
        track.play();

        running = true;
        paused = false;
        thread = new Thread(this::loop, "pcm-writer");
        thread.setDaemon(true);
        thread.start();
        MediaPlaybackService.notifyNativePlaying(true);
    }

    private void loop() {
        long lastLog = 0;
        while (running) {
            byte[] data = null;
            synchronized (this) {
                if (queue.isEmpty() || paused) {
                    try {
                        wait(50);
                    } catch (InterruptedException ignored) { }
                }
                if (!queue.isEmpty() && !paused) {
                    data = queue.poll();
                    queuedBytes -= data.length;
                }
            }
            if (data != null) {
                synchronized (writeLock) {
                    if (track != null && running) {
                        try {
                            track.write(data, 0, data.length);
                        } catch (Exception ignored) { }
                    }
                }
            }
            long now = SystemClock.uptimeMillis();
            if (now - lastLog >= 5000) {
                lastLog = now;
                Log.i("PcmPlayer", "queue=" + queuedMs() + "ms paused=" + paused
                    + " running=" + running + " state=" + (track != null ? track.getPlayState() : -1));
            }
        }
    }

    public void enqueue(byte[] data) {
        if (data == null || data.length == 0) return;
        synchronized (this) {
            if (!running || paused) return;
            queue.add(data);
            queuedBytes += data.length;
            // 积压保护：超过 500ms 丢最旧的包，避免延迟无限增长
            while (queuedBytes > MAX_QUEUE_BYTES && !queue.isEmpty()) {
                byte[] old = queue.poll();
                queuedBytes -= old.length;
            }
            notifyAll();
        }
    }

    public void setVolume(float v) {
        volume = Math.max(0f, Math.min(1f, v));
        synchronized (this) {
            if (track != null) {
                try { track.setVolume(volume); } catch (Exception ignored) { }
            }
        }
    }

    public synchronized int queuedMs() {
        return queuedBytes * 1000 / (SAMPLE_RATE * 2 * 2);
    }

    public void pause() {
        synchronized (this) {
            if (!running) return;
            paused = true;
            // 丢弃积压，恢复时从最新数据开始，避免延迟越积越大
            queue.clear();
            queuedBytes = 0;
            if (track != null) {
                try { track.pause(); } catch (Exception ignored) { }
                try { track.flush(); } catch (Exception ignored) { }
            }
            notifyAll();
        }
        MediaPlaybackService.notifyNativePlaying(false);
    }

    public void resume() {
        synchronized (this) {
            if (!running) return;
            paused = false;
            if (track != null) {
                try { track.play(); } catch (Exception ignored) { }
            }
            notifyAll();
        }
        MediaPlaybackService.notifyNativePlaying(true);
    }

    public synchronized void stop() {
        running = false;
        paused = false;
        notifyAll();
        // 先 pause/flush 解除可能阻塞的 write，再等写线程退出，最后才 release，避免原生崩溃
        if (track != null) {
            try { track.pause(); } catch (Exception ignored) { }
            try { track.flush(); } catch (Exception ignored) { }
        }
        if (thread != null) {
            try { thread.join(500); } catch (InterruptedException ignored) { }
            thread = null;
        }
        synchronized (writeLock) {
            if (track != null) {
                try { track.stop(); } catch (Exception ignored) { }
                try { track.release(); } catch (Exception ignored) { }
                track = null;
            }
        }
        queue.clear();
        queuedBytes = 0;
        MediaPlaybackService.notifyNativePlaying(false);
    }
}
