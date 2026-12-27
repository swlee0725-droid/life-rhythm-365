package app.liferhythm365;

import java.time.LocalDate;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * 홈 화면 위젯이 보여 줄 값과, 눌렀을 때의 새 값.
 * 앱(index.html의 lr365-home-widget)이 넘겨준 2주치 요약에, 앱이 닫혀 있는 동안 폰이 받은 워치 기록(got)과 위젯에서 눌렀지만 앱이 아직 받아 가지 않은 입력(taps)을 차례로 얹어 계산합니다.
 * O · X · — 판정과 실천율은 앱의 evaluateExcelVerdicts · LR_P45.evalDay와 같은 규칙입니다. 한쪽을 고치면 다른 쪽도 고칠 것 (WidgetModelTest가 앱이 계산한 답과 견줍니다)
 */
final class WidgetModel {

    enum Mark {
        OK,
        BAD,
        NONE,
        NA // 그날 계획에 없음
    }

    static final class Slot {

        final String id, start, end, title, link;

        Slot(JSONArray a) {
            id = a.optString(0);
            start = a.optString(1);
            end = a.optString(2);
            title = a.optString(3);
            link = a.optString(4);
        }

        int from() {
            return min(start);
        }

        int to() {
            return min(end);
        }
    }

    private static final String[] DOW = { "월", "화", "수", "목", "금", "토", "일" };
    private static final List<String> JUDGED = Arrays.asList("workout", "reading", "meditation"); // 시간표 칸을 체크하면 습관 판정도 바뀌는 것
    static final int READ_GOAL = 20, WATER_GOAL = 2000, MORNING_END = 10 * 60, EVENING = 20 * 60, WAKE_FROM = 3 * 60, WAKE_TO = 12 * 60;

    final LocalDate today;
    final int now; // 0시부터 몇 분
    private final JSONObject snap, days, got;
    boolean cut; // 워치 연결 키가 거절됨 (WidgetStore가 알려 줌)

    WidgetModel(JSONObject snapshot, JSONArray taps, LocalDate today, int now) {
        this(snapshot, null, taps, today, now);
    }

    WidgetModel(JSONObject snapshot, JSONObject got, JSONArray taps, LocalDate today, int now) {
        this.today = today;
        this.now = now;
        this.got = got == null ? new JSONObject() : got;
        snap = copy(snapshot);
        days = snap.optJSONObject("days") == null ? new JSONObject() : snap.optJSONObject("days");
        for (Iterator<String> it = this.got.keys(); it.hasNext(); ) receive(it.next());
        for (int i = 0; taps != null && i < taps.length(); i++) {
            JSONObject t = taps.optJSONObject(i);
            if (t != null) apply(t);
        }
    }

    private static JSONObject copy(JSONObject o) {
        try {
            return o == null ? new JSONObject() : new JSONObject(o.toString());
        } catch (JSONException e) {
            return new JSONObject();
        }
    }

    /** 오늘 계획이 요약에 들어 있는지. 앱을 2주 가까이 열지 않았거나 한 번도 열지 않았으면 없음 */
    boolean ready() {
        return day(today) != null;
    }

    Set<String> hidden() {
        return set(snap.optJSONArray("hide"));
    }

    /* ---------- 값 읽기 ---------- */

    private JSONObject day(LocalDate d) {
        return days.optJSONObject(d.toString());
    }

    private JSONObject here() {
        JSONObject d = day(today);
        return d == null ? new JSONObject() : d;
    }

    static int min(String hm) {
        try {
            return Integer.parseInt(hm.substring(0, hm.indexOf(':'))) * 60 + Integer.parseInt(hm.substring(hm.indexOf(':') + 1));
        } catch (RuntimeException e) {
            return 0;
        }
    }

    static String hm(int min) {
        return String.format(Locale.US, "%02d:%02d", min / 60, min % 60);
    }

    private static Set<String> set(JSONArray a) {
        Set<String> out = new HashSet<>();
        for (int i = 0; a != null && i < a.length(); i++) out.add(a.optString(i));
        return out;
    }

    private static List<Slot> slots(JSONObject day) {
        List<Slot> out = new ArrayList<>();
        JSONArray a = day.optJSONArray("slots");
        for (int i = 0; a != null && i < a.length(); i++) if (a.optJSONArray(i) != null) out.add(new Slot(a.optJSONArray(i)));
        return out;
    }

    private static Boolean tri(JSONObject day, String k) {
        return day.isNull(k) ? null : (Boolean) day.optBoolean(k);
    }

    private static Mark mark(Boolean v) {
        return v == null ? Mark.NONE : v ? Mark.OK : Mark.BAD;
    }

    private static boolean planned(JSONObject day, String link) {
        return set(day.optJSONArray("plan")).contains(link);
    }

    /* ---------- 판정 (evaluateExcelVerdicts) ---------- */

    static Mark verdict(JSONObject day, String k) {
        switch (k) {
            case "wake":
                String w = day.optString("wake");
                return w.isEmpty() ? Mark.NONE : min(w) - day.optInt("aim") <= 30 ? Mark.OK : Mark.BAD;
            case "workout":
                Boolean did = tri(day, "work");
                return day.optBoolean("ran") || Boolean.TRUE.equals(did) ? Mark.OK : !planned(day, k) ? Mark.NA : mark(did);
            case "reading":
                Boolean read = tri(day, "read");
                int pages = day.optInt("pages");
                if (pages >= READ_GOAL || Boolean.TRUE.equals(read)) return Mark.OK;
                return !planned(day, k) ? Mark.NA : read != null || pages > 0 ? Mark.BAD : Mark.NONE;
            case "meditation":
                Boolean med = tri(day, "med");
                return Boolean.TRUE.equals(med) ? Mark.OK : !planned(day, k) ? Mark.NA : mark(med);
            default: // fast · sober
                return mark(tri(day, k));
        }
    }

    private static final String[] HABITS = { "wake", "fast", "workout", "reading", "meditation", "sober" };

    /** 오늘 지킨 수, 오늘 해당하는 수 */
    int[] score() {
        int ok = 0, all = 0;
        for (String k : HABITS) {
            Mark m = verdict(here(), k);
            if (m == Mark.OK) ok++;
            if (m != Mark.NA) all++;
        }
        return new int[] { ok, all };
    }

    /** 하루 실천율의 재료 { 지킴, 지킴 + 놓침 } (LR_P45.evalDay) */
    int[] done(LocalDate d) {
        JSONObject day = day(d);
        int ok = 0, bad = 0;
        if (day == null) return new int[] { 0, 0 };
        boolean isToday = d.equals(today), future = d.isAfter(today), used = false;
        Set<String> on = set(day.optJSONArray("on")), seen = new HashSet<>();
        List<Slot> list = slots(day);
        for (Slot s : list) used |= !JUDGED.contains(s.link) && on.contains(s.id);
        JSONArray shut = day.optJSONArray("shut"); // 저녁 마감: 마감할 때 아직 안 끝난 일정은 다음 날 물어볼 때까지 세지 않음
        String shutAt = shut != null && d.toString().equals(shut.optString(1)) && !shut.optBoolean(2) ? shut.optString(0) : null;
        for (Slot s : list) {
            boolean judged = JUDGED.contains(s.link), over = !future && (!isToday || s.to() <= now);
            Mark v = judged ? verdict(day, s.link) : on.contains(s.id) ? Mark.OK : Mark.NONE;
            if (judged) seen.add(s.link);
            if (v == Mark.OK) ok++;
            else if (v == Mark.BAD) bad++;
            else if (v == Mark.NONE && over && used && (shutAt == null || s.end.compareTo(shutAt) <= 0)) bad++;
        }
        for (String k : HABITS) {
            if (seen.contains(k)) continue;
            Mark v = verdict(day, k);
            if (v == Mark.OK) ok++;
            else if (v == Mark.BAD) bad++;
        }
        return new int[] { ok, ok + bad };
    }

    private LocalDate monday() {
        return today.minusDays(today.getDayOfWeek().getValue() - 1);
    }

    /** 이번 주 실천율. 판정한 항목이 3개보다 적으면 -1 */
    int weekRate() {
        int ok = 0, all = 0;
        for (LocalDate d = monday(); !d.isAfter(today); d = d.plusDays(1)) {
            JSONObject day = day(d);
            if (day == null || !day.optBoolean("rec")) continue; // 기록이 없는 날은 세지 않음
            int[] one = done(d);
            ok += one[0];
            all += one[1];
        }
        return all < 3 ? -1 : (int) Math.round((double) ok / all * 100);
    }

    /** 이번 주에 뛴 거리, 이번 주 계획 거리 */
    double[] weekKm() {
        double did = 0, plan = 0;
        for (int i = 0; i < 7; i++) {
            JSONObject day = day(monday().plusDays(i));
            if (day == null) continue;
            if (day.optJSONObject("did") != null) did += day.optJSONObject("did").optDouble("km", 0);
            if (day.optJSONObject("run") != null) plan += day.optJSONObject("run").optDouble("km", 0);
        }
        return new double[] { Math.round(did * 10) / 10.0, Math.round(plan * 10) / 10.0 };
    }

    /** 술을 마시지 않은 날이 이어진 수. 오늘을 아직 적지 않았으면 어제까지 (calcSobrietyStreak) */
    int soberDays() {
        LocalDate d = tri(here(), "sober") == null ? today.minusDays(1) : today;
        for (int n = 0; ; n++, d = d.minusDays(1)) {
            if (!known(d)) return n + snap.optInt("sober"); // 요약의 첫날보다 앞은 앱이 세어 준 수
            if (!Boolean.TRUE.equals(tri(day(d), "sober"))) return n;
        }
    }

    /* ---------- 화면에 쓸 글 ---------- */

    String title() {
        return today.getMonthValue() + "월 " + today.getDayOfMonth() + "일 " + dow(today);
    }

    static String dow(LocalDate d) {
        return DOW[d.getDayOfWeek().getValue() - 1];
    }

    /** '하프 TT 검증 D-54 · 금주 12일째'. 워치 연결이 끊겼으면 그것부터 알림 */
    String subtitle() {
        if (cut) return "⌚ 워치 연결 끊김 · 새 키를 넣어 주세요";
        List<String> out = new ArrayList<>();
        JSONArray races = snap.optJSONArray("races");
        for (int i = 0; races != null && i < races.length() && out.isEmpty(); i++) {
            JSONArray r = races.optJSONArray(i);
            long left = r == null ? -1 : ChronoUnit.DAYS.between(today, LocalDate.parse(r.optString(0)));
            if (left >= 0) out.add(r.optString(1) + (left == 0 ? " 오늘!" : " D-" + left));
        }
        int n = soberDays();
        if (n > 0) out.add("금주 " + n + "일째");
        return String.join(" · ", out);
    }

    /** 지금 하고 있는 일정. 없으면 null */
    Slot current() {
        Slot hit = null;
        for (Slot s : slots(here())) if (s.from() <= now && now < s.to() && (hit == null || s.from() >= hit.from())) hit = s;
        return hit;
    }

    /** 다음 일정. 오늘 남은 것이 없으면 null */
    Slot next() {
        Slot hit = null, cur = current();
        for (Slot s : slots(here())) if (s.from() > now && s != cur && (hit == null || s.from() < hit.from())) hit = s;
        return hit;
    }

    List<Slot> slots() {
        return slots(here());
    }

    boolean ticked(Slot s) {
        return JUDGED.contains(s.link) ? verdict(here(), s.link) == Mark.OK : set(here().optJSONArray("on")).contains(s.id);
    }

    JSONObject run(LocalDate d) {
        return day(d) == null ? null : day(d).optJSONObject("run"); // 회복일은 없음
    }

    JSONObject ran(LocalDate d) {
        return day(d) == null ? null : day(d).optJSONObject("did");
    }

    boolean known(LocalDate d) {
        return day(d) != null;
    }

    /** 뛰었거나, 거리 없이 운동 O만 눌러 둔 날 */
    boolean trained(LocalDate d) {
        return ran(d) != null || (day(d) != null && Boolean.TRUE.equals(tri(day(d), "work")));
    }

    Mark mark(String habit) {
        return verdict(here(), habit);
    }

    String wake() {
        return here().optString("wake");
    }

    int water() {
        return here().optInt("water");
    }

    int pages() {
        return here().optInt("pages");
    }

    /** 통증 0~10. 아직 적지 않았으면 -1 */
    int pain() {
        return here().isNull("pain") ? -1 : here().optInt("pain");
    }

    /** 읽고 있는 책 [번호, 제목]. 5.5까지의 요약에는 없고 book에 제목이 바로 들어 있음 (앱을 업데이트하고 아직 열지 않았을 때) */
    private JSONArray books() {
        return snap.optJSONArray("books") == null ? new JSONArray() : snap.optJSONArray("books");
    }

    /** 고른 책이 몇 번째인지. 없으면 -1 */
    private int picked() {
        JSONArray all = books();
        for (int i = 0; i < all.length(); i++) if (all.optJSONArray(i).optString(0).equals(snap.optString("book"))) return i;
        return -1;
    }

    /** 쪽수를 더하고 뺄 책의 제목. 위젯에서 고른 책이거나 앱에서 마지막으로 쪽수를 적은 책. 읽는 책을 등록하지 않았으면 빈 글자 */
    String book() {
        return snap.has("books") ? picked() < 0 ? "" : books().optJSONArray(picked()).optString(1) : snap.optString("book");
    }

    /** 위젯에서 다른 책으로 바꿀 수 있는지 */
    boolean manyBooks() {
        return books().length() > 1;
    }

    /** 날짜 옆에 붙일 쉬는 날 이름. '설날 대체공휴일'처럼 길면 '쉬는 날'로. 쉬는 날이 아니면 빈 글자 */
    String off() {
        String name = here().optString("off");
        return name.length() > 4 ? "쉬는 날" : name;
    }

    /** 0: 잠든 시간(분), 1: HRV, 2: 안정 시 심박. 모르면 0 */
    int body(int i) {
        return here().optJSONArray("body") == null ? 0 : here().optJSONArray("body").optInt(i);
    }

    int rate() {
        return here().optInt("rate");
    }

    String closedAt() {
        JSONArray shut = here().optJSONArray("shut");
        return shut == null ? "" : shut.optString(0);
    }

    JSONArray top() {
        JSONObject tops = snap.optJSONObject("top");
        JSONArray a = tops == null ? null : tops.optJSONArray(monday().toString());
        return a == null ? new JSONArray() : a;
    }

    LocalDate dayOfWeek(int i) {
        return monday().plusDays(i);
    }

    /** 화면이 저절로 바뀌어야 하는 다음 시각 (0시부터 몇 분). 자정은 1440 */
    int nextChange() {
        int next = 24 * 60;
        for (int t : new int[] { WAKE_FROM, MORNING_END, WAKE_TO, EVENING }) if (t > now && t < next) next = t;
        for (Slot s : slots(here())) for (int t : new int[] { s.from(), s.to() }) if (t > now && t < next) next = t;
        return next;
    }

    /* ---------- 앱이 닫혀 있는 동안 폰이 받은 워치 기록 ---------- */

    /** 폰이 워치 기록을 받으러 갈 때의 설정 { src, athlete, save, hrv }. 받지 않기로 했으면 null */
    JSONObject away() {
        return snap.optJSONObject("away");
    }

    /** 켜 둔 알림 { run 시작 몇 분 전, clash · close 0시부터 몇 분 } */
    JSONObject notice() {
        return snap.optJSONObject("notice") == null ? new JSONObject() : snap.optJSONObject("notice");
    }

    /** 겹침을 볼 달력 설정 { ids, mute, done }. 달력 연동을 켜지 않았으면 null */
    JSONObject calendar() {
        return snap.optJSONObject("cal");
    }

    private static boolean mine(JSONObject day, String k) {
        return set(day.optJSONArray("mine")).contains(k); // 직접 적거나 고친 칸
    }

    /** 화면 쪽 규칙과 같음: 빈칸이거나 전에 워치가 채운 칸만. 앱이 더 나중에 받은 값(sync)이 있으면 그것을 둠 */
    private void receive(String date) {
        JSONObject day = days.optJSONObject(date), g = got.optJSONObject(date);
        if (day == null || g == null) return;
        boolean newer = g.optLong("at") > day.optLong("sync");
        try {
            JSONArray body = day.optJSONArray("body");
            String[] keys = { "min", "hrv", "rhr" };
            for (int i = 0; body != null && i < keys.length; i++) {
                int v = g.optInt(keys[i]);
                if (v > 0 && !mine(day, keys[i]) && (newer || body.optInt(i) == 0)) body.put(i, v);
            }
            String wake = g.optString("wake");
            if (!wake.isEmpty() && !mine(day, "wake") && (newer || day.optString("wake").isEmpty())) day.put("wake", wake);
            JSONObject run = fresh(day, g);
            if (run == null) return;
            if (away() == null || !away().optBoolean("save") || run.optBoolean("odd")) {
                day.put("fresh", run);
                return;
            }
            // '확인 창 없이 저장'을 켜 두었으면 앱을 열 때 저장되므로 이미 뛴 것으로 셈
            day.put("did", run).put("ran", true).put("rec", true);
            together(day, "workout", true);
        } catch (JSONException e) {
            throw new IllegalStateException(e);
        }
    }

    /** 그날 받은 러닝 중 앱이 아직 모르는 것을 더해서 { km, pace, time, odd }. odd: 1km가 안 되거나 페이스가 이상해 화면 쪽도 저절로 저장하지 않는 것. 앱에 이미 러닝 기록이 있는 날이면 null */
    private JSONObject fresh(JSONObject day, JSONObject g) throws JSONException {
        JSONArray runs = g.optJSONArray("runs");
        Set<String> seen = set(snap.optJSONArray("seen"));
        double m = 0;
        long sec = 0;
        for (int i = 0; runs != null && i < runs.length(); i++) {
            JSONObject r = runs.optJSONObject(i);
            if (r == null || seen.contains(r.optString("id"))) continue;
            m += r.optDouble("m", 0);
            sec += r.optLong("sec");
        }
        if (m < 100 || day.optBoolean("ran") || day.optJSONObject("did") != null) return null;
        double km = Math.round(m / 10) / 100.0;
        long pace = Math.round(sec / km);
        String time = (sec >= 3600 ? sec / 3600 + "시간 " : "") + (sec % 3600) / 60 + "분 " + (sec % 60) + "초";
        return new JSONObject().put("odd", km < 1 || pace < 150 || pace > 900).put("km", Math.round(km * 10) / 10.0).put("pace", sec > 0 ? pace / 60 + ":" + String.format(Locale.US, "%02d", pace % 60) + "/km" : "").put("time", sec > 0 ? time : "");
    }

    /** 앱이나 폰이 러닝 기록을 이미 가지고 있는 날. 위젯에서 운동 O만 눌러 둔 날은 아직 아님 */
    boolean logged(LocalDate d) {
        JSONObject came = arrived(d);
        return ran(d) != null || (came != null && !came.optBoolean("odd")) || (day(d) != null && day(d).optBoolean("ran"));
    }

    /** 받았지만 앱에서 확인해야 저장되는 러닝. 없으면 null */
    JSONObject arrived(LocalDate d) {
        return day(d) == null ? null : day(d).optJSONObject("fresh");
    }

    /** 오늘 밤 기록이 다 왔는지. HRV를 재지 않는 워치면 수면만으로 충분 */
    boolean nightWhole() {
        return body(0) > 0 && (body(1) > 0 || (away() != null && !away().optBoolean("hrv", true)));
    }

    JSONObject got(LocalDate d) {
        return got.optJSONObject(d.toString()) == null ? new JSONObject() : got.optJSONObject(d.toString());
    }

    /** 앱이 오늘 밤 기록을 받은 때 (1970년부터 밀리초). 받지 않았으면 0 */
    long synced() {
        return here().optLong("sync");
    }

    int aim(LocalDate d) {
        return day(d) == null ? 6 * 60 : day(d).optInt("aim");
    }

    /* ---------- 누름 ---------- */

    /** 눌렀을 때 바뀔 내용 { d 날짜, k 종류, x 대상, v 새 값, f 전 값, b 쪽수를 넣을 책 }. 위젯에서 바꿀 수 없는 상태(앱의 기록으로 정해진 것)면 null */
    JSONObject tap(String k, String x) {
        JSONObject day = day(today);
        if (day == null) return null;
        try {
            switch (k) {
                case "fast":
                case "sober":
                    return change(k, x, tri(day, k), cycle(tri(day, k)));
                case "work":
                    return day.optBoolean("ran") ? null : change(k, x, tri(day, k), flip(tri(day, k), planned(day, "workout")));
                case "med":
                    return change(k, x, tri(day, k), flip(tri(day, k), planned(day, "meditation")));
                case "read":
                    int read = day.optInt("pages");
                    return read >= READ_GOAL ? null : change(k, x, tri(day, k), flip(tri(day, k), read == 0 && planned(day, "reading")));
                case "wake":
                    return !wake().isEmpty() || now < WAKE_FROM || now >= WAKE_TO ? null : change(k, x, "", hm(now));
                case "water":
                    return change(k, x, water(), Math.max(0, Math.min(5000, water() + Integer.parseInt(x))));
                case "pages":
                    JSONObject t = change(k, x, pages(), Math.max(0, Math.min(2000, pages() + Integer.parseInt(x))));
                    return picked() < 0 ? t : t.put("b", snap.optString("book")); // 어느 책을 읽었는지
                case "book":
                    return manyBooks() ? change(k, x, snap.optString("book"), books().optJSONArray((picked() + 1) % books().length()).optString(0)) : null; // 다음 책으로
                case "pain":
                    return change(k, x, pain() < 0 ? null : (Integer) pain(), Math.max(0, Math.min(10, Math.max(0, pain()) + Integer.parseInt(x))));
                case "rate":
                    return change(k, x, rate(), rate() == Integer.parseInt(x) ? 0 : Integer.parseInt(x));
                case "slot":
                    for (Slot s : slots(day)) {
                        if (!s.id.equals(x)) continue;
                        boolean fixed = (s.link.equals("workout") && day.optBoolean("ran")) || (s.link.equals("reading") && day.optInt("pages") >= READ_GOAL);
                        return fixed ? null : change(k, x, ticked(s), !ticked(s));
                    }
                    return null;
                case "top":
                    for (int i = 0; i < top().length(); i++) {
                        JSONArray one = top().optJSONArray(i);
                        if (one != null && x.equals(one.optString(0))) return change(k, x, one.optBoolean(2), !one.optBoolean(2));
                    }
                    return null;
                default:
                    return null;
            }
        } catch (JSONException | NumberFormatException e) {
            return null;
        }
    }

    private static Boolean cycle(Boolean v) {
        return v == null ? Boolean.TRUE : v ? Boolean.FALSE : null; // — → O → X → —
    }

    private static Boolean flip(Boolean v, boolean planned) {
        return planned ? cycle(v) : Boolean.TRUE.equals(v) ? null : Boolean.TRUE; // 계획에 없는 날은 — ↔ O
    }

    private JSONObject change(String k, String x, Object from, Object to) throws JSONException {
        Object f = from == null ? JSONObject.NULL : from, v = to == null ? JSONObject.NULL : to;
        return new JSONObject().put("d", today.toString()).put("k", k).put("x", x).put("v", v).put("f", f);
    }

    /** 앱이 아직 받아 가지 않은 입력을 요약 위에 얹음. 앱도 같은 순서로 같은 일을 함(lr365-home-widget의 take) */
    private void apply(JSONObject t) {
        String k = t.optString("k"), x = t.optString("x");
        JSONObject day = days.optJSONObject(t.optString("d"));
        if (day == null) return;
        try {
            switch (k) {
                case "book":
                    snap.put("book", t.optString("v"));
                    return; // 하루 기록이 아님
                case "slot":
                    boolean on = t.optBoolean("v");
                    tick(day, x, on);
                    for (Slot s : slots(day)) {
                        String key = s.id.equals(x) ? s.link.equals("workout") ? "work" : s.link.equals("reading") ? "read" : s.link.equals("meditation") ? "med" : "" : "";
                        if (!key.isEmpty() && (on || Boolean.TRUE.equals(tri(day, key)))) day.put(key, on ? Boolean.TRUE : JSONObject.NULL);
                    }
                    break;
                case "top":
                    JSONObject tops = snap.optJSONObject("top");
                    for (Iterator<String> it = tops == null ? new ArrayList<String>().iterator() : tops.keys(); it.hasNext(); ) {
                        JSONArray list = tops.optJSONArray(it.next());
                        for (int i = 0; list != null && i < list.length(); i++) if (x.equals(list.optJSONArray(i).optString(0))) list.optJSONArray(i).put(2, t.optBoolean("v"));
                    }
                    return; // 하루 기록이 아님
                default:
                    day.put(k, t.isNull("v") ? JSONObject.NULL : t.get("v"));
                    if (k.equals("work")) together(day, "workout", Boolean.TRUE.equals(tri(day, k)));
                    if (k.equals("med")) together(day, "meditation", Boolean.TRUE.equals(tri(day, k)));
                    if (k.equals("read")) together(day, "reading", Boolean.TRUE.equals(tri(day, k)));
                    if (k.equals("pages")) together(day, "reading", verdict(day, "reading") == Mark.OK);
            }
            day.put("rec", true);
        } catch (JSONException ignored) {
            // 모양이 틀린 입력은 건너뜀
        }
    }

    private static void together(JSONObject day, String link, boolean on) throws JSONException {
        for (Slot s : slots(day)) if (s.link.equals(link)) tick(day, s.id, on);
    }

    private static void tick(JSONObject day, String id, boolean on) throws JSONException {
        Set<String> all = set(day.optJSONArray("on"));
        if (on) all.add(id);
        else all.remove(id);
        day.put("on", new JSONArray(all));
    }
}
