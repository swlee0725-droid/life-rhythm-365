package app.liferhythm365;

import android.Manifest;
import android.app.AlarmManager;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import android.util.Log;
import androidx.core.app.NotificationCompat;
import java.io.IOException;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.ZoneId;
import java.time.temporal.ChronoUnit;
import java.util.List;
import org.json.JSONObject;

/**
 * 러닝 시작 전 · 내일 러닝이 일정과 겹칠 때 · 저녁 마감 알림. 앱이 닫혀 있어도 정한 시각에 울립니다.
 * 때는 NoticePlan이 정하고, 다음 하나만 알람으로 맡깁니다. 알람이 울리거나 기록이 바뀌거나 폰을 켜면(HomeWidget.refresh) 다시 정합니다.
 */
final class Notices {

    private static final int[] IDS = { 5511, 5512, 5513 }; // 같은 종류는 늘 하나만 떠 있음

    private Notices() {}

    static void plan(Context c, WidgetModel m) {
        WidgetStore store = HomeWidget.store(c);
        NotificationManager shade = c.getSystemService(NotificationManager.class);
        if (m.ready()) {
            if (m.logged(m.today) || m.trained(m.today)) shade.cancel(id(NoticePlan.RUN)); // 이미 했으면 알림도 치움
            if (!m.closedAt().isEmpty()) shade.cancel(id(NoticePlan.CLOSE));
        }
        long at = 0;
        LocalDateTime now = m.today.atStartOfDay().plusMinutes(m.now);
        for (NoticePlan.One one : left(m, store)) {
            if (one.at.isAfter(now)) {
                at = one.at.atZone(ZoneId.systemDefault()).toInstant().toEpochMilli();
                break;
            }
            try {
                if (store.tell(one.key) && shade.areNotificationsEnabled()) ring(c, shade, m, one, now);
            } catch (IOException | RuntimeException e) {
                Log.w("Notices", e.getClass().getSimpleName()); // 알림 하나가 잘못되어도 위젯과 다음 알림은 이어지게
            }
        }
        AlarmManager clock = c.getSystemService(AlarmManager.class);
        PendingIntent bell = PendingIntent.getBroadcast(c, 1, new Intent(c, HomeWidget.class).setAction(HomeWidget.BELL), PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        if (at == 0) clock.cancel(bell);
        else if (Build.VERSION.SDK_INT < 31 || clock.canScheduleExactAlarms()) clock.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, bell);
        else clock.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, bell);
    }

    private static List<NoticePlan.One> left(WidgetModel m, WidgetStore store) {
        return NoticePlan.left(m, store.told());
    }

    private static int id(String kind) {
        return IDS[kind.equals(NoticePlan.RUN) ? 0 : kind.equals(NoticePlan.CLASH) ? 1 : 2];
    }

    private static void ring(Context c, NotificationManager shade, WidgetModel m, NoticePlan.One one, LocalDateTime now) {
        if (one.kind.equals(NoticePlan.CLASH) && !clashes(c, m, one.day)) return;
        String[] say = words(m, one);
        long stale = ChronoUnit.MILLIS.between(now, one.kind.equals(NoticePlan.RUN) ? one.until.plusMinutes(45) : one.until.plusHours(8)); // 지나간 알림이 쌓이지 않게
        show(c, shade, one.kind, say[0], say[1], Math.max(60000, stale));
    }

    /** 시험 알림: 다음 러닝의 알림을 지금 보여 줌 */
    static boolean sample(Context c) {
        NotificationManager shade = c.getSystemService(NotificationManager.class);
        if (!shade.areNotificationsEnabled()) return false;
        WidgetModel m = HomeWidget.store(c).model(LocalDate.now(), 0);
        String[] say = { "🔔 SWing 알림이 잘 와요", "러닝 시작 전에는 시작 시각과 처방을 이렇게 알려 드려요." };
        for (LocalDate d = m.today; m.known(d); d = d.plusDays(1)) {
            LocalDateTime start = NoticePlan.start(m, d);
            if (start == null) continue;
            say = words(m, new NoticePlan.One(NoticePlan.RUN, d, start, start));
            break;
        }
        show(c, shade, NoticePlan.RUN, say[0], say[1], 60 * 60000);
        return true;
    }

    static void show(Context c, NotificationManager shade, String kind, String title, String text, long stale) {
        String[] name = kind.equals(NoticePlan.RUN) ? new String[] { "러닝 시작 전", "run" } : kind.equals(NoticePlan.CLASH) ? new String[] { "내일 러닝이 일정과 겹칠 때", "today" } : new String[] { "저녁 마감", "close" };
        if (Build.VERSION.SDK_INT >= 26) shade.createNotificationChannel(new NotificationChannel(kind, name[0], NotificationManager.IMPORTANCE_HIGH));
        shade.notify(
            id(kind),
            new NotificationCompat.Builder(c, kind)
                .setSmallIcon(R.drawable.ic_stat_swing)
                .setColor(0xFF1D4ED8)
                .setContentTitle(title)
                .setContentText(text)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(text))
                .setCategory(NotificationCompat.CATEGORY_REMINDER)
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setAutoCancel(true)
                .setTimeoutAfter(stale)
                .setContentIntent(WidgetViews.open(c, name[1]))
                .build()
        );
    }

    /** { 제목, 내용 }. 일정 이름은 적지 않음 */
    static String[] words(WidgetModel m, NoticePlan.One one) {
        if (one.kind.equals(NoticePlan.CLOSE)) {
            int[] score = m.score();
            return new String[] { "🌙 하루를 마감할 시간이에요", "오늘 습관 " + score[1] + "개 중 " + score[0] + "개를 지켰어요. 눌러서 남은 것을 적고 내일을 준비하세요." };
        }
        JSONObject run = m.run(one.day);
        LocalDateTime start = NoticePlan.start(m, one.day);
        String race = run.optString("race"), what = race.isEmpty() ? WidgetViews.label(run) : race + " " + WidgetViews.num(run.optDouble("km")) + "km", when = WidgetModel.hm(start.getHour() * 60 + start.getMinute());
        if (one.kind.equals(NoticePlan.CLASH)) return new String[] { "📅 내일 러닝이 다른 일정과 겹쳐요", "내일 " + run.optString("time") + " " + what + ". 눌러서 다른 날로 옮기거나 조정안을 받아 보세요." };
        String pace = run.optString("pace"), line = run.optString("line"), how = pace + (pace.isEmpty() || line.isEmpty() ? "" : " · ") + line;
        return new String[] { (race.isEmpty() ? "🏃 " : "🏁 ") + when + " " + what, how.isEmpty() ? "곧 시작할 시간이에요." : how };
    }

    private static boolean clashes(Context c, WidgetModel m, LocalDate d) {
        if (c.checkSelfPermission(Manifest.permission.READ_CALENDAR) != PackageManager.PERMISSION_GRANTED) return false;
        String time = m.run(d).optString("time");
        int cut = time.indexOf('~');
        ZoneId zone = ZoneId.systemDefault();
        return Clash.on(Clash.read(c.getContentResolver(), m.calendar(), d, zone), m.calendar(), d, WidgetModel.min(time.substring(0, cut)), WidgetModel.min(time.substring(cut + 1)), System.currentTimeMillis(), zone);
    }
}
