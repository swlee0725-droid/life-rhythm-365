package app.liferhythm365;

import android.app.ActivityManager;
import android.app.job.JobInfo;
import android.app.job.JobParameters;
import android.app.job.JobScheduler;
import android.app.job.JobService;
import android.content.ComponentName;
import android.content.Context;
import android.os.Build;
import android.os.PersistableBundle;
import android.util.Log;
import com.getcapacitor.JSObject;
import java.io.IOException;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.ZoneId;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import org.json.JSONObject;

/**
 * 앱이 닫혀 있는 동안 워치 기록을 받아 위젯에 얹습니다. 위젯이 놓여 있고 '닫아 둬도 받기'를 켰을 때만 갑니다.
 * 때는 WatchPlan이 정하고 안드로이드에 맡기므로, 폰이 쉬는 중이면 조금 늦게 갈 수 있습니다.
 */
public class WatchJob extends JobService {

    static final int ID = 551;
    static final GarminClient GARMIN = new GarminClient(BuildConfig.GARMIN_BASE); // 화면 쪽(LifeRhythmPlugin)과 같은 토큰을 나눠 씀
    private static final ExecutorService WORK = Executors.newSingleThreadExecutor();
    private static volatile boolean busy;
    private Future<?> work;

    /** 다음에 갈 때를 맡김. 받는 중이면 끝나면서 스스로 다시 맡김 */
    static void plan(Context c, WidgetModel m, JSONObject tried) {
        if (busy) return;
        JobScheduler all = c.getSystemService(JobScheduler.class);
        long at = m == null ? 0 : new WatchPlan(m, tried, ZoneId.systemDefault()).next, now = System.currentTimeMillis();
        JobInfo old = all.getPendingJob(ID);
        if (at == 0) {
            if (old != null) all.cancel(ID);
            return;
        }
        long was = old == null ? 0 : old.getExtras().getLong("at");
        if (Math.abs(was - at) < 60000 || (was > 0 && was <= at && at <= now + 60000)) return; // 이미 같은 때로 맡겼거나, 갈 때가 되어 인터넷을 기다리는 중
        PersistableBundle more = new PersistableBundle();
        more.putLong("at", at);
        all.schedule(new JobInfo.Builder(ID, new ComponentName(c, WatchJob.class)).setMinimumLatency(Math.max(0, at - now)).setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY).setPersisted(true).setExtras(more).build());
    }

    @Override
    public boolean onStartJob(JobParameters p) {
        Context c = getApplicationContext();
        busy = true;
        work = WORK.submit(() -> {
            try {
                if (HomeWidget.ids(c).length > 0) fetch(HomeWidget.store(c), away -> reader(c, away), LocalDateTime.now());
            } catch (IOException | RuntimeException e) {
                Log.w("WatchJob", e.getClass().getSimpleName()); // 저장 공간이 없는 경우 등. 다음 번에 다시
            } finally {
                busy = false;
                jobFinished(p, false);
                HomeWidget.refresh(c);
            }
        });
        return true;
    }

    /** 인터넷이 끊기는 등 안드로이드가 멈추라고 함. 다음 번은 위에서 끝나면서 맡김 */
    @Override
    public boolean onStopJob(JobParameters p) {
        if (work != null) work.cancel(true);
        return false;
    }

    /** 화면의 설정 창에 보여 줄 형편 (LifeRhythmPlugin.awayInfo) */
    static JSObject info(Context c) {
        JSONObject tried = HomeWidget.store(c).tried(), night = tried.optJSONObject("night"), run = tried.optJSONObject("run");
        JSONObject last = night == null ? run : run == null || night.optLong("at") > run.optLong("at") ? night : run;
        JobInfo next = c.getSystemService(JobScheduler.class).getPendingJob(ID);
        boolean limited = Build.VERSION.SDK_INT >= 28 && c.getSystemService(ActivityManager.class).isBackgroundRestricted();
        return new JSObject().put("widgets", HomeWidget.ids(c).length).put("ok", tried.optLong("ok")).put("at", last == null ? 0 : last.optLong("at")).put("err", last == null ? "" : last.optString("err")).put("next", next == null ? 0 : next.getExtras().getLong("at")).put("limited", limited);
    }

    interface Link {
        WatchReader to(JSONObject away) throws Web.Problem;
    }

    static WatchReader reader(Context c, JSONObject away) throws Web.Problem {
        if (!away.optString("src").equals("intervals")) return WatchReader.garmin(GARMIN, () -> key(c, "garmin"), ZoneId.systemDefault());
        return WatchReader.intervals(new Web(BuildConfig.INTERVALS_BASE), away.optString("athlete"), key(c, "intervals"));
    }

    static String key(Context c, String name) throws Web.Problem {
        String k = new KeyVault(c, name).read();
        if (k.isEmpty()) throw new Web.Problem("no_key", "키 없음");
        return k;
    }

    private interface Ask {
        void go(WatchReader from) throws IOException;
    }

    /** 지금 받을 것을 받아 적음. 밤 기록에 문제가 있어도 러닝은 받아 봄 */
    static void fetch(WidgetStore store, Link link, LocalDateTime now) throws IOException {
        LocalDate today = now.toLocalDate();
        long at = now.atZone(ZoneId.systemDefault()).toInstant().toEpochMilli();
        WidgetModel m = store.model(today, now.getHour() * 60 + now.getMinute());
        WatchPlan p = new WatchPlan(m, store.tried(), ZoneId.systemDefault());
        if (p.night) ask(store, "night", at, link, m, from -> store.got(today, from.night(today), null, at));
        if (p.run) ask(store, "run", at, link, m, from -> store.got(today, null, from.runs(today), at));
    }

    private static void ask(WidgetStore store, String kind, long at, Link link, WidgetModel m, Ask ask) throws IOException {
        String err = "";
        try {
            ask.go(link.to(m.away()));
        } catch (Web.Problem e) {
            err = e.code;
        }
        store.tried(kind, at, err);
    }
}
