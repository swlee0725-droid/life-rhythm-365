package app.liferhythm365;

import android.appwidget.AppWidgetManager;
import android.content.ActivityNotFoundException;
import android.content.ComponentName;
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
        live = this;
        Intent first = getActivity().getIntent();
        if (first != null && (first.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) == 0) go(first); // 최근 앱 목록에서 다시 연 것이면 지난번 누름이 되풀이되지 않게
    }

    @Override
    protected void handleOnDestroy() {
        if (live == this) live = null;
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

    /* ---------- 홈 화면 위젯 ---------- */

    private static volatile LifeRhythmPlugin live; // 앱이 살아 있을 때만

    /** 위젯을 눌렀음: 화면이 떠 있거나 뒤에 살아 있으면 바로 받아 가게 알림. 아니면 다음에 앱을 열 때 */
    static void tapped() {
        LifeRhythmPlugin p = live;
        if (p != null) p.notifyListeners("widgetTap", new JSObject());
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        super.handleOnNewIntent(intent);
        go(intent);
    }

    /** 위젯에서 앱을 열었으면 어느 화면인지 알려 줌. 화면이 아직 준비되지 않았으면 준비될 때까지 남아 있음 */
    private void go(Intent intent) {
        String a = String.valueOf(intent.getAction());
        if (a.startsWith(HomeWidget.GO)) notifyListeners("widgetGo", new JSObject().put("to", a.substring(HomeWidget.GO.length())), true);
    }

    /** 새 요약(json)을 넘겨받아 위젯을 다시 그림. id · upTo: 앱이 저장까지 마친 위젯 입력 */
    @PluginMethod
    public void widgetPut(PluginCall call) {
        String json = call.getString("json", ""), id = call.getString("id", "");
        long upTo = call.getData().optLong("upTo"); // getLong은 작은 수를 못 읽음 (Integer로 넘어와 기본값이 됨)
        run(disk, call, () -> {
            HomeWidget.store(getContext()).put(json, id, upTo);
            HomeWidget.refresh(getContext());
            return new JSObject().put("widgets", HomeWidget.ids(getContext()).length);
        });
    }

    /** 위젯에서 눌렀지만 아직 기록에 들어가지 않은 것 { id, taps } */
    @PluginMethod
    public void widgetTaps(PluginCall call) {
        run(disk, call, () -> JSObject.fromJSONObject(HomeWidget.store(getContext()).taps()));
    }

    @PluginMethod
    public void widgetInfo(PluginCall call) {
        call.resolve(new JSObject().put("widgets", HomeWidget.ids(getContext()).length).put("pin", AppWidgetManager.getInstance(getContext()).isRequestPinAppWidgetSupported()));
    }

    /** 홈 화면 앱에 '위젯 추가' 창을 띄워 달라고 함. 지원하지 않는 홈 화면이면 asked가 false */
    @PluginMethod
    public void widgetPin(PluginCall call) {
        boolean asked = AppWidgetManager.getInstance(getContext()).requestPinAppWidget(new ComponentName(getContext(), HomeWidget.class), null, null);
        call.resolve(new JSObject().put("asked", asked));
    }
}
