package app.liferhythm365;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import java.time.LocalDate;
import java.time.ZoneId;
import java.util.Arrays;
import java.util.Collections;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;

/** 앱을 열지 않고 본 겹침 판정이 앱의 판정과 같은지. clash-cases.json은 웹 테스트(P22-E)가 일정을 하나씩 넣고 앱의 답을 모은 파일 */
public class ClashTest {

    private static final ZoneId SEOUL = ZoneId.of("Asia/Seoul");
    private static final LocalDate DAY = LocalDate.parse("2026-12-30");

    private static long at(String hm) {
        return DAY.atStartOfDay().plusMinutes(WidgetModel.min(hm)).atZone(SEOUL).toInstant().toEpochMilli();
    }

    private static Clash.Event event(String id, String series, String title, String a, String b) {
        return new Clash.Event(id + "@" + at(a), series, title, at(a), at(b), false, false);
    }

    private static boolean on(String set, Clash.Event... events) throws Exception {
        return Clash.on(Arrays.asList(events), new JSONObject(set), DAY, WidgetModel.min("17:45"), WidgetModel.min("18:35"), at("00:00") - 4 * 3600000, SEOUL);
    }

    @Test
    public void 앱과_같은_판정() throws Exception {
        String[] lines = WidgetModelTest.text("/clash-cases.json").trim().split("\n");
        JSONObject head = new JSONObject(lines[0]);
        LocalDate day = LocalDate.parse(head.getString("day"));
        String run = head.getString("run");
        int yes = 0;
        for (int i = 1; i < lines.length; i++) {
            JSONArray c = new JSONArray(lines[i]);
            Clash.Event e = new Clash.Event(c.getString(0), "", c.getString(1), c.getLong(2), c.getLong(3), c.getBoolean(4), c.getBoolean(5));
            assertEquals(lines[i], c.getBoolean(6), Clash.on(Collections.singletonList(e), new JSONObject(), day, WidgetModel.min(run.substring(0, 5)), WidgetModel.min(run.substring(6)), head.getLong("now"), SEOUL));
            if (c.getBoolean(6)) yes++;
        }
        assertEquals(304, lines.length - 1);
        assertTrue(yes > 80 && yes < 224);
    }

    @Test
    public void 이미_답했거나_알리지_않기로_한_일정은_빼고_봄() throws Exception {
        Clash.Event meet = event("7", "", "회의", "18:00", "19:00"), weekly = event("8", "80", "주간회의", "18:00", "19:00");
        assertTrue(on("{}", meet));
        assertFalse(on("{done:{'2026-12-30':['7@" + at("18:00") + "']}}", meet));
        assertTrue(on("{done:{'2026-12-29':['7@" + at("18:00") + "']}}", meet));
        assertFalse(on("{mute:['80']}", weekly));
        assertTrue(on("{mute:['80']}", weekly, meet));
    }

    @Test
    public void 두_달력에_같이_들어온_회의는_하나로_답함() throws Exception {
        Clash.Event a = event("7", "", "회의", "18:00", "19:00"), b = event("9", "", "회의", "18:00", "19:00"), other = event("9", "", "다른 회의", "18:00", "19:00");
        String done = "{done:{'2026-12-30':['7@" + at("18:00") + "']}}";
        assertFalse(on(done, b, a)); // 앱도 번호가 앞선 쪽을 남기고 답을 적어 둠
        assertTrue(on(done, a, other));
    }
}
