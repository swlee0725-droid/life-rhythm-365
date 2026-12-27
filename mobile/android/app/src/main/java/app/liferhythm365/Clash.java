package app.liferhythm365;

import android.content.ContentResolver;
import android.content.ContentUris;
import android.database.Cursor;
import android.net.Uri;
import android.provider.CalendarContract.Attendees;
import android.provider.CalendarContract.Instances;
import java.time.LocalDate;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.regex.Pattern;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * 저녁에 한 번, 앱을 열지 않고 내일 러닝과 겹치는 일정이 있는지 봅니다 ('내일 러닝이 겹칠 때' 알림을 켰을 때만).
 * 일정 이름은 회식 · 출장 같은 말이 있는지 보는 동안만 메모리에 두고, 어디에도 적거나 보여 주지 않습니다.
 * 판정은 화면 쪽(index.html의 lr365-phone-calendar: toEvent · takes · clash)과 같습니다. 한쪽을 고치면 다른 쪽도 고칠 것 (ClashTest가 화면이 판정한 답과 견줍니다)
 */
final class Clash {

    /** 겹침을 따지는 데 필요한 것만 */
    static final class Event {

        final String key, series, title;
        final long a, b;
        final boolean free, day;

        Event(String key, String series, String title, long a, long b, boolean free, boolean day) {
            this.key = key;
            this.series = series;
            this.title = title;
            this.a = a;
            this.b = Math.max(a, b);
            this.free = free;
            this.day = day;
        }
    }

    // 영어 낱말의 경계는 화면 쪽(자바스크립트)처럼 영문자 · 숫자만 봄. 안드로이드의 \b는 한글도 낱말로 봐서 다름
    private static final Pattern RUN = Pattern.compile("러닝|런닝|달리기|조깅|마라톤|인터벌|LSD|(?<!\\w)run(?:ning)?(?!\\w)|(?<!\\w)jog".replace("\\w", "[A-Za-z0-9_]"), Pattern.CASE_INSENSITIVE);
    private static final Pattern REST = Pattern.compile("휴가|연차|반차|휴무|생일|기념일");
    private static final Pattern WORD = Pattern.compile("회식|저녁|약속|야근|출장|모임|송년회|신년회|dinner", Pattern.CASE_INSENSITIVE);
    private static final Pattern AWAY = Pattern.compile("출장|외근|여행|워크[숍샵]|연수|(?<!\\w)trip(?!\\w)|travel|workshop".replace("\\w", "[A-Za-z0-9_]"), Pattern.CASE_INSENSITIVE);
    private static final Pattern OURS = Pattern.compile("\\[SWing (?:run|fam|gate):");
    private static final long MIN = 60000, LATE = 10 * MIN, WASH = 15 * MIN, NEAR = 60 * MIN;

    private Clash() {}

    private static boolean takes(Event e) {
        return !RUN.matcher(e.title).find() && (WORD.matcher(e.title).find() || (e.day ? AWAY.matcher(e.title).find() : !e.free && !REST.matcher(e.title).find()));
    }

    /** s ~ z: 러닝 시작과 끝, now: 이미 지나간 일정을 빼려고 */
    static boolean hits(Event e, LocalDate d, long s, long z, long now) {
        if (!takes(e)) return false;
        if (e.day) return !date(e.a).isAfter(d) && !d.isAfter(date(Math.max(e.a, e.b - 1)));
        boolean word = WORD.matcher(e.title).find();
        long b = word ? Math.max(e.b, e.a + 60 * MIN) : e.b;
        if (b <= Math.max(e.a, now)) return false;
        if (e.a < z && b > s + LATE) return true;
        long after = word && !e.title.contains("가족") ? NEAR : WASH, before = AWAY.matcher(e.title).find() ? -NEAR : LATE;
        return e.a < z + after && b > s + before;
    }

    private static LocalDate date(long utc) {
        return java.time.Instant.ofEpochMilli(utc).atZone(ZoneOffset.UTC).toLocalDate(); // 종일 일정은 UTC 자정으로 적혀 있음
    }

    /** cal: 화면이 넘긴 설정 { ids 고른 달력, mute 알리지 않을 반복 일정, done { 날짜: [답한 일정] } }, from ~ to: 러닝 시작과 끝(그날 0시부터 분) */
    static boolean on(List<Event> events, JSONObject cal, LocalDate d, int from, int to, long now, ZoneId zone) {
        Set<String> mute = set(cal.optJSONArray("mute")), done = set(cal.optJSONObject("done") == null ? null : cal.optJSONObject("done").optJSONArray(d.toString()));
        long s = at(d, from, zone), z = at(d, to, zone);
        for (Event e : one(events)) if (!done.contains(e.key) && !(e.series.length() > 0 && mute.contains(e.series)) && hits(e, d, s, z, now)) return true;
        return false;
    }

    /** 두 달력에 같이 들어온 회의는 하나로. 늘 같은 쪽을 남겨야 '그대로 뛰기'라고 답한 일정의 번호와 맞음 */
    private static List<Event> one(List<Event> events) {
        List<Event> all = new ArrayList<>(events), out = new ArrayList<>();
        all.sort((x, y) -> x.a != y.a ? Long.compare(x.a, y.a) : x.key.compareTo(y.key));
        Set<String> seen = new HashSet<>();
        for (Event e : all) if (seen.add(e.title + "|" + e.a + "|" + e.b)) out.add(e);
        return out;
    }

    private static long at(LocalDate d, int min, ZoneId zone) {
        return d.atStartOfDay().plusMinutes(min).atZone(zone).toInstant().toEpochMilli();
    }

    private static Set<String> set(JSONArray a) {
        Set<String> out = new HashSet<>();
        for (int i = 0; a != null && i < a.length(); i++) out.add(a.optString(i));
        return out;
    }

    /** 고른 달력에서 그날 앞뒤의 일정. 취소되었거나 내가 거절한 것, 앱이 넣은 것은 뺌 */
    static List<Event> read(ContentResolver resolver, JSONObject cal, LocalDate d, ZoneId zone) {
        List<Event> out = new ArrayList<>();
        Set<String> ids = set(cal.optJSONArray("ids"));
        if (ids.isEmpty()) return out;
        Uri.Builder range = Instances.CONTENT_URI.buildUpon();
        ContentUris.appendId(range, Math.min(at(d, 0, zone), at(d, 0, ZoneOffset.UTC)));
        ContentUris.appendId(range, Math.max(at(d, 24 * 60, zone), at(d, 24 * 60, ZoneOffset.UTC)));
        String[] want = { Instances.EVENT_ID, Instances.BEGIN, Instances.END, Instances.TITLE, Instances.ALL_DAY, Instances.AVAILABILITY, Instances.STATUS, Instances.SELF_ATTENDEE_STATUS, Instances.RRULE, Instances.ORIGINAL_ID, Instances.CALENDAR_ID, Instances.DESCRIPTION };
        try (Cursor c = resolver.query(range.build(), want, null, null, null)) {
            while (c != null && c.moveToNext()) {
                if (!ids.contains(c.getString(10)) || c.getInt(6) == Instances.STATUS_CANCELED && !c.isNull(6) || c.getInt(7) == Attendees.ATTENDEE_STATUS_DECLINED) continue;
                String about = c.getString(11), title = c.getString(3), rule = c.getString(8);
                if (about != null && OURS.matcher(about).find()) continue;
                boolean moved = !c.isNull(9) && c.getLong(9) != 0; // 반복 일정 중 하나만 옮긴 것: 원래 일정 번호가 따로 있음
                String series = moved ? c.getString(9) : rule != null && !rule.isEmpty() ? c.getString(0) : "";
                out.add(new Event(c.getLong(0) + "@" + c.getLong(1), series, title == null ? "" : title.replaceAll("\\s+", " ").trim(), c.getLong(1), c.getLong(2), c.getInt(5) == Instances.AVAILABILITY_FREE, c.getInt(4) == 1));
            }
        }
        return out;
    }
}
