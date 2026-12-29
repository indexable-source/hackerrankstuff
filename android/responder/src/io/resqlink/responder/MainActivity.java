package io.resqlink.responder;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.media.Ringtone;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Bundle;
import android.os.Vibrator;
import android.speech.tts.TextToSpeech;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import java.util.Locale;

/**
 * ResQLink Responder APK wrapper (Android 8.1 lightweight field-unit WebView).
 * ZERO camera/microphone permissions. Provides loud escalation buzzer + TTS via ResQNative.
 * Compiled against Android API 23 framework using zero-Gradle aapt2 + javac --release 8 + dx.
 */
public class MainActivity extends Activity {
    private static final String PREFS_NAME = "resqlink_prefs";
    private static final String KEY_SITE_URL = "site_url";
    private static final String PAGE_PATH = "/responder?apk=1";
    private static final long[] ESCALATION_PATTERN = new long[] { 0L, 300L, 120L, 300L, 120L, 500L };

    private WebView web;
    private TextToSpeech tts;
    private volatile boolean ttsReady;
    private volatile boolean showingSetup;
    private volatile String currentTargetUrl;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);

        initTts();

        web = new WebView(this);
        web.setBackgroundColor(0xFF111316);

        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setDatabaseEnabled(true);
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);

        settings.setGeolocationEnabled(true);
        if (android.os.Build.VERSION.SDK_INT >= 23
                && checkSelfPermission(android.Manifest.permission.ACCESS_FINE_LOCATION)
                    != android.content.pm.PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[] { android.Manifest.permission.ACCESS_FINE_LOCATION }, 1);
        }

        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onGeolocationPermissionsShowPrompt(
                    String origin, android.webkit.GeolocationPermissions.Callback callback) {
                String base = getConfiguredServerUrl();
                callback.invoke(origin, base.length() > 0 && (origin + "/").startsWith(base + "/"), false);
            }
        });

        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                if (url == null) return false;
                if (url.startsWith("tel:")) {
                    openDialer(url);
                    return true;
                }
                String base = getConfiguredServerUrl();
                if (base.length() > 0 && url.startsWith(base)) {
                    return false;
                }
                if (url.startsWith("https://") || url.startsWith("http://")) {
                    try {
                        startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)));
                    } catch (Exception e) {
                        // No external handler
                    }
                    return true;
                }
                return false;
            }

            @Override
            public void onReceivedError(WebView view, int errorCode, String description, String failingUrl) {
                if (showingSetup) return;
                String base = getConfiguredServerUrl();
                if (failingUrl != null && (failingUrl.equals(currentTargetUrl)
                        || (base.length() > 0 && failingUrl.startsWith(base + "/responder")))) {
                    showSetupScreen("Unable to reach server (" + description + "). Check Wi-Fi or update Worker URL.");
                }
            }
        });

        web.addJavascriptInterface(new NativeBridge(), "ResQNative");
        setContentView(web);

        loadConfiguredPage();
    }

    private void initTts() {
        tts = new TextToSpeech(getApplicationContext(), new TextToSpeech.OnInitListener() {
            @Override
            public void onInit(int status) {
                if (status == TextToSpeech.SUCCESS) {
                    ttsReady = true;
                    try {
                        tts.setLanguage(Locale.US);
                    } catch (Exception e) {
                        // Use system default locale
                    }
                }
            }
        });
    }

    private String normalizeUrl(String raw) {
        if (raw == null) return "";
        String clean = raw.trim();
        while (clean.endsWith("/")) {
            clean = clean.substring(0, clean.length() - 1);
        }
        if (clean.length() > 0 && !clean.startsWith("http://") && !clean.startsWith("https://")) {
            clean = "https://" + clean;
        }
        if (clean.startsWith("https://") || clean.startsWith("http://")) {
            return clean;
        }
        return "";
    }

    private String getConfiguredServerUrl() {
        SharedPreferences prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        String saved = normalizeUrl(prefs.getString(KEY_SITE_URL, ""));
        if (saved.length() > 0) return saved;
        return normalizeUrl(getString(R.string.site_url));
    }

    private void loadConfiguredPage() {
        String base = getConfiguredServerUrl();
        if (base.length() == 0) {
            showSetupScreen("Enter your deployed ResQLink Cloudflare Worker URL to connect.");
            return;
        }
        showingSetup = false;
        currentTargetUrl = base + PAGE_PATH;
        web.loadUrl(currentTargetUrl);
    }

    private String escapeHtmlAttr(String s) {
        if (s == null) return "";
        return s.replace("&", "&amp;")
                .replace("<", "&lt;")
                .replace(">", "&gt;")
                .replace("\"", "&quot;");
    }

    private void showSetupScreen(String notice) {
        showingSetup = true;
        String current = escapeHtmlAttr(getConfiguredServerUrl());
        String msg = escapeHtmlAttr(notice == null ? "" : notice);
        String html = "<!doctype html><html><head>"
            + "<meta charset=\"utf-8\">"
            + "<meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">"
            + "<style>"
            + "body{margin:0;padding:20px;background:#111316;color:#f7f6f2;font-family:sans-serif;}"
            + ".card{max-width:460px;margin:28px auto;background:#1a1e24;border:1px solid #2f3742;border-radius:12px;padding:18px;}"
            + ".tag{display:inline-block;padding:3px 8px;border-radius:4px;background:#7c2d12;color:#ffedd5;font-size:11px;font-weight:700;letter-spacing:1px;}"
            + "h1{margin:10px 0 6px 0;font-size:21px;}"
            + "p{margin:0 0 14px 0;color:#b6bdc7;font-size:14px;line-height:1.45;}"
            + ".err{background:#3b1214;border:1px solid #c81e1e;color:#fecaca;border-radius:8px;padding:10px;font-size:13px;margin-bottom:14px;}"
            + "label{display:block;font-size:12px;font-weight:700;color:#cbd5e1;margin-bottom:6px;}"
            + "input{width:100%;box-sizing:border-box;padding:12px;font-size:15px;border-radius:8px;border:1px solid #475569;background:#111316;color:#fff;margin-bottom:12px;}"
            + "button{width:100%;padding:14px;font-size:15px;font-weight:700;border-radius:8px;border:0;cursor:pointer;margin-bottom:10px;}"
            + ".primary{background:#1d4ed8;color:#fff;}"
            + ".dial{background:#c81e1e;color:#fff;}"
            + "</style></head><body><div class=\"card\">"
            + "<span class=\"tag\">RESPONDER</span>"
            + "<h1>ResQLink Server Setup</h1>"
            + "<p>Paste your Cloudflare Worker URL (no trailing slash). The Responder app connects with zero camera/mic permissions.</p>"
            + (msg.length() > 0 ? "<div class=\"err\">" + msg + "</div>" : "")
            + "<label for=\"u\">Cloudflare Worker URL</label>"
            + "<input id=\"u\" type=\"url\" placeholder=\"https://resqlink-demo.your-subdomain.workers.dev\" value=\"" + current + "\" />"
            + "<button class=\"primary\" onclick=\"go()\">Connect</button>"
            + "<button class=\"dial\" onclick=\"ResQNative.call112()\">Call 112 (Emergency)</button>"
            + "</div><script>"
            + "function go(){var v=document.getElementById('u').value||'';v=v.replace(/^\\s+|\\s+$/g,'');"
            + "if(!v){alert('Enter your ResQLink Worker URL first.');return;}"
            + "ResQNative.setServerUrl(v);}"
            + "</script></body></html>";
        web.loadDataWithBaseURL("https://resqlink.local/", html, "text/html", "UTF-8", null);
    }

    private void openDialer(String telUri) {
        try {
            Intent dial = new Intent(Intent.ACTION_DIAL, Uri.parse(telUri));
            dial.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(dial);
        } catch (Exception e) {
            // Ignore if dialer unavailable
        }
    }

    private void speakNow(String text) {
        if (!ttsReady || tts == null || text == null || text.trim().length() == 0) return;
        try {
            tts.speak(text, TextToSpeech.QUEUE_FLUSH, null, "resqlink_resp");
        } catch (Exception e) {
            // Ignore TTS failure
        }
    }

    private void vibrateMs(int ms) {
        int clamped = ms < 20 ? 20 : (ms > 3000 ? 3000 : ms);
        try {
            Vibrator v = (Vibrator) getSystemService(Context.VIBRATOR_SERVICE);
            if (v != null && v.hasVibrator()) {
                v.vibrate((long) clamped);
            }
        } catch (Exception e) {
            // Ignore vibrator failure
        }
    }

    private void triggerEscalationBuzz() {
        try {
            Vibrator v = (Vibrator) getSystemService(Context.VIBRATOR_SERVICE);
            if (v != null && v.hasVibrator()) {
                v.vibrate(ESCALATION_PATTERN, -1);
            }
        } catch (Exception e) {
            // Ignore vibrator failure
        }
        try {
            Uri tone = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);
            if (tone != null) {
                Ringtone ringtone = RingtoneManager.getRingtone(getApplicationContext(), tone);
                if (ringtone != null) {
                    ringtone.play();
                }
            }
        } catch (Exception e) {
            // Ignore audio failure
        }
    }

    @Override
    public void onBackPressed() {
        if (!showingSetup && web != null && web.canGoBack()) {
            web.goBack();
            return;
        }
        super.onBackPressed();
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (web != null) {
            web.onResume();
            web.resumeTimers();
        }
    }

    @Override
    protected void onPause() {
        if (web != null) {
            web.onPause();
        }
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        if (tts != null) {
            try {
                tts.stop();
                tts.shutdown();
            } catch (Exception e) {
                // Ignore
            }
            tts = null;
        }
        if (web != null) {
            web.destroy();
            web = null;
        }
        super.onDestroy();
    }

    final class NativeBridge {
        @JavascriptInterface
        public void buzzEscalation() {
            triggerEscalationBuzz();
        }

        @JavascriptInterface
        public void vibrate(int ms) {
            vibrateMs(ms);
        }

        @JavascriptInterface
        public void speak(String text) {
            speakNow(text);
        }

        @JavascriptInterface
        public void call112() {
            openDialer("tel:112");
        }

        @JavascriptInterface
        public String getServerUrl() {
            return getConfiguredServerUrl();
        }

        @JavascriptInterface
        public void setServerUrl(String url) {
            final String clean = normalizeUrl(url);
            if (clean.length() == 0) return;
            SharedPreferences prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            prefs.edit().putString(KEY_SITE_URL, clean).apply();
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    showingSetup = false;
                    currentTargetUrl = clean + PAGE_PATH;
                    web.loadUrl(currentTargetUrl);
                }
            });
        }

        @JavascriptInterface
        public void openSetup() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    showSetupScreen("");
                }
            });
        }
    }
}
