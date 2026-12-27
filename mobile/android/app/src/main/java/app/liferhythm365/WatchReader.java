package app.liferhythm365;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.Base64;
import java.util.Iterator;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import org.json.JSONTokener;

/**
 * 앱이 닫혀 있을 때 하루치 워치 기록을 받아 읽습니다. 위젯에 보여 줄 것만 읽고, 기록에 넣는 일은 앱을 열 때 화면 쪽이 합니다.
 * 읽는 규칙은 화면 쪽(index.html의 lr365-garmin-sleep-hrv-autosync, lr365-p50-phone-app)과 같습니다. 한쪽을 고치면 다른 쪽도 고칠 것 (WatchReaderTest가 화면이 읽은 답과 견줍니다)
 */
abstract class WatchReader {

    private static final Pattern DAY = Pattern.compile("20\\d\\d-\\d\\d-\\d\\d");
    private static final Pattern AT = Pattern.compile("[T ](\\d\\d:\\d\\d)");
    private static final Pattern CLOCK = Pattern.compile("([01]\\d|2[0-3]):[0-5]\\d");
    private static final Pattern START = Pattern.compile("20\\d\\d-\\d\\d-\\d\\dT\\d\\d:\\d\\d");

    /** 그날 아침에 끝난 밤 { wake 기상, min 잔 시간(분), hrv, rhr }. 아직 없는 것은 넣지 않음 */
    abstract JSONObject night(LocalDate day) throws IOException;

    /** 그날 뛴 것 [{ id, start, m, sec }] */
    abstract JSONArray runs(LocalDate day) throws IOException;

    static WatchReader garmin(GarminClient garmin, GarminClient.KeySource keys, ZoneId zone) {
        return new WatchReader() {
            @Override
            JSONObject night(LocalDate day) throws IOException {
                return garminNight(kind -> garmin.night(keys, kind, day.toString()), day, zone);
            }

            @Override
            JSONArray runs(LocalDate day) throws IOException {
                return garminRuns(garmin.runs(keys, day.toString(), day.toString(), 0, 100), day);
            }
        };
    }

    static WatchReader intervals(Web web, String athlete, String key) {
        String who = athlete.matches("i?\\d{1,13}") ? athlete : "0"; // 0 = 키 주인
        String pass = "Basic " + Base64.getEncoder().encodeToString(("API_KEY:" + key).getBytes(StandardCharsets.UTF_8));
        return new WatchReader() {
            private String get(String path, String what) throws IOException {
                Web.Answer a = web.send("GET", "/athlete/" + who + path, pass, "application/json", 8 << 20);
                if (a.status == 204 || a.status == 404) return "";
                if (a.status == 401) throw new Web.Problem("bad_key", what + " 401");
                if (a.status == 403) throw new Web.Problem("denied", what + " 403");
                Web.expect(a, what);
                return a.text();
            }

            @Override
            JSONObject night(LocalDate day) throws IOException {
                return intervalsNight(get("/wellness?oldest=" + day + "&newest=" + day, "건강 기록"), day);
            }

            @Override
            JSONArray runs(LocalDate day) throws IOException {
                return intervalsRuns(get("/activities?oldest=" + day + "&newest=" + day.plusDays(1), "활동 목록"), day);
            }
        };
    }

    /* ---------- 답 읽기 ---------- */

    interface Ask {
        String of(String kind) throws IOException;
    }

    /** 수면이 아직이면 나머지는 묻지 않음. HRV나 심박 한 가지만 볼 수 없는 키(403 등)면 나머지만으로 */
    static JSONObject garminNight(Ask ask, LocalDate day, ZoneId zone) throws IOException {
        JSONObject out = new JSONObject();
        boolean slept = false;
        for (JSONObject x : rows(ask(ask, "sleep"), "수면")) {
            JSONObject s = x.optJSONObject("dailySleepDTO") == null ? x : x.optJSONObject("dailySleepDTO");
            double sec = first(num(s, "sleepTimeSeconds"), num(s, "totalSleepSeconds"));
            if (!day.toString().equals(date(s)) || sec <= 0) continue;
            slept = true;
            keep(out, "min", sec / 60, 1, 1440);
            String wake = wall(s.opt("sleepEndTimestampLocal"), s.opt("sleepEndTimestampGMT"), zone);
            if (CLOCK.matcher(wake).matches()) put(out, "wake", wake);
        }
        if (!slept) return out;
        for (JSONObject x : rows(ask(ask, "hrv"), "야간 HRV")) {
            JSONObject h = x.optJSONObject("hrvSummary") == null ? x : x.optJSONObject("hrvSummary");
            if (day.toString().equals(date(h))) keep(out, "hrv", num(h, "lastNightAvg"), 5, 250);
        }
        for (JSONObject x : rows(ask(ask, "day"), "안정 시 심박")) {
            JSONObject beat = x.optJSONObject("heartRate");
            if (day.toString().equals(date(x))) keep(out, "rhr", first(beat == null ? 0 : num(beat, "restingValue"), num(x, "restingHeartRate")), 30, 120);
        }
        return out;
    }

    private static String ask(Ask ask, String kind) throws IOException {
        try {
            return ask.of(kind);
        } catch (Web.Problem p) {
            if (p.code.equals("not_found")) return "";
            if (kind.equals("sleep") || p.code.equals("bad_key") || p.code.equals("no_key") || p.code.equals("offline") || p.code.equals("rate")) throw p;
            return "";
        }
    }

    static JSONObject intervalsNight(String text, LocalDate day) throws Web.Problem {
        JSONObject out = new JSONObject();
        for (JSONObject x : rows(text, "건강 기록")) {
            if (!day.toString().equals(date(x))) continue;
            keep(out, "min", num(x, "sleepSecs") / 60, 1, 1440);
            keep(out, "hrv", num(x, "hrv"), 5, 250);
            keep(out, "rhr", num(x, "restingHR"), 30, 120);
        }
        return out;
    }

    static JSONArray garminRuns(String text, LocalDate day) throws Web.Problem {
        JSONArray out = new JSONArray();
        List<JSONObject> rows = rows(text, "러닝 목록");
        boolean known = rows.isEmpty();
        for (JSONObject x : rows) {
            JSONObject type = x.optJSONObject("activityType");
            String kind = type == null ? text(x, "activityType") : text(type, "typeKey");
            known |= x.has("activityId") && x.has("startTimeLocal");
            if (kind.isEmpty() || kind.toLowerCase().contains("run")) run(out, day, x.optString("activityId"), "[1-9]\\d{0,18}", x.optString("startTimeLocal"), num(x, "distance"), num(x, "duration"));
        }
        if (!known) throw new Web.Problem("changed", "활동 번호나 시작 시각이 없음");
        return out;
    }

    static JSONArray intervalsRuns(String text, LocalDate day) throws Web.Problem {
        JSONArray out = new JSONArray();
        for (JSONObject x : rows(text, "활동 목록")) if (x.optString("type").toLowerCase().contains("run")) run(out, day, x.optString("id"), "i?\\d{1,19}", x.optString("start_date_local"), num(x, "distance"), first(num(x, "moving_time"), num(x, "elapsed_time")));
        return out;
    }

    private static void run(JSONArray into, LocalDate day, String id, String form, String start, double m, double sec) {
        String at = start.replace(' ', 'T');
        at = at.length() > 16 ? at.substring(0, 16) : at;
        if (!id.matches(form) || !START.matcher(at).matches() || !at.startsWith(day.toString())) return;
        JSONObject one = new JSONObject();
        put(one, "id", id);
        put(one, "start", at);
        put(one, "m", m);
        put(one, "sec", Math.round(sec));
        into.put(one);
    }

    /** 목록이 바로 오거나 한 겹 감싸서 오거나. 기록이 없으면 빈 목록 */
    private static List<JSONObject> rows(String text, String what) throws Web.Problem {
        Object v;
        try {
            v = text.trim().isEmpty() ? null : new JSONTokener(text).nextValue();
        } catch (JSONException e) {
            throw new Web.Problem("changed", what + " 형식");
        }
        JSONArray list = v instanceof JSONArray ? (JSONArray) v : null;
        boolean none = v == null || v == JSONObject.NULL;
        if (v instanceof JSONObject) {
            JSONObject o = (JSONObject) v;
            none = o.length() == 0;
            for (Iterator<String> it = o.keys(); list == null && it.hasNext(); ) list = o.optJSONArray(it.next());
        }
        if (list == null && !none) throw new Web.Problem("changed", what + " 목록 없음");
        List<JSONObject> out = new ArrayList<>();
        for (int i = 0; list != null && i < list.length(); i++) if (list.optJSONObject(i) != null) out.add(list.optJSONObject(i));
        return out;
    }

    private static String date(JSONObject x) {
        for (String k : new String[] { "calendarDate", "date", "id" }) {
            String d = text(x, k);
            if (!d.isEmpty()) return d.length() >= 10 && DAY.matcher(d.substring(0, 10)).matches() ? d.substring(0, 10) : "";
        }
        return "";
    }

    /** Garmin의 …Local 시각은 현지 시각을 UTC인 것처럼 적은 숫자. 글자로 오면 그대로 읽고, 없으면 GMT를 이 폰의 시간대로 */
    private static String wall(Object local, Object gmt, ZoneId zone) {
        if (local instanceof Number) return clock(((Number) local).longValue(), ZoneOffset.UTC);
        Matcher m = AT.matcher(String.valueOf(local));
        return m.find() ? m.group(1) : gmt instanceof Number ? clock(((Number) gmt).longValue(), zone) : "";
    }

    private static String clock(long at, ZoneId zone) {
        return Instant.ofEpochMilli(at).atZone(zone).format(DateTimeFormatter.ofPattern("HH:mm"));
    }

    /** 안드로이드의 optString은 null을 "null"이라는 글자로 돌려주므로 */
    private static String text(JSONObject o, String k) {
        return o.isNull(k) ? "" : o.optString(k);
    }

    private static double num(JSONObject o, String k) {
        double v = o.optDouble(k, 0);
        return Double.isNaN(v) || Double.isInfinite(v) ? 0 : v;
    }

    private static double first(double a, double b) {
        return a != 0 ? a : b;
    }

    private static void keep(JSONObject into, String k, double v, int lo, int hi) {
        long n = Math.round(v);
        if (n >= lo && n <= hi) put(into, k, n);
    }

    private static void put(JSONObject into, String k, Object v) {
        try {
            into.put(k, v);
        } catch (JSONException e) {
            throw new IllegalStateException(e);
        }
    }
}
