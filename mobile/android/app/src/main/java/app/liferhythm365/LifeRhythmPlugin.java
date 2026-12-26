package app.liferhythm365;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.net.Uri;
import android.provider.Settings;
import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.IOException;
import java.security.GeneralSecurityException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** 화면(index.html)에서 window.Capacitor.Plugins.LifeRhythm 으로 부르는 기능. 키를 돌려주는 기능은 일부러 없고, 화면 쪽에는 하루짜리 토큰만 줍니다. */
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

    private final SharePick pick = new SharePick();

    @Override
    public void load() {
        vault = new KeyVault(getContext());
        files = new OutFiles(getContext());
        disk.execute(files::tidy);
        pick.start(getContext());
    }

    @Override
    protected void handleOnDestroy() {
        pick.stop(getContext());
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

    /** 수면·HRV를 읽는 화면 쪽 동기화용 하루짜리 토큰과 접속 주소. fresh: 토큰이 거절됐을 때 새로 받기 */
    @PluginMethod
    public void garminToken(PluginCall call) {
        boolean fresh = Boolean.TRUE.equals(call.getBoolean("fresh", false));
        run(net, call, () -> new JSObject().put("token", garmin.token(this::key, fresh)).put("base", BuildConfig.GARMIN_BASE));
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

    /* ---------- 폰 달력 ---------- */

    /** 거절한 일정의 '번호@시작 시각' 목록. 권한은 달력 플러그인이 물어 받은 것(READ_CALENDAR)을 그대로 씀 */
    @PluginMethod
    public void calendarDeclined(PluginCall call) {
        long from = call.getLong("from", 0L), to = call.getLong("to", 0L);
        run(disk, call, () -> new JSObject().put("keys", Declined.between(getContext().getContentResolver(), from, to)));
    }

    /** 폰 설정의 이 앱 화면. 권한을 두 번 거절하면 안드로이드가 더 묻지 않아, 직접 켤 수 있는 곳으로 데려감 */
    @PluginMethod
    public void openSettings(PluginCall call) {
        Uri me = Uri.fromParts("package", getContext().getPackageName(), null);
        getContext().startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, me).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        call.resolve();
    }

    /* ---------- 다운로드 폴더에 바로 저장 · 공유 확인 ---------- */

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
     * 공유 창에서 고른 앱 (since 뒤에 고른 것이 없으면 빈 글자). 드라이브 저장처럼 작은 창으로 뜨는 앱은
     * 골라서 보냈어도 @capacitor/share가 '취소'로 알려 주므로, 화면이 여기서 한 번 더 확인합니다.
     */
    @PluginMethod
    public void shareTarget(PluginCall call) {
        call.resolve(new JSObject().put("app", pick.since(call.getLong("since", Long.MAX_VALUE))));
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
