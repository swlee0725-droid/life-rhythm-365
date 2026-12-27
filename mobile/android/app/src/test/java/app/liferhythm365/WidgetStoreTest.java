package app.liferhythm365;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotEquals;
import static org.junit.Assert.assertTrue;

import java.io.File;
import java.nio.file.Files;
import java.time.LocalDate;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

/** 위젯에서 누른 것이 빠지거나 두 번 들어가지 않는지 */
public class WidgetStoreTest {

    @Rule
    public final TemporaryFolder dir = new TemporaryFolder();

    private WidgetStore store;
    private String snap;
    private LocalDate today;
    private int now;

    @Before
    public void start() throws Exception {
        JSONObject c = WidgetModelTest.cases().getJSONObject(0);
        snap = c.getJSONObject("snap").toString();
        today = LocalDate.parse(c.getString("today"));
        now = c.getInt("now");
        store = new WidgetStore(dir.getRoot());
    }

    private JSONArray taps() throws Exception {
        return store.taps().getJSONArray("taps");
    }

    @Test
    public void 요약이_오기_전에는_눌러도_기록하지_않음() throws Exception {
        assertFalse(store.model(today, now).ready());
        assertFalse(store.tap(today, now, 1, "fast", ""));
        assertEquals(0, taps().length());
    }

    @Test
    public void 앱이_꺼져_있어도_쌓이고_화면에_바로_보임() throws Exception {
        store.put(snap, "", 0);
        for (int i = 0; i < 3; i++) assertTrue(store.tap(today, now, 1, "water", "250"));
        assertTrue(store.tap(today, now, 1, "sober", ""));
        WidgetModel m = new WidgetStore(dir.getRoot()).model(today, now); // 폰을 껐다 켜도
        assertEquals(750, m.water());
        assertEquals(WidgetModel.Mark.OK, m.mark("sober"));
        assertEquals("[1,2,3,4]", numbers());
        assertEquals(500, taps().getJSONObject(2).getInt("f"));
    }

    private String numbers() throws Exception {
        JSONArray out = new JSONArray(), all = taps();
        for (int i = 0; i < all.length(); i++) out.put(all.getJSONObject(i).getLong("i"));
        return out.toString();
    }

    @Test
    public void 앱이_저장했다고_알린_것까지만_지움() throws Exception {
        store.put(snap, "", 0);
        for (int i = 0; i < 4; i++) store.tap(today, now, 1, "water", "250");
        String id = store.taps().getString("id");
        store.put(snap, "다른 파일", 9);
        assertEquals("[1,2,3,4]", numbers());
        store.put(snap, id, 3); // 앱이 저장하는 사이에 네 번째를 누름
        assertEquals("[4]", numbers());
        assertEquals(id, store.taps().getString("id"));
        store.tap(today, now, 1, "water", "250");
        assertEquals("[4,5]", numbers()); // 번호는 다시 쓰지 않음
        store.put(snap, id, 5);
        store.tap(today, now, 1, "water", "250");
        assertEquals("[6]", numbers());
    }

    @Test
    public void 파일이_깨지면_새로_시작하고_id가_바뀜() throws Exception {
        store.put(snap, "", 0);
        String id = store.taps().getString("id");
        Files.write(new File(dir.getRoot(), "widget.json").toPath(), "{\"id\":\"".getBytes());
        assertFalse(store.model(today, now).ready());
        store.put(snap, id, 1);
        assertNotEquals(id, store.taps().getString("id"));
        assertTrue(store.model(today, now).ready());
    }

    @Test
    public void 처음_물었을_때의_id가_그대로_이어짐() throws Exception {
        assertEquals(store.taps().getString("id"), new WidgetStore(dir.getRoot()).taps().getString("id"));
    }

    @Test
    public void 빠르게_눌러도_다_셈() throws Exception {
        store.put(snap, "", 0);
        ExecutorService many = Executors.newFixedThreadPool(4);
        for (int i = 0; i < 16; i++) many.submit(() -> new WidgetStore(dir.getRoot()).tap(today, now, 1, "water", "250"));
        for (int i = 0; i < 4; i++) many.submit(() -> {
            new WidgetStore(dir.getRoot()).put(snap, "", 0);
            return null;
        });
        many.shutdown();
        assertTrue(many.awaitTermination(30, TimeUnit.SECONDS));
        assertEquals(4000, store.model(today, now).water());
        assertEquals(16, taps().length());
    }

    @Test
    public void 모양은_요약이_바뀌어도_남고_이상한_값은_바로잡음() throws Exception {
        assertEquals(100, store.look().back); // 5.4까지 쓰던 위젯은 그대로 비치지 않음
        assertEquals(100, store.look().card);
        store.look(new WidgetLook(0, 65, "day"));
        store.put(snap, "", 0);
        store.tap(today, now, 1, "water", "250");
        WidgetLook look = new WidgetStore(dir.getRoot()).look();
        assertEquals("0 65 day", look.back + " " + look.card + " " + look.tone);
        assertEquals(250, store.model(today, now).water());
        WidgetLook odd = WidgetLook.of(new JSONObject("{back:-5,card:900,tone:'pink'}"));
        assertEquals("0 100 auto", odd.back + " " + odd.card + " " + odd.tone);
    }

    @Test
    public void 닫혀_있는_동안_받은_기록은_따로_두고_9일치만_남김() throws Exception {
        store.put(new JSONObject(snap).put("away", new JSONObject("{src:garmin}")).toString(), "", 0);
        for (int i = 12; i >= 0; i--) store.got(today.minusDays(i), new JSONObject("{min:400,hrv:60}"), null, 1000 + i);
        store.got(today, new JSONObject("{min:400,hrv:60}"), new JSONArray("[{id:'1',m:5000,sec:1700}]"), 9000); // 같은 밤 기록: 값이 바뀐 때는 그대로
        JSONObject got = new JSONObject(new String(Files.readAllBytes(new File(dir.getRoot(), "widget.json").toPath()), "UTF-8")).getJSONObject("got");
        assertEquals(9, got.length());
        assertEquals(1000, got.getJSONObject(today.toString()).getLong("at"));
        store.got(today, new JSONObject("{min:430,rhr:47}"), null, 9500);
        JSONObject one = store.model(today, now).got(today);
        assertEquals("430 60 47 9500 1", one.getInt("min") + " " + one.getInt("hrv") + " " + one.getInt("rhr") + " " + one.getLong("at") + " " + one.getJSONArray("runs").length());
        store.put(snap, "", 0); // 앱이 새 요약을 넘겨도 받은 것은 남음 (어느 쪽이 새것인지는 받은 때로 견줌)
        assertEquals(430, store.model(today, now).got(today).getInt("min"));
    }

    @Test
    public void 다녀온_때와_문제를_남기고_새_키를_넣으면_잊음() throws Exception {
        store.put(new JSONObject(snap).put("away", new JSONObject("{src:garmin}")).toString(), "", 0);
        store.tried("night", 100, "");
        store.tried("run", 200, "bad_key");
        assertEquals("100 200 bad_key 100", store.tried().getJSONObject("night").getLong("at") + " " + store.tried().getJSONObject("run").getLong("at") + " " + store.tried().getJSONObject("run").getString("err") + " " + store.tried().getLong("ok"));
        assertTrue(store.model(today, now).cut);
        store.fine();
        assertEquals(0, store.tried().length());
        assertFalse(store.model(today, now).cut);
        store.tried("run", 200, "bad_key");
        store.put(snap, "", 0); // 앱에서 연결을 끊음
        assertFalse(store.model(today, now).cut);
    }

    @Test
    public void 같은_알림은_한_번만() throws Exception {
        assertTrue(store.tell("run@1"));
        assertFalse(store.tell("run@1"));
        assertTrue(store.told().contains("run@1"));
        for (int i = 0; i < 50; i++) assertTrue(store.tell("close@" + i));
        assertTrue(store.told().size() <= 32 && store.told().contains("close@49"));
    }

    private static String colors(int back, int card, String tone, Boolean bright) {
        WidgetLook look = new WidgetLook(back, card, tone);
        return look.head(bright) + "/" + look.card(bright);
    }

    @Test
    public void 색은_고른_대로_쓰되_많이_비치면_배경화면_밝기를_따름() {
        assertEquals("auto/auto", colors(100, 50, "auto", true)); // 폰의 밝은 · 어두운 화면
        assertEquals("day/day", colors(30, 80, "auto", true));
        assertEquals("night/night", colors(30, 80, "auto", false));
        assertEquals("auto/auto", colors(0, 0, "auto", null)); // 배경화면을 알려 주지 않는 폰
        assertEquals("night/day", colors(0, 80, "day", false)); // 어두운 배경화면 위에 밝은 칸: 날짜는 흰 글자
        assertEquals("day/night", colors(40, 80, "night", true));
        assertEquals("night/night", colors(90, 0, "night", true));
        assertEquals("day/day", colors(0, 40, "night", true)); // 고른 색이 거의 안 보일 만큼 옅으면 글자가 읽히는 쪽으로
        assertEquals("night/night", colors(0, 0, "night", null));
        assertEquals(0, WidgetLook.alpha(0));
        assertEquals(255, WidgetLook.alpha(100));
        assertEquals(70, new WidgetLook(0, 0, "auto").run()); // 러닝 칸은 흰 글자라 덜 비침
        assertEquals(100, new WidgetLook(0, 100, "auto").run());
        boolean[][] thin = { { false, false }, { true, false }, { true, true }, { false, false } }; // 바탕만 옅음 · 칸까지 옅음
        int[][] at = { { 100, 100 }, { 0, 100 }, { 0, 40 }, { 60, 20 } };
        for (int i = 0; i < at.length; i++) {
            WidgetLook look = new WidgetLook(at[i][0], at[i][1], "auto");
            assertEquals(at[i][0] + "/" + at[i][1], thin[i][0], look.clear());
            assertEquals(at[i][0] + "/" + at[i][1], thin[i][1], look.bare());
        }
    }
}
