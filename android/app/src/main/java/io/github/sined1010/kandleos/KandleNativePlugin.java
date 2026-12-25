package io.github.sined1010.kandleos;

import com.getcapacitor.Bridge;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.PermissionState;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import android.Manifest;
import android.net.Uri;

import androidx.activity.result.ActivityResult;
import androidx.core.app.NotificationManagerCompat;

import com.getcapacitor.JSArray;
import org.json.JSONArray;
import android.os.Build;

/** KandleOS's own native bits (src/mobile/native.ts): key storage; alarms come in later. */
@CapacitorPlugin(
        name = "KandleNative",
        permissions = @Permission(strings = {Manifest.permission.POST_NOTIFICATIONS}, alias = "notifications"))
public class KandleNativePlugin extends Plugin {
    private SecureStore secure;

    @Override
    public void load() {
        secure = new SecureStore(getContext());
    }

    /**
     * Capacitor serves these paths at the app's own origin: a page another app hands out there would run with this
     * bridge and could read the keys. The app uses neither path.
     */
    static boolean foreignContent(String path) {
        return path != null && (path.startsWith(Bridge.CAPACITOR_CONTENT_START) || path.startsWith(Bridge.CAPACITOR_FILE_START));
    }

    /** Every tapped link passes here (reports, news, websites); null = Capacitor decides as before. */
    @Override
    public Boolean shouldOverrideLoad(Uri url) {
        return foreignContent(url.getPath()) ? Boolean.TRUE : null;
    }

    @PluginMethod
    public void secureGet(PluginCall call) {
        String name = call.getString("name");
        if (name == null) { call.reject("name missing"); return; }
        JSObject ret = new JSObject();
        ret.put("value", secure.get(name));
        call.resolve(ret);
    }

    @PluginMethod
    public void secureSet(PluginCall call) {
        String name = call.getString("name");
        String value = call.getString("value");
        if (name == null || value == null) { call.reject("name or value missing"); return; }
        try {
            secure.set(name, value);
            call.resolve();
        } catch (Exception e) {
            call.reject("could not store key", e);
        }
    }

    @PluginMethod
    public void secureRemove(PluginCall call) {
        String name = call.getString("name");
        if (name == null) { call.reject("name missing"); return; }
        JSObject ret = new JSObject();
        ret.put("saved", secure.remove(name));
        call.resolve(ret);
    }

    @PluginMethod
    public void showNotification(PluginCall call) {
        Integer id = call.getInt("id");
        String title = call.getString("title");
        String body = call.getString("body", "");
        if (id == null || title == null) { call.reject("id or title missing"); return; }
        Notifier.show(getContext(), id, title, body);
        call.resolve();
    }

    /** Removes a notification; a re-armed alarm would otherwise fire silently into its old one (setOnlyAlertOnce). */
    @PluginMethod
    public void cancelNotification(PluginCall call) {
        Integer id = call.getInt("id");
        if (id == null) { call.reject("id missing"); return; }
        NotificationManagerCompat.from(getContext()).cancel(id);
        call.resolve();
    }

    /** Asks once for the notification permission (Android 13+); resolves with whether it is granted. */
    @PluginMethod
    public void requestNotify(PluginCall call) {
        if (Build.VERSION.SDK_INT < 33 || getPermissionState("notifications") == PermissionState.GRANTED) {
            JSObject ret = new JSObject();
            ret.put("granted", true);
            call.resolve(ret);
            return;
        }
        requestPermissionForAlias("notifications", call, "notifyAnswered");
    }

    /** The armed alarms (with their source) and the instant switch; schedules or stops the background checks. */
    @PluginMethod
    public void setAlarms(PluginCall call) {
        JSArray list = call.getArray("alarms", new JSArray());
        boolean instant = Boolean.TRUE.equals(call.getBoolean("instant", false));
        AlarmStore store = new AlarmStore(getContext());
        store.setArmed(list, instant);
        boolean any = store.armed().length() > 0;
        if (any) AlarmWorker.schedule(getContext());
        else AlarmWorker.cancel(getContext());
        // Only the service stops itself, after its startForeground (stopping it from here before that crashes
        // the app on Android 9+). A running service is started again so it rereads the list and may end.
        if ((any && instant) || AlarmService.running) AlarmService.start(getContext());
        call.resolve();
    }

    /** Triggers found in the background since the last call; the app merges them (shared/alarms.ts). */
    @PluginMethod
    public void takeTriggered(PluginCall call) {
        JSONArray t = new AlarmStore(getContext()).takeTriggered();
        JSObject ret = new JSObject();
        ret.put("list", t);
        call.resolve(ret);
    }

    /** Background check "analysis done?" for a run this phone started on the PC (AnalysisWorker). */
    @PluginMethod
    public void watchAnalysis(PluginCall call) {
        String symbol = call.getString("symbol");
        Long started = call.getLong("started");
        // Without op: the TradingAgents run (api.ts agents.run).
        String op = call.getString("op", "agents.job");
        if (symbol == null || started == null) { call.reject("symbol or started missing"); return; }
        if (!AnalysisWorker.knownOp(op)) { call.reject("unknown op"); return; }
        AnalysisWorker.watch(getContext(), symbol, started, op);
        call.resolve();
    }

    /** The app saw the run end itself: no check, no notification. */
    @PluginMethod
    public void unwatchAnalysis(PluginCall call) {
        AnalysisWorker.cancel(getContext());
        call.resolve();
    }

    /** A message to the PC (src/mobile/capHttp.ts pcHttp): data is null when the answer is not a plain 200. */
    @PluginMethod
    public void pcPost(PluginCall call) {
        String url = call.getString("url"), body = call.getString("body");
        Integer timeoutMs = call.getInt("timeoutMs"), maxBytes = call.getInt("maxBytes");
        if (url == null || body == null || timeoutMs == null || maxBytes == null) { call.reject("url, body or limit missing"); return; }
        // Each on its own: a hello asks all addresses of the PC at the same time.
        new Thread(() -> {
            try {
                JSObject ret = new JSObject();
                ret.put("data", PcPost.send(url, body, timeoutMs, maxBytes));
                call.resolve(ret);
            } catch (java.io.IOException | RuntimeException e) {
                call.reject(String.valueOf(e.getMessage()), e.getClass().getSimpleName(), e);
            } catch (OutOfMemoryError e) {
                call.reject("reply too large");
            }
        }).start();
    }

    /**
     * After pairing with a pasted code or saving a pasted AI key: such a secret should not stay on the clipboard.
     * Only the clip's type is looked at, not its text: reading it would show Android 12+'s "pasted from your clipboard".
     * shortcut: text copied after the code (seconds earlier) is cleared too; compare the text if users mind the notice.
     */
    @PluginMethod
    public void clearClipboard(PluginCall call) {
        android.content.ClipboardManager cm = (android.content.ClipboardManager) getContext().getSystemService(android.content.Context.CLIPBOARD_SERVICE);
        android.content.ClipDescription d = cm == null ? null : cm.getPrimaryClipDescription();
        if (d != null && d.hasMimeType("text/*")) {
            if (Build.VERSION.SDK_INT >= 28) cm.clearPrimaryClip();
            else cm.setPrimaryClip(android.content.ClipData.newPlainText("", ""));
        }
        call.resolve();
    }

    /**
     * The chart as a picture for sharing (src/mobile/share.ts): what the screen shows inside the WebView's rectangle
     * x/y/width/height (CSS pixels, dpr = window.devicePixelRatio), drawings and labels included. Kept only in the app's
     * cache (overwritten each time, never in the gallery); resolves with the file's uri.
     */
    @PluginMethod
    public void snapshot(PluginCall call) {
        Double x = call.getDouble("x"), y = call.getDouble("y"), w = call.getDouble("width"), h = call.getDouble("height"), dpr = call.getDouble("dpr");
        if (x == null || y == null || w == null || h == null || dpr == null || !(dpr > 0)) { call.reject("rectangle missing"); return; }
        getActivity().runOnUiThread(() -> {
            android.view.Window win = getActivity().getWindow();
            android.view.View decor = win.getDecorView();
            int[] at = new int[2];
            getBridge().getWebView().getLocationInWindow(at);
            int left = Math.max(0, at[0] + (int) Math.round(x * dpr));
            int top = Math.max(0, at[1] + (int) Math.round(y * dpr));
            int right = Math.min(decor.getWidth(), at[0] + (int) Math.round((x + w) * dpr));
            int bottom = Math.min(decor.getHeight(), at[1] + (int) Math.round((y + h) * dpr));
            if (right <= left || bottom <= top) { call.reject("rectangle outside the window"); return; }
            // Every way out answers the call: a call left open would keep the page in its picture state (controls hidden).
            android.graphics.Bitmap bmp;
            try {
                bmp = android.graphics.Bitmap.createBitmap(right - left, bottom - top, android.graphics.Bitmap.Config.ARGB_8888);
            } catch (OutOfMemoryError e) {
                call.reject("no memory for the picture");
                return;
            }
            // A window without a screen (display off, app just leaving) throws here; uncaught it closed the app.
            try {
                android.view.PixelCopy.request(win, new android.graphics.Rect(left, top, right, bottom), bmp, result -> {
                    if (result != android.view.PixelCopy.SUCCESS) { bmp.recycle(); call.reject("PixelCopy " + result); return; }
                    // PNG off the main thread: a full-screen picture takes a moment.
                    new Thread(() -> {
                        java.io.File file = new java.io.File(getContext().getCacheDir(), "kandleos-chart.png");
                        try (java.io.FileOutputStream out = new java.io.FileOutputStream(file)) {
                            bmp.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, out);
                            JSObject ret = new JSObject();
                            ret.put("uri", android.net.Uri.fromFile(file).toString());
                            call.resolve(ret);
                        } catch (java.io.IOException | RuntimeException e) {
                            call.reject("could not write the picture", e);
                        } finally {
                            bmp.recycle();
                        }
                    }).start();
                }, new android.os.Handler(android.os.Looper.getMainLooper()));
            } catch (IllegalArgumentException e) {
                bmp.recycle();
                call.reject("no screen to read: " + e.getMessage());
            }
        });
    }

    /**
     * Android's "Save as" for a file in the app's cache (src/mobile/backupFiles.ts): the user picks place and name, then
     * the file is copied there. Resolves with saved = false when cancelled.
     */
    @PluginMethod
    public void saveFile(PluginCall call) {
        String name = call.getString("name");
        if (name == null || cacheFile(call) == null) { call.reject("file missing"); return; }
        android.content.Intent intent = new android.content.Intent(android.content.Intent.ACTION_CREATE_DOCUMENT)
                .addCategory(android.content.Intent.CATEGORY_OPENABLE)
                // Android appends the ending that fits the type: a list named .txt would become .txt.json as JSON.
                .setType("text/plain".equals(call.getString("type")) ? "text/plain" : "application/json")
                .putExtra(android.content.Intent.EXTRA_TITLE, name);
        try {
            startActivityForResult(call, intent, "fileChosen");
        } catch (android.content.ActivityNotFoundException e) {
            call.reject("no app to pick a place", e);
        }
    }

    /** The call's file, only as a plain name directly in the cache folder; null when it is not there. */
    private java.io.File cacheFile(PluginCall call) {
        String cache = call.getString("cache");
        if (cache == null || cache.contains("/") || cache.contains("..")) return null;
        java.io.File file = new java.io.File(getContext().getCacheDir(), cache);
        return file.isFile() ? file : null;
    }

    @ActivityCallback
    private void fileChosen(PluginCall call, ActivityResult result) {
        // Null when Android closed the app behind the dialog and Capacitor could not bring the call back.
        if (call == null) return;
        android.net.Uri uri = result.getData() == null ? null : result.getData().getData();
        if (result.getResultCode() != android.app.Activity.RESULT_OK || uri == null) {
            JSObject ret = new JSObject();
            ret.put("saved", false);
            call.resolve(ret);
            return;
        }
        // The place may be a cloud folder: off the main thread.
        new Thread(() -> {
            android.content.ContentResolver files = getContext().getContentResolver();
            java.io.File file = cacheFile(call);
            boolean started = false;
            try {
                if (file == null) throw new java.io.IOException("file missing");
                // "wt": over an existing longer file nothing of it may stay behind the end.
                try (java.io.InputStream in = new java.io.FileInputStream(file); java.io.OutputStream out = files.openOutputStream(uri, "wt")) {
                    if (out == null) throw new java.io.IOException("place not writable");
                    started = true;
                    byte[] buf = new byte[65536];
                    for (int n; (n = in.read(buf)) > 0; ) out.write(buf, 0, n);
                }
                JSObject ret = new JSObject();
                ret.put("saved", true);
                call.resolve(ret);
            } catch (java.io.IOException | RuntimeException e) {
                // A half file would look like a backup. Before the first byte it may still be a good older one.
                try {
                    if (started) android.provider.DocumentsContract.deleteDocument(files, uri);
                } catch (java.io.IOException | RuntimeException gone) {
                    // Not every place can delete; the error below says that nothing was saved.
                }
                call.reject("could not write the file: " + e.getMessage(), e);
            }
        }).start();
    }

    /** Keeps the screen on during a cloud call (screen off = no internet for the app); a missing or odd "on" means off. */
    @PluginMethod
    public void keepScreenOn(PluginCall call) {
        boolean on = Boolean.TRUE.equals(call.getBoolean("on", false));
        getActivity().runOnUiThread(() -> {
            android.view.Window win = getActivity().getWindow();
            if (on) win.addFlags(android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            else win.clearFlags(android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            call.resolve();
        });
    }

    @PermissionCallback
    private void notifyAnswered(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("granted", getPermissionState("notifications") == PermissionState.GRANTED);
        call.resolve(ret);
    }
}
