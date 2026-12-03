package com.example.pcaudiolinkshell;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.text.InputType;
import android.view.Gravity;
import android.view.ViewGroup;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

/**
 * PC Audio Link 原生壳：
 * - 内嵌 WebView 加载现有 PWA 页面（配对码 / 播放逻辑全部复用）
 * - 前台服务保活，解决息屏后浏览器停播问题
 * - 长按屏幕可修改电脑地址
 */
public class MainActivity extends Activity {

    private static final String PREFS = "pcaudio";
    private static final String KEY_URL = "url";

    private WebView webView = null;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        // Android 13+ 需要通知权限，前台服务通知才能正常展示
        if (Build.VERSION.SDK_INT >= 33 &&
            checkSelfPermission("android.permission.POST_NOTIFICATIONS") != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{"android.permission.POST_NOTIFICATIONS"}, 1);
        }

        String url = prefs().getString(KEY_URL, "");
        if (url == null || url.trim().isEmpty()) {
            showSetupUI();
        } else {
            loadPlayer(url.trim());
        }
    }

    private SharedPreferences prefs() {
        return getSharedPreferences(PREFS, MODE_PRIVATE);
    }

    /** 首次使用：输入电脑地址 */
    private void showSetupUI() {
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setGravity(Gravity.CENTER);
        root.setPadding(dp(28), dp(28), dp(28), dp(28));
        root.setBackgroundColor(Color.parseColor("#080B16"));

        TextView title = new TextView(this);
        title.setText("PC Audio Link");
        title.setTextColor(Color.parseColor("#EEF2FF"));
        title.setTextSize(26);
        title.setGravity(Gravity.CENTER);
        root.addView(title, lp(0, 24));

        TextView hint = new TextView(this);
        hint.setText("输入电脑端显示的访问地址\n例如 http://192.168.1.10:7801\n（手机需与电脑在同一 Wi-Fi）");
        hint.setTextColor(Color.parseColor("#8B93AD"));
        hint.setTextSize(14);
        hint.setGravity(Gravity.CENTER);
        root.addView(hint, lp(0, 28));

        EditText input = new EditText(this);
        input.setHint("http://192.168.1.10:7801");
        input.setTextColor(Color.parseColor("#EEF2FF"));
        input.setHintTextColor(Color.parseColor("#5A6178"));
        input.setInputType(InputType.TYPE_TEXT_VARIATION_URI);
        input.setSingleLine(true);
        root.addView(input, lp(0, 20));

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
            loadPlayer(text);
        });
        root.addView(connect, lp(0, 0));

        setContentView(root);
    }

    /** 加载 PWA 页面 */
    private void loadPlayer(String url) {
        webView = new WebView(this);
        WebSettings s = webView.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        s.setLoadWithOverviewMode(true);
        s.setUseWideViewPort(true);

        webView.setWebViewClient(new WebViewClient());
        webView.setWebChromeClient(new WebChromeClient());

        // 长按修改地址
        webView.setOnLongClickListener(v -> {
            showEditDialog();
            return true;
        });

        setContentView(webView);
        webView.loadUrl(url);

        // 前台服务保活（息屏不断）
        Intent svc = new Intent(this, MediaPlaybackService.class);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            startForegroundService(svc);
        } else {
            startService(svc);
        }

        Toast.makeText(this, "长按屏幕可修改电脑地址", Toast.LENGTH_LONG).show();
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
    protected void onDestroy() {
        if (isFinishing()) {
            stopService(new Intent(this, MediaPlaybackService.class));
        }
        super.onDestroy();
    }

    private int dp(int v) {
        return Math.round(getResources().getDisplayMetrics().density * v);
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
