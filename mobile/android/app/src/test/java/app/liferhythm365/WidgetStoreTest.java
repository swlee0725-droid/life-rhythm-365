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
}
