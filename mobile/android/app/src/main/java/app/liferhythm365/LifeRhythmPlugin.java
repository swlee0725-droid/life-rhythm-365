package app.liferhythm365;

import android.app.Activity;
import android.appwidget.AppWidgetManager;
import android.content.ActivityNotFoundException;
import android.content.ComponentName;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.net.Uri;
import android.provider.Settings;
import android.util.Base64;
import android.util.Log;
import androidx.activity.result.ActivityResult;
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

/** 화면(index.html)에서 window.Capacitor.Plugins.LifeRhythm 으로 부르는 기능. 키를 돌려주는 기능은 일부러 없고, 화면 쪽에는 하루짜리 토큰만 줍니다. */
@CapacitorPlugin(name = "LifeRhythm")
public class LifeRhythmPlugin extends Plugin {

    private interface Work {
        JSObject run() throws Exception;
    }

    private final ExecutorService net = Executors.newSingleThreadExecutor();
    private final ExecutorService disk = Executors.newSingleThreadExecutor();
    private final ExecutorService slow = Executors.newSingleThreadExecutor(); // 앱 밖 폴더: 드라이브 · SD 카드가 느려도 위젯과 기록은 기다리지 않게
    private final GarminClient garmin = WatchJob.GARMIN;
    private KeyVault vault;
    private OutFiles files;
    private OutFolder place;

    private final SharePick pick = new SharePick();

    @Override
    public void load() {
        vault = new KeyVault(getContext(), "garmin");
        files = new OutFiles(getContext());
        place = new OutFolder(getContext());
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
        slow.shutdown();
    }

    private void run(ExecutorService on, PluginCall call, Work work) {
        on.execute(() -> {
            try {
                call.resolve(work.run());
            } catch (Web.Problem p) {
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
        if (k.isEmpty()) throw new Web.Problem("no_key", "키 없음");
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
                throw new Web.Problem("vault", e.getClass().getSimpleName());
            }
            HomeWidget.store(getContext()).fine();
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

    /* ---------- 앱을 닫아 둔 동안 (WatchJob · Notices) ---------- */

    /**
     * 앱이 닫혀 있을 때 쓸 Intervals.icu 키의 사본을 암호화해 넣음. 빈 글자면 지움 (키는 다시 돌려주지 않음)
     * again: 앱에서 키가 다시 통했으므로, 거절된 줄 알고 쉬고 있었으면 다시 받으러 감
     */
    @PluginMethod
    public void awayKey(PluginCall call) {
        String k = call.getString("key", "");
        boolean again = Boolean.TRUE.equals(call.getBoolean("again", false));
        run(disk, call, () -> {
            KeyVault box = new KeyVault(getContext(), "intervals");
            String had = box.read();
            if (k.isEmpty()) box.clear();
            else if (!k.equals(had)) box.save(k);
            if (again || !k.equals(had)) {
                HomeWidget.store(getContext()).fine();
                HomeWidget.refresh(getContext());
            }
            return new JSObject();
        });
    }

    /** 닫아 둔 동안 받은 형편 { ok 마지막으로 다녀온 때, at · err 마지막 시도와 문제, next 다음에 갈 때, limited 배터리 제한, widgets } */
    @PluginMethod
    public void awayInfo(PluginCall call) {
        run(disk, call, () -> WatchJob.info(getContext()));
    }

    /** 알림이 오는지 바로 확인: 다음 러닝의 알림을 지금 보냄. 폰에서 이 앱의 알림이 꺼져 있으면 shown이 false */
    @PluginMethod
    public void noticeTest(PluginCall call) {
        run(disk, call, () -> new JSObject().put("shown", Notices.sample(getContext())));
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

    /* ---------- 앱 밖에 매일 사본 (고른 폴더 · 파일) ---------- */

    /** 폴더(또는 file: 파일 하나)를 고르는 안드로이드 화면을 엶. 고르지 않고 닫으면 picked가 false */
    @PluginMethod
    public void placePick(PluginCall call) {
        try {
            startActivityForResult(call, OutFolder.ask(Boolean.TRUE.equals(call.getBoolean("file", false)), call.getString("name", "SWing.json")), "placePicked");
        } catch (ActivityNotFoundException e) {
            call.reject("고르는 화면이 없음", "none");
        }
    }

    @ActivityCallback
    private void placePicked(PluginCall call, ActivityResult result) {
        Uri to = result.getResultCode() == Activity.RESULT_OK && result.getData() != null ? result.getData().getData() : null;
        if (call == null) { // 고르는 동안 폰이 앱을 정리해 다시 켜진 경우: 고른 곳만 적어 두면 화면이 켜지면서 이어 씀
            if (to != null) slow.execute(() -> {
                try {
                    place.use(to);
                } catch (IOException e) {
                    Log.w("LifeRhythm", e.getClass().getSimpleName());
                }
            });
            return;
        }
        run(slow, call, () -> {
            if (to != null) place.use(to);
            return place.info().put("picked", to != null);
        });
    }

    @PluginMethod
    public void placeInfo(PluginCall call) {
        run(slow, call, () -> place.info());
    }

    @PluginMethod
    public void placeForget(PluginCall call) {
        run(slow, call, () -> {
            place.forget();
            return place.info();
        });
    }

    @PluginMethod
    public void placeList(PluginCall call) {
        boolean photos = Boolean.TRUE.equals(call.getBoolean("photos", false));
        run(slow, call, () -> new JSObject().put("files", place.list(photos)));
    }

    /** id: fileOpen · fileWrite로 모은 파일 */
    @PluginMethod
    public void placeSave(PluginCall call) {
        String id = call.getString("id", ""), name = call.getString("name", "");
        boolean photo = Boolean.TRUE.equals(call.getBoolean("photo", false)), over = Boolean.TRUE.equals(call.getBoolean("over", false));
        run(slow, call, () -> {
            try {
                place.save(files.whole(id), name, files.type(id), photo, over);
            } finally {
                files.drop(id);
            }
            return new JSObject();
        });
    }

    @PluginMethod
    public void placeRead(PluginCall call) {
        String name = call.getString("name", "");
        boolean photo = Boolean.TRUE.equals(call.getBoolean("photo", false));
        run(slow, call, () -> new JSObject().put("data", Base64.encodeToString(place.read(name, photo), Base64.NO_WRAP)));
    }

    @PluginMethod
    public void placeDelete(PluginCall call) {
        String name = call.getString("name", "");
        run(slow, call, () -> {
            place.delete(name);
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
        run(disk, call, () -> {
            WidgetLook look = HomeWidget.store(getContext()).look();
            return new JSObject().put("widgets", HomeWidget.ids(getContext()).length).put("pin", AppWidgetManager.getInstance(getContext()).isRequestPinAppWidgetSupported()).put("back", look.back).put("card", look.card).put("tone", look.tone);
        });
    }

    /** 위젯 배경 창을 홈 화면 위에 띄움: 앱은 뒤로 물러나고, 고르는 대로 진짜 위젯이 바뀌는 것을 보게 함 */
    @PluginMethod
    public void widgetLook(PluginCall call) {
        getActivity().startActivity(new Intent(getContext(), LookActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        getActivity().moveTaskToBack(true);
        call.resolve();
    }

    /** 홈 화면 앱에 '위젯 추가' 창을 띄워 달라고 함. 지원하지 않는 홈 화면이면 asked가 false */
    @PluginMethod
    public void widgetPin(PluginCall call) {
        boolean asked = AppWidgetManager.getInstance(getContext()).requestPinAppWidget(new ComponentName(getContext(), HomeWidget.class), null, null);
        call.resolve(new JSObject().put("asked", asked));
    }
}
