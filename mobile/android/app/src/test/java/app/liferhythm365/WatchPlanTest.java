package app.liferhythm365;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import java.io.IOException;
import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.ZoneId;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

/** 앱이 닫혀 있는 하루 동안 언제 무엇을 받으러 가는지. 진짜로 받는 코드(WatchJob.fetch)를 시각만 바꿔 가며 돌려 봄 */
public class WatchPlanTest {

    @Rule
    public final TemporaryFolder dir = new TemporaryFolder();

    private static final ZoneId ZONE = ZoneId.systemDefault();
    private static final LocalDate DAY = LocalDate.parse("2026-12-29"); // 기상 04:50, 러닝 17:45~18:45. 다음 날은 기상 06:00
    private WidgetStore store;

    /** 그 시각에 워치 쪽 서버에 올라와 있는 것 */
    private interface Cloud {
        JSONObject night(int now) throws IOException;

        JSONArray runs(int now) throws IOException;
    }

    private static Cloud cloud(String sleep, String hrv, String run) {
        return new Cloud() {
            @Override
            public JSONObject night(int now) {
                String slept = now >= WidgetModel.min(sleep) ? "min:390,wake:'04:52',rhr:47" : "";
                return json("{" + slept + (slept.isEmpty() || now < WidgetModel.min(hrv) ? "" : ",hrv:62") + "}");
            }

            @Override
            public JSONArray runs(int now) {
                return json("{a:[" + (now >= WidgetModel.min(run) ? "{id:'1',start:'2026-12-29T17:45',m:8020,sec:2650}" : "") + "]}").optJSONArray("a");
            }
        };
    }

    private static JSONObject json(String s) {
        try {
            return new JSONObject(s);
        } catch (JSONException e) {
            throw new AssertionError(s, e);
        }
    }

    private static Cloud broken(String code) {
        return new Cloud() {
            @Override
            public JSONObject night(int now) throws IOException {
                throw new Web.Problem(code, "");
            }

            @Override
            public JSONArray runs(int now) throws IOException {
                throw new Web.Problem(code, "");
            }
        };
    }

    private void snap(String set, String more) throws Exception {
        store.put(new JSONObject("{" + set + "}").put("days", new JSONObject().put("2026-12-29", new JSONObject("{aim:290,body:[0,0,0],run:{km:8,time:'17:45~18:45'}" + more + "}")).put("2026-12-30", new JSONObject("{aim:360,body:[0,0,0]}"))).toString(), "", 0);
    }

    private static final String ON = "away:{src:garmin,athlete:'',save:false,hrv:true}";

    @Before
    public void start() {
        store = new WidgetStore(dir.getRoot());
    }

    /** from부터 하루가 끝날 때까지 간 때와 물은 것(밤 · 뜀), 마지막에는 다음 날 갈 때 */
    private String day(String from, Cloud cloud) throws Exception {
        StringBuilder out = new StringBuilder();
        int now = WidgetModel.min(from);
        for (int i = 0; i < 80; i++) {
            long next = new WatchPlan(store.model(DAY, now), store.tried(), ZONE).next;
            if (next == 0) return out + "안 감";
            LocalDateTime at = LocalDateTime.ofInstant(Instant.ofEpochMilli(next), ZONE);
            if (!at.toLocalDate().equals(DAY)) return out + "→ " + at.toString().substring(5);
            assertTrue("지난 때로 맡기지 않음", at.getHour() * 60 + at.getMinute() >= now);
            now = at.getHour() * 60 + at.getMinute();
            int here = now;
            StringBuilder asked = new StringBuilder();
            WatchJob.fetch(store, away -> new WatchReader() {
                @Override
                JSONObject night(LocalDate d) throws IOException {
                    asked.append("밤");
                    return cloud.night(here);
                }

                @Override
                JSONArray runs(LocalDate d) throws IOException {
                    asked.append("뜀");
                    return cloud.runs(here);
                }
            }, at);
            assertTrue("간 김에 묻는 것이 있어야 함 " + at, asked.length() > 0);
            out.append(WidgetModel.hm(now)).append(asked).append(' ');
        }
        throw new AssertionError("너무 자주 감: " + out);
    }

    @Test
    public void 보통_날() throws Exception {
        snap(ON, "");
        assertEquals("05:00밤 05:20밤 05:40밤 06:40밤 18:50뜀 19:05뜀 → 12-30T06:10", day("00:10", cloud("05:15", "05:35", "19:00")));
        WidgetModel m = store.model(DAY, 20 * 60);
        assertEquals("390 62 47 04:52", m.body(0) + " " + m.body(1) + " " + m.body(2) + " " + m.wake());
        assertTrue(m.arrived(DAY) != null);
    }

    @Test
    public void 다_온_뒤에도_한_번_더_봐서_늘어난_수면을_담음() throws Exception {
        snap(ON, "");
        Cloud again = cloud("05:00", "05:00", "18:50");
        assertEquals("05:00밤 06:00밤 07:00밤 18:50뜀 → 12-30T06:10", day("00:10", new Cloud() {
            @Override
            public JSONObject night(int now) throws IOException {
                return now < 330 ? again.night(now) : json("{min:430,wake:'05:31',rhr:47,hrv:62}"); // 다시 잠
            }

            @Override
            public JSONArray runs(int now) throws IOException {
                return again.runs(now);
            }
        }));
        assertEquals("430 05:31", store.model(DAY, 720).body(0) + " " + store.model(DAY, 720).wake());
    }

    @Test
    public void 워치를_차고_자지_않은_날은_오전까지만() throws Exception {
        snap(ON, "");
        assertEquals("05:00밤 05:20밤 05:40밤 06:00밤 06:20밤 06:40밤 07:00밤 07:40밤 08:20밤 09:00밤 09:40밤 10:20밤 11:00밤 18:50뜀 19:05뜀 19:20뜀 19:35뜀 19:50뜀 20:20뜀 20:45뜀 21:15뜀 21:45뜀 → 12-30T06:10", day("00:10", cloud("24:00", "24:00", "24:00")));
    }

    @Test
    public void 앱이_먼저_받았거나_이미_뛰었으면_가지_않음() throws Exception {
        long six = DAY.atTime(6, 0).atZone(ZONE).toInstant().toEpochMilli();
        store.put(new JSONObject("{" + ON + "}").put("days", new JSONObject().put("2026-12-29", new JSONObject("{aim:290,body:[390,62,47],sync:" + six + ",ran:true,did:{km:8},run:{km:8,time:'17:45~18:45'}}")).put("2026-12-30", new JSONObject("{aim:360}"))).toString(), "", 0);
        assertEquals("→ 12-30T06:10", day("06:05", cloud("05:00", "05:00", "18:50")));
        long two = DAY.atTime(2, 0).atZone(ZONE).toInstant().toEpochMilli(); // 새벽에 깨서 앱을 봤을 때 받은 반쪽
        store.put(new JSONObject("{" + ON + "}").put("days", new JSONObject().put("2026-12-29", new JSONObject("{aim:290,body:[200,55,50],sync:" + two + ",run:{km:8,time:'17:45~18:45'}}")).put("2026-12-30", new JSONObject("{aim:360}"))).toString(), "", 0);
        assertEquals("05:00밤 06:00밤 18:50뜀 → 12-30T06:10", day("02:10", cloud("05:00", "05:00", "18:50")));
        assertEquals(390, store.model(DAY, 720).body(0));
    }

    @Test
    public void 계획에_없는_날의_러닝은_저녁에_한_번_봄() throws Exception {
        store.put(new JSONObject("{" + ON + "}").put("days", new JSONObject().put("2026-12-29", new JSONObject("{aim:290,body:[0,0,0]}"))).toString(), "", 0);
        assertEquals("05:00밤 06:00밤 20:45뜀 → 12-30T06:10", day("00:10", cloud("05:00", "05:00", "24:00")));
    }

    @Test
    public void 키가_거절되거나_막히면_드물게() throws Exception {
        snap(ON, "");
        assertEquals("05:00밤 11:00밤 18:50뜀 → 12-30T06:10", day("00:10", broken("bad_key")));
        assertTrue(store.model(DAY, 720).cut);
        store.fine();
        assertEquals("05:00밤 18:50뜀 → 12-30T06:10", day("00:10", broken("denied")));
        store.fine();
        assertEquals("05:00밤 06:00밤 07:00밤 08:00밤 09:00밤 10:00밤 11:00밤 18:50뜀 19:50뜀 20:50뜀 21:50뜀 → 12-30T06:10", day("00:10", broken("rate")));
        assertTrue(!store.model(DAY, 720).cut);
    }

    @Test
    public void 받지_않기로_했거나_요약이_오래됐으면_가지_않음() throws Exception {
        snap("seen:[]", "");
        assertEquals("안 감", day("00:10", broken("offline")));
        snap(ON, "");
        assertEquals(0, new WatchPlan(store.model(DAY.plusDays(20), 600), store.tried(), ZONE).next);
        assertEquals(0, new WatchPlan(new WidgetStore(dir.newFolder()).model(DAY, 600), new JSONObject(), ZONE).next);
    }

    @Test
    public void 늦게_가도_그날_것을_모두_봄() throws Exception {
        snap(ON, ""); // 폰이 꺼져 있다가 19:30에 켜짐: 아침 것은 앱을 열 때 받고, 러닝은 바로
        assertEquals("19:30뜀 → 12-30T06:10", day("19:30", cloud("05:00", "05:00", "18:50")));
        store.fine();
        assertEquals("08:12밤 09:12밤 → 12-30T06:10", day("08:12", cloud("05:00", "05:00", "18:50"))); // 러닝은 이미 받아 둠
    }
}
