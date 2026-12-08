package com.example.pcaudiolinkshell;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.graphics.Color;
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
    private void showNativeHome(String note) {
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
        if (webView != null) {
            webView.onResume();
            webView.resumeTimers();
        }
    }

    @Override
    protected void onStart() {
        super.onStart();
        // 回到前台：结束原生接管，网页自动重连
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
