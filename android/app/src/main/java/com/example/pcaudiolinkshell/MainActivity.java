package com.example.pcaudiolinkshell;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.content.res.ColorStateList;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.Drawable;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.os.Build;
import android.os.Bundle;
import android.os.PowerManager;
import android.provider.Settings;
import android.net.Uri;
import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import com.google.zxing.integration.android.IntentIntegrator;
import com.google.zxing.integration.android.IntentResult;

import java.net.InetSocketAddress;
import java.net.Socket;
import java.net.URL;

/**
 * PC Audio Link 原生壳：
 * - 内嵌 WebView 加载现有 PWA 页面（配对码 / 播放逻辑全部复用）
 * - 前台服务保活，解决息屏后浏览器停播问题
 * - 长按屏幕可修改电脑地址
 */
public class MainActivity extends Activity {

    private static final String PREFS = "pcaudio";
    private static final String KEY_URL = "url";
    static final String KEY_CODE = "code";
    static final String KEY_LAN = "lan";
    static final String KEY_WAN = "wan";

    private WebView webView = null;
    private boolean fallbackShown = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        // Android 13+ 需要通知权限，前台服务通知才能正常展示
        if (Build.VERSION.SDK_INT >= 33 &&
            checkSelfPermission("android.permission.POST_NOTIFICATIONS") != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{"android.permission.POST_NOTIFICATIONS"}, 1);
        }

        // 方便用 PC Chrome chrome://inspect 调试 WebView 页面
        WebView.setWebContentsDebuggingEnabled(true);

        String url = prefs().getString(KEY_URL, "");
        if (url == null || url.trim().isEmpty()) {
            showNativeHome(null);
            return;
        }
        // 先探测上次节点是否可达：不可达就直接回原生首页，避免白屏
        final String lastUrl = url.trim();
        new Thread(() -> {
            boolean ok = probeUrl(lastUrl);
            runOnUiThread(() -> {
                if (ok) loadPlayer(lastUrl);
                else showNativeHome("上次节点不可达（可能已离开内网/隧道已变），请选择节点或扫码");
            });
        }).start();
    }

    /** TCP 探测节点是否可达（800ms） */
    private boolean probeUrl (String url) {
        try {
            URL u = new URL(url);
            String host = u.getHost();
            int port = u.getPort();
            if (port < 0) port = "https".equals(u.getProtocol()) ? 443 : 80;
            Socket s = new Socket();
            try {
                s.connect(new InetSocketAddress(host, port), 800);
                return true;
            } finally {
                try { s.close(); } catch (Exception ignored) { }
            }
        } catch (Exception e) {
            return false;
        }
    }

    private SharedPreferences prefs() {
        return getSharedPreferences(PREFS, MODE_PRIVATE);
    }

    /** 原生首页：保存的节点选择 + 扫码 + 手动输入（上次节点不可达时不再白屏） */
    private void showNativeHomeLegacy(String note) {
        disposeWebView();
        fallbackShown = true;

        String code = prefs().getString(KEY_CODE, "");
        String lan = prefs().getString(KEY_LAN, "");
        String wan = prefs().getString(KEY_WAN, "");
        String last = prefs().getString(KEY_URL, "");

        ScrollView scroll = new ScrollView(this);
        scroll.setBackgroundColor(Color.parseColor("#080B16"));
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setGravity(Gravity.CENTER_HORIZONTAL);
        root.setPadding(dp(24), dp(24), dp(24), dp(24));
        scroll.addView(root);

        TextView title = new TextView(this);
        title.setText("PC Audio Link");
        title.setTextColor(Color.parseColor("#EEF2FF"));
        title.setTextSize(26);
        title.setGravity(Gravity.CENTER);
        root.addView(title, lp(0, 16));

        if (note != null && !note.isEmpty()) {
            TextView warn = new TextView(this);
            warn.setText(note);
            warn.setTextColor(Color.parseColor("#FFB86B"));
            warn.setTextSize(14);
            warn.setGravity(Gravity.CENTER);
            root.addView(warn, lp(0, 18));
        }

        // 已保存的节点：一键重载（内网/外网），无需重新扫码
        if (code != null && !code.isEmpty() && (lan != null && !lan.isEmpty() || wan != null && !wan.isEmpty())) {
            TextView saved = new TextView(this);
            saved.setText("已保存节点（配对码 " + code + "）");
            saved.setTextColor(Color.parseColor("#8B93AD"));
            saved.setTextSize(13);
            saved.setGravity(Gravity.CENTER);
            root.addView(saved, lp(0, 10));

            if (last != null && !last.isEmpty()) {
                Button again = new Button(this);
                again.setText("重载上次节点：" + hostOf(last));
                again.setOnClickListener(v -> loadWithProbe(last));
                root.addView(again, lp(0, 0));
            }
            if (lan != null && !lan.isEmpty()) {
                Button bLan = new Button(this);
                bLan.setText("内网节点：" + hostOf(lan));
                bLan.setOnClickListener(v -> loadNode(lan));
                root.addView(bLan, lp(0, 0));
            }
            if (wan != null && !wan.isEmpty()) {
                Button bWan = new Button(this);
                bWan.setText("外网节点：" + hostOf(wan));
                bWan.setOnClickListener(v -> loadNode(wan));
                root.addView(bWan, lp(0, 0));
            }
        }

        TextView hint = new TextView(this);
        hint.setText("手动输入电脑端显示的地址（可带 ?c= 配对码）");
        hint.setTextColor(Color.parseColor("#8B93AD"));
        hint.setTextSize(13);
        hint.setGravity(Gravity.CENTER);
        root.addView(hint, lp(0, 12));

        EditText input = new EditText(this);
        input.setHint("http://192.168.1.10:7801");
        input.setText(last != null ? last : "");
        input.setTextColor(Color.parseColor("#EEF2FF"));
        input.setHintTextColor(Color.parseColor("#5A6178"));
        input.setInputType(InputType.TYPE_TEXT_VARIATION_URI);
        input.setSingleLine(true);
        root.addView(input, lp(0, 12));

        Button connect = new Button(this);
        connect.setText("连接");
        connect.setOnClickListener(v -> {
            String text = input.getText().toString().trim();
            if (text.isEmpty()) {
                Toast.makeText(this, "请输入电脑地址", Toast.LENGTH_SHORT).show();
                return;
            }
            if (!text.startsWith("http://") && !text.startsWith("https://")) {
                text = "http://" + text;
            }
            prefs().edit().putString(KEY_URL, text).apply();
            loadWithProbe(text);
        });
        root.addView(connect, lp(0, 0));

        Button scan = new Button(this);
        scan.setText("扫码连接");
        scan.setOnClickListener(v -> startScan());
        root.addView(scan, lp(0, 0));

        Button battery = new Button(this);
        battery.setText("电池优化：设为无限制（推荐）");
        battery.setOnClickListener(v -> openBatterySettings());
        root.addView(battery, lp(0, 0));

        setContentView(scroll);
        applySystemBarInsets(scroll);
        scroll.setFocusableInTouchMode(true);
        scroll.requestFocus();
    }

    /** 原生首页（深色卡片风格） */
    private void showNativeHome(String note) {
        disposeWebView();
        fallbackShown = true;

        final int C_BG = 0xFF080B16;
        final int C_SURFACE = 0xFF141C2E;
        final int C_FIELD = 0xFF0F1626;
        final int C_TEXT = 0xFFEEF2FF;
        final int C_MUTED = 0xFF8B93AD;
        final int C_ACCENT = 0xFF35D0BA;
        final int C_BLUE = 0xFF4C8DFF;
        final int C_PURPLE = 0xFFA78BFA;
        final int C_WARN = 0xFFFFB86B;

        String code = prefs().getString(KEY_CODE, "");
        String lan = prefs().getString(KEY_LAN, "");
        String wan = prefs().getString(KEY_WAN, "");
        String last = prefs().getString(KEY_URL, "");

        ScrollView scroll = new ScrollView(this);
        scroll.setBackgroundColor(C_BG);
        scroll.setFillViewport(true);
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setPadding(dp(20), dp(18), dp(20), dp(28));
        scroll.addView(root, new ScrollView.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        // 顶部：图标 + 标题
        LinearLayout header = new LinearLayout(this);
        header.setOrientation(LinearLayout.HORIZONTAL);
        header.setGravity(Gravity.CENTER_VERTICAL);
        ImageView icon = new ImageView(this);
        icon.setImageResource(R.mipmap.ic_app);
        LinearLayout.LayoutParams iconLp = new LinearLayout.LayoutParams(dp(44), dp(44));
        iconLp.rightMargin = dp(12);
        header.addView(icon, iconLp);
        LinearLayout titles = new LinearLayout(this);
        titles.setOrientation(LinearLayout.VERTICAL);
        titles.addView(textView("PC Audio Link", C_TEXT, 21, true));
        TextView sub = textView("电脑声音 · 蓝牙耳机", C_MUTED, 12, false);
        sub.setPadding(0, dp(2), 0, 0);
        titles.addView(sub);
        header.addView(titles, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        root.addView(header, lp(0, 4));

        if (note != null && !note.isEmpty()) {
            TextView warn = textView(note, C_WARN, 13, false);
            warn.setPadding(dp(14), dp(12), dp(14), dp(12));
            warn.setBackground(rounded(0xFF2A1B10, 12, 0x55FFB86B, 1));
            root.addView(warn, lp(0, 16));
        }

        boolean hasNodes = code != null && !code.isEmpty() && ((lan != null && !lan.isEmpty()) || (wan != null && !wan.isEmpty()));
        if (hasNodes) {
            root.addView(sectionLabel("已保存节点", "配对码 " + code, C_MUTED), lp(0, 10));
            if (last != null && !last.isEmpty()) {
                root.addView(nodeCard("上次使用", hostOf(last), C_BLUE, () -> loadWithProbe(last)), lp(0, 8));
            }
            if (lan != null && !lan.isEmpty()) {
                root.addView(nodeCard("内网节点", hostOf(lan), C_ACCENT, () -> loadNode(lan)), lp(0, 8));
            }
            if (wan != null && !wan.isEmpty()) {
                root.addView(nodeCard("外网节点", hostOf(wan), C_PURPLE, () -> loadNode(wan)), lp(0, 8));
            }
        }

        root.addView(sectionLabel("手动输入地址", "可带 ?c= 配对码", C_MUTED), lp(0, 14));
        EditText input = new EditText(this);
        input.setHint("http://192.168.1.10:7801");
        input.setText(last != null ? last : "");
        input.setTextColor(C_TEXT);
        input.setHintTextColor(0xFF5A6178);
        input.setTextSize(14);
        input.setSingleLine(true);
        input.setInputType(InputType.TYPE_TEXT_VARIATION_URI);
        input.setPadding(dp(14), dp(13), dp(14), dp(13));
        input.setBackground(rounded(C_FIELD, 12, 0x22FFFFFF, 1));
        root.addView(input, lp(0, 10));

        TextView connect = actionButton("连接", gradient(C_ACCENT, C_BLUE), 0xFF06121F, true);
        connect.setOnClickListener(v -> {
            String text = input.getText().toString().trim();
            if (text.isEmpty()) {
                Toast.makeText(this, "请输入电脑地址", Toast.LENGTH_SHORT).show();
                return;
            }
            if (!text.startsWith("http://") && !text.startsWith("https://")) text = "http://" + text;
            prefs().edit().putString(KEY_URL, text).apply();
            loadWithProbe(text);
        });
        root.addView(connect, lp(0, 10));

        TextView scan = actionButton("扫码连接", rounded(C_FIELD, 14, 0x33FFFFFF, 1), 0xFF7DD3FC, false);
        scan.setOnClickListener(v -> startScan());
        root.addView(scan, lp(0, 10));

        TextView battery = textView("电池优化：设为无限制（推荐）", 0xFF6F7891, 13, false);
        battery.setGravity(Gravity.CENTER);
        battery.setPadding(dp(8), dp(12), dp(8), dp(12));
        battery.setOnClickListener(v -> openBatterySettings());
        root.addView(battery, lp(0, 2));

        root.addView(sectionLabel("使用说明", "", C_MUTED), lp(0, 22));
        root.addView(infoCard(new String[]{
            "手机先连好蓝牙耳机，确认媒体音频走耳机",
            "电脑端保持运行，配对码 12 小时内有效",
            "离开内网或隧道变化时，在本页选择节点即可恢复",
            "长按播放页可随时修改电脑地址"
        }), lp(0, 10));

        String ver = "";
        try { ver = getPackageManager().getPackageInfo(getPackageName(), 0).versionName; } catch (Exception ignored) { }
        TextView build = textView("PC Audio Link v" + (ver == null ? "" : ver) + " · 原生壳", 0xFF4E5670, 11, false);
        build.setGravity(Gravity.CENTER);
        build.setPadding(0, dp(22), 0, dp(6));
        root.addView(build, lp(0, 0));

        setContentView(scroll);
        applySystemBarInsets(scroll);
        scroll.setFocusableInTouchMode(true);
        scroll.requestFocus();
    }

    private LinearLayout infoCard(String[] lines) {
        LinearLayout card = new LinearLayout(this);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setPadding(dp(16), dp(14), dp(16), dp(15));
        card.setBackground(rounded(0xFF141C2E, 14, 0x1AFFFFFF, 1));
        for (int i = 0; i < lines.length; i++) {
            LinearLayout row = new LinearLayout(this);
            row.setOrientation(LinearLayout.HORIZONTAL);
            TextView dot = textView("·", 0xFF35D0BA, 15, true);
            dot.setPadding(0, 0, dp(8), 0);
            row.addView(dot);
            TextView text = textView(lines[i], 0xFFB7C0D8, 13, false);
            text.setLineSpacing(dp(2), 1f);
            row.addView(text, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
            LinearLayout.LayoutParams rowLp = lp(0, i == lines.length - 1 ? 0 : 9);
            card.addView(row, rowLp);
        }
        return card;
    }

    private TextView textView(String text, int color, float sizeSp, boolean bold) {
        TextView tv = new TextView(this);
        tv.setText(text);
        tv.setTextColor(color);
        tv.setTextSize(sizeSp);
        if (bold) tv.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        return tv;
    }

    private TextView sectionLabel(String left, String right, int color) {
        TextView tv = new TextView(this);
        tv.setText(left + (right == null || right.isEmpty() ? "" : "　·　" + right));
        tv.setTextColor(color);
        tv.setTextSize(12);
        tv.setLetterSpacing(0.04f);
        return tv;
    }

    private TextView actionButton(String label, Drawable bg, int fg, boolean bold) {
        TextView tv = textView(label, fg, 15, bold);
        tv.setGravity(Gravity.CENTER);
        tv.setPadding(dp(16), dp(14), dp(16), dp(14));
        tv.setBackground(bg);
        tv.setClickable(true);
        tv.setFocusable(true);
        return tv;
    }

    private LinearLayout nodeCard(String kind, String host, int kindColor, Runnable onClick) {
        LinearLayout card = new LinearLayout(this);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setPadding(dp(16), dp(12), dp(16), dp(13));
        card.setBackground(rippleRound(0xFF141C2E, 14));
        card.setClickable(true);
        card.setFocusable(true);
        card.setOnClickListener(v -> onClick.run());

        TextView k = textView(kind + "　›", kindColor, 11, true);
        k.setLetterSpacing(0.05f);
        card.addView(k);
        TextView h = textView(host, 0xFFEEF2FF, 14, false);
        h.setPadding(0, dp(3), 0, 0);
        card.addView(h);
        return card;
    }

    private Drawable rounded(int fill, int radiusDp, int strokeColor, int strokeDp) {
        GradientDrawable g = new GradientDrawable();
        g.setColor(fill);
        g.setCornerRadius(dp(radiusDp));
        if (strokeColor != 0) g.setStroke(dp(strokeDp), strokeColor);
        return g;
    }

    private Drawable rippleRound(int fill, int radiusDp) {
        return new RippleDrawable(ColorStateList.valueOf(0x33FFFFFF), rounded(fill, radiusDp, 0, 0), rounded(0x33FFFFFF, radiusDp, 0, 0));
    }

    private Drawable gradient(int from, int to) {
        GradientDrawable g = new GradientDrawable(GradientDrawable.Orientation.LEFT_RIGHT, new int[]{from, to});
        g.setCornerRadius(dp(14));
        return g;
    }

    private String hostOf(String url) {
        try { return new URL(url).getHost(); } catch (Exception e) { return url; }
    }

    /** 探测后再加载，避免白屏 */
    private void loadWithProbe(String url) {
        new Thread(() -> {
            boolean ok = probeUrl(url);
            runOnUiThread(() -> {
                if (ok) loadPlayer(url);
                else showNativeHome("节点不可达：" + hostOf(url) + "，请选择其他节点或扫码");
            });
        }).start();
    }

    /** 用保存的节点 + 配对码 + 自动连接加载 */
    private void loadNode(String base) {
        String code = prefs().getString(KEY_CODE, "");
        String url = base.replaceAll("/+$", "") + "/";
        if (code != null && !code.isEmpty()) url += "?c=" + code + "&auto=1";
        prefs().edit().putString(KEY_URL, url).apply();
        loadWithProbe(url);
    }

    private void disposeWebView() {
        if (webView != null) {
            try {
                webView.stopLoading();
                webView.loadUrl("about:blank");
                webView.removeAllViews();
                webView.destroy();
            } catch (Exception ignored) { }
            webView = null;
        }
    }

    /** 申请忽略电池优化（部分厂商还需要在系统设置里将“省电策略”改为无限制） */
    private void openBatterySettings() {
        try {
            PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE);
            if (pm != null && pm.isIgnoringBatteryOptimizations(getPackageName())) {
                Toast.makeText(this, "已允许后台运行；如仍被杀，请在系统设置把省电策略设为“无限制”", Toast.LENGTH_LONG).show();
            }
            Intent i = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
                Uri.parse("package:" + getPackageName()));
            startActivity(i);
        } catch (Exception e) {
            try {
                startActivity(new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS));
            } catch (Exception e2) {
                Toast.makeText(this, "无法打开电池优化设置，请手动在系统设置中配置", Toast.LENGTH_LONG).show();
            }
        }
    }

    /** 拉起扫码页（ZXing），扫码结果在 onActivityResult 里处理 */
    void startScan() {
        IntentIntegrator integrator = new IntentIntegrator(this);
        integrator.setDesiredBarcodeFormats(IntentIntegrator.QR_CODE);
        integrator.setPrompt("将电脑端的二维码放入框内");
        integrator.setBeepEnabled(false);
        integrator.setOrientationLocked(true);
        integrator.initiateScan();
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        IntentResult result = IntentIntegrator.parseActivityResult(requestCode, resultCode, data);
        if (result != null && result.getContents() != null) {
            String url = result.getContents().trim();
            if (url.startsWith("http://") || url.startsWith("https://")) {
                prefs().edit().putString(KEY_URL, url).apply();
                loadPlayer(url);
            } else {
                Toast.makeText(this, "二维码内容不是有效地址", Toast.LENGTH_SHORT).show();
            }
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    /** 加载 PWA 页面 */
    private void loadPlayer(String url) {
        fallbackShown = false;
        webView = new WebView(this);
        webView.setBackgroundColor(Color.parseColor("#080B16"));
        WebSettings s = webView.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        s.setLoadWithOverviewMode(true);
        s.setUseWideViewPort(true);

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                injectSafeArea(view);
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                super.onReceivedError(view, request, error);
                if (request != null && request.isForMainFrame()) {
                    fallback("页面加载失败：" + (error != null ? error.getDescription() : ""));
                }
            }

            @Override
            public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse response) {
                super.onReceivedHttpError(view, request, response);
                if (request != null && request.isForMainFrame() && response != null && response.getStatusCode() >= 400) {
                    fallback("页面返回错误：HTTP " + response.getStatusCode());
                }
            }
        });
        webView.setWebChromeClient(new WebChromeClient());
        // 无损 PCM 原生播放桥（AudioTrack），绕开 WebView 音频重采样/路由问题
        webView.addJavascriptInterface(new PcmBridge(this), "PCLinkNative");

        // 长按修改地址
        webView.setOnLongClickListener(v -> {
            showEditDialog();
            return true;
        });

        setContentView(webView);
        applySystemBarInsets(webView);
        // 加时间戳绕过 WebView 缓存，确保每次启动都拿到电脑端最新页面
        String fresh = url + (url.contains("?") ? "&" : "?") + "_v=" + System.currentTimeMillis();
        webView.loadUrl(fresh);

        // 前台服务保活（息屏不断）
        Intent svc = new Intent(this, MediaPlaybackService.class);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            startForegroundService(svc);
        } else {
            startService(svc);
        }

        Toast.makeText(this, "长按屏幕可修改电脑地址", Toast.LENGTH_LONG).show();
    }

    /** 页面加载失败：回原生首页，避免白屏与死路 */
    private void fallback(String why) {
        if (fallbackShown) return;
        fallbackShown = true;
        runOnUiThread(() -> showNativeHome(why + "，请重选节点或扫码"));
    }

    private void showEditDialog() {
        EditText input = new EditText(this);
        input.setSingleLine(true);
        input.setInputType(InputType.TYPE_TEXT_VARIATION_URI);
        input.setText(prefs().getString(KEY_URL, ""));

        new AlertDialog.Builder(this)
            .setTitle("电脑地址")
            .setView(input)
            .setPositiveButton("保存并重载", (d, w) -> {
                String text = input.getText().toString().trim();
                if (!text.startsWith("http://") && !text.startsWith("https://")) {
                    text = "http://" + text;
                }
                prefs().edit().putString(KEY_URL, text).apply();
                if (webView != null) webView.loadUrl(text);
            })
            .setNegativeButton("取消", null)
            .setNeutralButton("扫码", (d, w) -> startScan())
            .show();
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
            return;
        }
        if (webView != null) {
            new AlertDialog.Builder(this)
                .setMessage("退出后音频将停止，确定退出？")
                .setPositiveButton("退出", (d, w) -> finish())
                .setNegativeButton("取消", null)
                .show();
        } else {
            super.onBackPressed();
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        // 回到前台（且已解锁）：结束原生接管，交还网页
        try {
            MediaPlaybackService svc = MediaPlaybackService.getInstance();
            if (svc != null) svc.handleAppForeground();
        } catch (Exception ignored) { }
        if (webView != null) {
            webView.onResume();
            webView.resumeTimers();
        }
    }

    @Override
    protected void onStart() {
        super.onStart();
        // 回到前台：结束原生接管（服务内部会判断是否已解锁），网页自动重连
        try {
            MediaPlaybackService svc = MediaPlaybackService.getInstance();
            if (svc != null) svc.handleAppForeground();
        } catch (Exception ignored) { }
    }

    @Override
    protected void onStop() {
        // 切到其他应用/桌面：交给原生接管，避免 WebView 后台被冻结后断音
        try {
            MediaPlaybackService svc = MediaPlaybackService.getInstance();
            if (svc != null) svc.handleAppBackground();
        } catch (Exception ignored) { }
        super.onStop();
    }

    @Override
    protected void onDestroy() {
        if (isFinishing()) {
            try { PcmPlayer.get().stop(); } catch (Exception ignored) { }
            stopService(new Intent(this, MediaPlaybackService.class));
        }
        super.onDestroy();
    }

    /** 把状态栏/导航栏内边距以 CSS 变量注入页面，修正 WebView 顶栏被遮挡 */
    private void injectSafeArea(WebView view) {
        try {
            WindowInsets insets = view.getRootWindowInsets();
            float density = getResources().getDisplayMetrics().density;
            int top = 0;
            int bottom = 0;
            if (insets != null) {
                if (Build.VERSION.SDK_INT >= 30) {
                    android.graphics.Insets in = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
                    top = in.top;
                    bottom = in.bottom;
                } else {
                    top = insets.getSystemWindowInsetTop();
                    bottom = insets.getSystemWindowInsetBottom();
                }
            }
            int topCss = Math.round(top / density);
            int bottomCss = Math.round(bottom / density);
            view.evaluateJavascript(
                "document.documentElement.style.setProperty('--safe-top','" + topCss + "px');" +
                "document.documentElement.style.setProperty('--safe-bottom','" + bottomCss + "px');",
                null);
        } catch (Exception ignored) { }
    }

    private int dp(int v) {
        return Math.round(getResources().getDisplayMetrics().density * v);
    }

    /** Android 15+ 强制 edge-to-edge，给内容加系统栏与输入法内边距，避免被状态栏/导航栏遮挡 */
    private void applySystemBarInsets(View view) {
        view.setOnApplyWindowInsetsListener((v, insets) -> {
            int l;
            int t;
            int r;
            int b;
            if (Build.VERSION.SDK_INT >= 30) {
                android.graphics.Insets in = insets.getInsets(
                    WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                l = in.left;
                t = in.top;
                r = in.right;
                b = in.bottom;
            } else {
                l = insets.getSystemWindowInsetLeft();
                t = insets.getSystemWindowInsetTop();
                r = insets.getSystemWindowInsetRight();
                b = insets.getSystemWindowInsetBottom();
            }
            v.setPadding(l, t, r, b);
            return insets;
        });
    }

    private LinearLayout.LayoutParams lp(int l, int b) {
        LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        );
        p.leftMargin = l;
        p.bottomMargin = b;
        return p;
    }
}
