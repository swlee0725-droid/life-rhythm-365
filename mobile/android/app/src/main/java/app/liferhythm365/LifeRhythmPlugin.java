package app.liferhythm365;

import android.app.PendingIntent;
import android.content.ActivityNotFoundException;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.net.Uri;
import android.os.Build;
import android.util.Base64;
import androidx.activity.result.ActivityResult;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.IOException;
import java.security.GeneralSecurityException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** 화면(index.html)에서 window.Capacitor.Plugins.LifeRhythm 으로 부르는 기능. 키를 돌려주는 기능은 일부러 없습니다. */
@CapacitorPlugin(name = "LifeRhythm")
public class LifeRhythmPlugin extends Plugin {

    private interface Work {
        JSObject run() throws Exception;
    }

    private final ExecutorService net = Executors.newSingleThreadExecutor();
    private final ExecutorService disk = Executors.newSingleThreadExecutor();
    private final GarminClient garmin = new GarminClient(BuildConfig.GARMIN_BASE);
    private KeyVault vault;
    private OutFiles files;

    private static final String PICKED = "app.liferhythm365.PICKED";
    private boolean picked; // 보내기 창에서 앱을 골랐는지
    private final BroadcastReceiver onPick = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            picked = true;
        }
    };

    @Override
    public void load() {
        vault = new KeyVault(getContext());
        files = new OutFiles(getContext());
        disk.execute(files::tidy);
        ContextCompat.registerReceiver(getContext(), onPick, new IntentFilter(PICKED), ContextCompat.RECEIVER_NOT_EXPORTED);
    }

    @Override
    protected void handleOnDestroy() {
        getContext().unregisterReceiver(onPick);
        net.shutdown();
        disk.shutdown();
    }

    private void run(ExecutorService on, PluginCall call, Work work) {
        on.execute(() -> {
            try {
                call.resolve(work.run());
            } catch (GarminClient.Problem p) {
                call.reject(p.getMessage(), p.code);
            } catch (UnsupportedOperationException e) {
                call.reject("이 안드로이드 버전에서는 쓸 수 없음", "old");
            } catch (Exception e) {
                call.reject(e.getClass().getSimpleName(), "failed");
            }
        });
    }

    /* ---------- Garmin ---------- */

    private String key() throws IOException {
        String k = vault.read();
        if (k.isEmpty()) throw new GarminClient.Problem("no_key", "키 없음");
        return k;
    }

    private JSObject status() {
        boolean on = !vault.read().isEmpty();
        return new JSObject().put("connected", on).put("since", on ? vault.since() : "");
    }

    @PluginMethod
    public void garminStatus(PluginCall call) {
        run(net, call, this::status);
    }

    /** 키가 맞는지 Garmin에 먼저 확인하고, 맞을 때만 저장 */
    @PluginMethod
    public void garminConnect(PluginCall call) {
        String k = call.getString("key", "").trim();
        run(net, call, () -> {
            garmin.connect(k);
            try {
                vault.save(k);
            } catch (GeneralSecurityException | IOException | RuntimeException e) {
                garmin.forget();
                throw new GarminClient.Problem("vault", e.getClass().getSimpleName());
            }
            return status();
        });
    }

    @PluginMethod
    public void garminForget(PluginCall call) {
        run(net, call, () -> {
            garmin.forget();
            vault.clear();
            return status();
        });
    }

    @PluginMethod
    public void garminList(PluginCall call) {
        String start = call.getString("start", ""), end = call.getString("end", "");
        int from = call.getInt("from", 0), limit = call.getInt("limit", 100);
        run(net, call, () -> new JSObject().put("body", garmin.runs(this::key, start, end, from, limit)));
    }

    @PluginMethod
    public void garminFile(PluginCall call) {
        String id = call.getString("id", "");
        run(net, call, () -> new JSObject().put("data", Base64.encodeToString(garmin.file(this::key, id), Base64.NO_WRAP)));
    }

    /** 기본 브라우저로 엶. 그냥 열면 Garmin Connect 앱이 주소를 가로챌 수 있어 브라우저를 콕 집음 */
    @PluginMethod
    public void openWeb(PluginCall call) {
        Uri to = Uri.parse(call.getString("url", ""));
        if (!"https".equals(to.getScheme())) {
            call.reject("https 주소만 열 수 있음", "failed");
            return;
        }
        Intent any = new Intent(Intent.ACTION_VIEW, Uri.parse("https://www.example.com")).addCategory(Intent.CATEGORY_BROWSABLE);
        ResolveInfo browser = getContext().getPackageManager().resolveActivity(any, PackageManager.MATCH_DEFAULT_ONLY);
        Intent view = new Intent(Intent.ACTION_VIEW, to).addCategory(Intent.CATEGORY_BROWSABLE).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        if (browser != null && !"android".equals(browser.activityInfo.packageName)) view.setPackage(browser.activityInfo.packageName);
        try {
            getContext().startActivity(view);
            call.resolve();
        } catch (ActivityNotFoundException | SecurityException e) {
            call.reject("브라우저를 열지 못함", "failed");
        }
    }

    /* ---------- 파일 내보내기 ---------- */

    @PluginMethod
    public void fileOpen(PluginCall call) {
        String name = call.getString("name", ""), type = call.getString("type", "");
        run(disk, call, () -> new JSObject().put("id", files.begin(name, type)));
    }

    @PluginMethod
    public void fileWrite(PluginCall call) {
        String id = call.getString("id", ""), data = call.getString("data", "");
        run(disk, call, () -> {
            files.write(id, Base64.decode(data, Base64.DEFAULT));
            return new JSObject();
        });
    }

    @PluginMethod
    public void fileSave(PluginCall call) {
        String id = call.getString("id", "");
        run(disk, call, () -> {
            files.save(id);
            return new JSObject();
        });
    }

    /**
     * 보내기 창을 엶. 창이 닫힌 뒤 오는 결과값은 취소와 전송이 같아서(드라이브 저장처럼 작은 창으로 뜨는 앱),
     * 앱을 골랐다는 알림을 따로 받아 그것으로만 판단합니다.
     */
    @PluginMethod
    public void fileShare(PluginCall call) {
        String id = call.getString("id", ""), title = call.getString("title", "");
        disk.execute(() -> {
            try {
                Intent send = files.send(id), told = new Intent(PICKED).setPackage(getContext().getPackageName());
                int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S ? PendingIntent.FLAG_MUTABLE : 0);
                Intent chooser = Intent.createChooser(send, title, PendingIntent.getBroadcast(getContext(), 0, told, flags).getIntentSender());
                getActivity().runOnUiThread(() -> {
                    picked = false;
                    startActivityForResult(call, chooser, "shareClosed");
                });
            } catch (IOException | RuntimeException e) {
                call.reject(e.getClass().getSimpleName(), "failed");
            }
        });
    }

    /** 골랐다는 알림이 창이 닫힌 뒤에 올 수도 있어 잠깐 기다렸다가 답함 */
    @ActivityCallback
    private void shareClosed(PluginCall call, ActivityResult result) {
        getBridge().getWebView().postDelayed(() -> call.resolve(new JSObject().put("sent", picked)), 700);
    }

    @PluginMethod
    public void fileCancel(PluginCall call) {
        String id = call.getString("id", "");
        run(disk, call, () -> {
            files.drop(id);
            return new JSObject();
        });
    }
}
