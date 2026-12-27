package app.liferhythm365;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.Base64;
import java.util.Iterator;
import java.util.List;
import java.util.TreeMap;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;

/** 폰이 워치 기록을 앱과 똑같이 읽는지. watch-cases.json은 웹 테스트(P22-C)가 같은 답을 앱에 주고 기록된 것을 모은 파일 */
public class WatchReaderTest {

    private static final ZoneId SEOUL = ZoneId.of("Asia/Seoul");
    private static final LocalDate DAY = LocalDate.parse("2026-12-25");

    private static String flat(JSONObject o) {
        TreeMap<String, String> out = new TreeMap<>();
        for (Iterator<String> it = o == null ? new ArrayList<String>().iterator() : o.keys(); it.hasNext(); ) {
            String k = it.next();
            Object v = o.opt(k);
            if (!k.equals("odd")) out.put(k, v instanceof Number ? String.valueOf(((Number) v).doubleValue()) : v.toString());
        }
        return out.toString();
    }

    private static Object part(JSONObject c, String kind) {
        return c.opt(kind);
    }

    @Test
    public void 앱과_같은_답() throws Exception {
        JSONArray cases = new JSONArray(WidgetModelTest.text("/watch-cases.json"));
        for (int i = 0; i < cases.length(); i++) {
            JSONObject c = cases.getJSONObject(i);
            String name = c.getString("src") + " · " + c.getString("name");
            LocalDate day = LocalDate.parse(c.getString("today"));
            boolean garmin = c.getString("src").equals("garmin");
            JSONObject night = garmin ? WatchReader.garminNight(kind -> part(c, kind).toString(), day, SEOUL) : WatchReader.intervalsNight(c.get("well").toString(), day);
            JSONArray runs = garmin ? WatchReader.garminRuns(c.get("runs").toString(), day) : WatchReader.intervalsRuns(c.get("runs").toString(), day);
            assertEquals(name, flat(c.getJSONObject("night")), flat(night));
            // 위젯에 얹은 러닝도 앱에 저장된 것과 같은 거리 · 페이스 · 시간
            JSONObject snap = new JSONObject().put("away", new JSONObject().put("save", true)).put("days", new JSONObject().put(day.toString(), new JSONObject().put("slots", new JSONArray()))), got = new JSONObject().put(day.toString(), new JSONObject().put("runs", runs));
            assertEquals(name, flat(c.isNull("did") ? null : c.getJSONObject("did")), flat(new WidgetModel(snap, got, null, day, 720).ran(day)));
        }
        assertEquals(12, cases.length());
    }

    @Test
    public void 수면이_아직이면_나머지는_묻지_않음() throws Exception {
        List<String> asked = new ArrayList<>();
        assertEquals(0, WatchReader.garminNight(kind -> {
            asked.add(kind);
            return "[]";
        }, DAY, SEOUL).length());
        assertEquals("[sleep]", asked.toString());
    }

    private static String sleep(String kind) {
        return "[{\"calendarDate\":\"2026-12-25\",\"sleepTimeSeconds\":24000,\"heartRate\":{\"restingValue\":47}}]";
    }

    @Test
    public void 한_가지를_볼_수_없는_키여도_나머지는_받음() throws Exception {
        for (String code : new String[] { "denied", "not_found", "server", "changed" }) assertEquals(code, "{min=400.0, rhr=47.0}", flat(WatchReader.garminNight(kind -> {
            if (kind.equals("hrv")) throw new Web.Problem(code, "");
            return sleep(kind);
        }, DAY, SEOUL)));
        for (String code : new String[] { "bad_key", "offline", "rate" }) try {
            WatchReader.garminNight(kind -> {
                if (kind.equals("hrv")) throw new Web.Problem(code, "");
                return sleep(kind);
            }, DAY, SEOUL);
            fail(code + "는 알려야 함");
        } catch (Web.Problem p) {
            assertEquals(code, p.code);
        }
    }

    @Test
    public void 모양이_바뀐_답은_알림() throws Exception {
        for (String s : new String[] { "<html>", "{\"error\":1}", "5" }) try {
            WatchReader.garminRuns(s, DAY);
            fail(s);
        } catch (Web.Problem p) {
            assertEquals("changed", p.code);
        }
        try {
            WatchReader.garminRuns("[{\"id\":1}]", DAY);
            fail("번호와 시각의 이름이 바뀜");
        } catch (Web.Problem p) {
            assertEquals("changed", p.code);
        }
        for (String s : new String[] { "", "null", "{}", "[]" }) assertEquals(0, WatchReader.garminRuns(s, DAY).length());
    }

    @Test
    public void Intervals는_정해진_주소와_키로만_물음() throws IOException {
        try (GarminClientTest.Server server = new GarminClientTest.Server()) {
            server.reply(200, "[{\"id\":\"2026-12-25\",\"sleepSecs\":24000,\"hrv\":61.6,\"restingHR\":47}]").reply(200, "[]").reply(401, "").reply(403, "");
            WatchReader r = WatchReader.intervals(new Web(server.base()), "i12345", "비밀");
            assertEquals("{hrv=62.0, min=400.0, rhr=47.0}", flat(r.night(DAY)));
            assertEquals(0, r.runs(DAY).length());
            assertEquals("GET /athlete/i12345/wellness?oldest=2026-12-25&newest=2026-12-25", server.got.get(0).line);
            assertEquals("GET /athlete/i12345/activities?oldest=2026-12-25&newest=2026-12-26", server.got.get(1).line);
            assertEquals("Basic " + Base64.getEncoder().encodeToString("API_KEY:비밀".getBytes(StandardCharsets.UTF_8)), server.got.get(0).header("authorization"));
            for (String code : new String[] { "bad_key", "denied" }) try {
                r.runs(DAY);
                fail(code);
            } catch (Web.Problem p) {
                assertEquals(code, p.code);
            }
            server.reply(200, "[]");
            WatchReader.intervals(new Web(server.base()), "i1/../../x", "k").runs(DAY);
            assertTrue(server.got.get(4).line.startsWith("GET /athlete/0/activities?")); // 이상한 번호는 보내지 않고 키 주인으로
        }
    }
}
