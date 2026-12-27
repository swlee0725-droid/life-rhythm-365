package app.liferhythm365;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.app.WallpaperColors;
import android.app.WallpaperManager;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.os.Bundle;
import android.util.Log;
import android.widget.RemoteViews;
import android.widget.Toast;
import java.io.IOException;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.LocalTime;
import java.time.ZoneId;
import java.util.Arrays;
import java.util.List;

/** 홈 화면 위젯. 누르면 앱을 열지 않고 WidgetStore에 적어 두고, 앱이 살아 있으면 바로, 아니면 다음에 열 때 기록에 넣습니다. */
public class HomeWidget extends AppWidgetProvider {

    static final String TAP = "app.liferhythm365.widget.TAP", GO = "app.liferhythm365.widget.GO."; // GO 뒤에 열 화면 이름
    static final String BELL = "app.liferhythm365.widget.BELL"; // 알릴 때가 됨 (Notices)
    private static final String TICK = "app.liferhythm365.widget.TICK";

    @Override
    public void onReceive(Context c, Intent i) {
        String a = String.valueOf(i.getAction());
        if (a.equals(TAP)) tapped(c, i);
        else if (NEWS.contains(a)) refresh(c);
        else super.onReceive(c, i);
    }

    /** 다시 그리고 다음 할 일을 다시 정할 때: 시각이 됨 · 폰의 시계가 바뀜 · 폰을 켬(알람은 꺼지면 사라짐) · 앱을 업데이트함 */
    private static final List<String> NEWS = Arrays.asList(TICK, BELL, Intent.ACTION_TIME_CHANGED, Intent.ACTION_TIMEZONE_CHANGED, Intent.ACTION_BOOT_COMPLETED, Intent.ACTION_MY_PACKAGE_REPLACED);

    @Override
    public void onUpdate(Context c, AppWidgetManager all, int[] ids) {
        refresh(c);
    }

    @Override
    public void onAppWidgetOptionsChanged(Context c, AppWidgetManager all, int id, Bundle size) {
        refresh(c); // 크기를 바꾸면 들어가는 칸이 달라짐
    }

    @Override
    public void onDisabled(Context c) {
        c.getSystemService(AlarmManager.class).cancel(tick(c));
        refresh(c); // 보여 줄 곳이 없으니 워치 기록도 받으러 가지 않게
    }

    static WidgetStore store(Context c) {
        return new WidgetStore(c.getNoBackupFilesDir());
    }

    private static int minute() {
        return LocalTime.now().toSecondOfDay() / 60;
    }

    private void tapped(Context c, Intent i) {
        LocalDate today = LocalDate.now();
        boolean fresh = today.toString().equals(i.getStringExtra("d"));
        try {
            if (fresh) store(c).tap(today, minute(), System.currentTimeMillis(), String.valueOf(i.getStringExtra("k")), String.valueOf(i.getStringExtra("x")));
            else Toast.makeText(c, "날짜가 바뀌어 위젯을 새로 고쳤어요. 다시 눌러 주세요.", Toast.LENGTH_SHORT).show(); // 어제 화면을 보고 누른 것이 오늘 기록이 되지 않게
        } catch (IOException e) {
            Toast.makeText(c, "저장하지 못했어요. 폰의 남은 공간을 확인해 주세요.", Toast.LENGTH_SHORT).show();
        }
        refresh(c);
        if (fresh) LifeRhythmPlugin.tapped();
    }

    static int[] ids(Context c) {
        return AppWidgetManager.getInstance(c).getAppWidgetIds(new ComponentName(c, HomeWidget.class));
    }

    /** 놓여 있는 위젯을 모두 다시 그리고, 다음에 바뀔 시각에 깨어나게 해 둠. 위젯이 없어도 알림은 다시 정함 */
    static void refresh(Context c) {
        AppWidgetManager all = AppWidgetManager.getInstance(c);
        int[] ids = ids(c);
        WidgetStore store = store(c);
        WidgetModel m = store.model(LocalDate.now(), minute());
        WatchJob.plan(c, ids.length == 0 ? null : m, store.tried());
        Notices.plan(c, m);
        if (ids.length == 0) return;
        WidgetLook look = store.look();
        Boolean bright = bright(c);
        for (int id : ids) all.updateAppWidget(id, view(c, m, look, bright, all.getAppWidgetOptions(id)));
        LocalDateTime next = m.today.atStartOfDay().plusMinutes(m.nextChange());
        wakeAt(c, next.atZone(ZoneId.systemDefault()).toInstant().toEpochMilli());
    }

    static RemoteViews view(Context c, WidgetModel m, WidgetLook look, Boolean bright, Bundle size) {
        try {
            if (m.ready()) return WidgetViews.of(c, m, look, bright, size);
        } catch (RuntimeException e) {
            Log.w("HomeWidget", e); // 요약이 이상해도 위젯이 멈추지 않게
        }
        return WidgetViews.empty(c, look, bright);
    }

    /** 배경화면 위에 짙은 글자가 어울리면 true, 흰 글자가 어울리면 false (홈 화면의 아이콘 이름과 같은 기준). 알려 주지 않는 폰이면 null */
    static Boolean bright(Context c) {
        if (Build.VERSION.SDK_INT < 27) return null;
        try {
            WallpaperColors w = WallpaperManager.getInstance(c).getWallpaperColors(WallpaperManager.FLAG_SYSTEM);
            if (w == null) return null;
            return Build.VERSION.SDK_INT >= 31 ? (w.getColorHints() & WallpaperColors.HINT_SUPPORTS_DARK_TEXT) != 0 : w.getPrimaryColor().luminance() > 0.5;
        } catch (RuntimeException e) {
            return null;
        }
    }

    /** 일정이 바뀌는 시각 · 자정에 다시 그림. 폰을 깨우지는 않음: 화면이 꺼져 있었으면 켤 때 바로 옴 */
    private static void wakeAt(Context c, long at) {
        AlarmManager clock = c.getSystemService(AlarmManager.class);
        if (Build.VERSION.SDK_INT < 31 || clock.canScheduleExactAlarms()) clock.setExact(AlarmManager.RTC, at, tick(c));
        else clock.set(AlarmManager.RTC, at, tick(c));
    }

    private static PendingIntent tick(Context c) {
        return PendingIntent.getBroadcast(c, 0, new Intent(c, HomeWidget.class).setAction(TICK), PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }
}
