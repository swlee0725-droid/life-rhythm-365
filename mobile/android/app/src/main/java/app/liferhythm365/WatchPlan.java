package app.liferhythm365;

import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.ZoneId;
import org.json.JSONObject;

/**
 * 앱이 닫혀 있을 때 워치 기록을 언제, 무엇을 받으러 갈지. (앱이 열려 있을 때는 화면 쪽이 스스로 받음)
 * 아침: 목표 기상 10분 뒤부터 밤 기록이 다 올 때까지. 러닝: 시간표의 러닝이 끝난 뒤부터 들어올 때까지. 저녁: 계획에 없던 러닝을 보려고 한 번
 */
final class WatchPlan {

    private static final int NEVER = Integer.MAX_VALUE, DAY = 24 * 60, DAWN = 4 * 60 + 30, LATE = 11 * 60, EVENING = 20 * 60 + 45;

    final boolean night, run; // 지금 물어볼 것
    final long next; // 다음에 갈 때 (1970년부터 밀리초). 받지 않기로 했으면 0

    private final WidgetModel m;
    private final JSONObject tried; // WidgetStore.tried: 지난번에 간 때와 문제 { night: { at, err }, run: { at, err } }
    private final ZoneId zone;

    WatchPlan(WidgetModel m, JSONObject tried, ZoneId zone) {
        this.m = m;
        this.tried = tried;
        this.zone = zone;
        if (m.away() == null || !m.ready()) {
            night = run = false;
            next = 0;
            return;
        }
        int a = nightAt(), b = runAt(), first = Math.min(a, b);
        night = a <= m.now + 5;
        run = b <= m.now + 5;
        LocalDateTime at = m.today.atStartOfDay().plusMinutes(first == NEVER ? DAY + dawn(m.today.plusDays(1)) : first);
        next = at.atZone(zone).toInstant().toEpochMilli();
    }

    private int dawn(LocalDate d) {
        return Math.max(DAWN, m.aim(d) + 10); // 이보다 먼저 온 밤 기록은 자다 깼을 때의 반쪽일 수 있음
    }

    /** 오늘 0시부터 몇 분. 오늘이 아니면 -1 */
    private int minute(long at) {
        LocalDateTime t = LocalDateTime.ofInstant(Instant.ofEpochMilli(at), zone);
        return t.toLocalDate().equals(m.today) ? t.getHour() * 60 + t.getMinute() : -1;
    }

    private JSONObject last(String kind) {
        return tried.optJSONObject(kind) == null ? new JSONObject() : tried.optJSONObject(kind);
    }

    /** 다음에 갈 때까지 쉴 시간(분). 문제가 있었으면 그만큼 더 쉼 */
    private int rest(String kind, int usual) {
        switch (last(kind).optString("err")) {
            case "denied":
                return DAY; // 이 키로는 볼 수 없는 기록: 오늘은 그만
            case "bad_key":
            case "no_key":
                return 6 * 60;
            case "rate":
                return 60;
            default:
                return usual;
        }
    }

    private int nightAt() {
        int dawn = dawn(m.today), end = Math.max(LATE, dawn + 180), last = minute(last("night").optLong("at")), came = minute(m.got(m.today).optLong("at"));
        if (m.nightWhole() && minute(m.synced()) >= dawn) return NEVER; // 앱이 받았음
        boolean whole = m.nightWhole() && came >= dawn;
        if (whole && last >= came + 50) return NEVER; // 한 시간 뒤에 다시 봐도 그대로
        int at = whole ? came + 60 : last < dawn ? dawn : last + rest("night", last < dawn + 120 ? 20 : 40);
        at = Math.max(at, m.now);
        return at > end ? NEVER : at;
    }

    private int runAt() {
        if (m.logged(m.today)) return NEVER;
        int last = minute(last("run").optLong("at")), at = NEVER;
        String time = m.run(m.today) == null ? "" : m.run(m.today).optString("time");
        if (time.contains("~")) {
            int from = WidgetModel.min(time.substring(time.indexOf('~') + 1)) + 5;
            int t = Math.max(m.now, last < from ? from : last + rest("run", last < from + 60 ? 15 : 30));
            if (t <= from + 180 && t < DAY) at = t;
        }
        int look = last("run").optString("err").isEmpty() ? EVENING : Math.max(EVENING, last + rest("run", 30)); // 문제가 있었으면 저녁에도 쉴 만큼은 쉼
        return last >= EVENING || look >= DAY ? at : Math.min(at, Math.max(m.now, look));
    }
}
