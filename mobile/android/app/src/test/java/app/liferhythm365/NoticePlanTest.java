package app.liferhythm365;

import static org.junit.Assert.assertEquals;

import java.time.LocalDate;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.Set;
import java.util.StringJoiner;
import org.json.JSONObject;
import org.junit.Test;

/** 언제 무엇을 알리는지 */
public class NoticePlanTest {

    private static final String ALL = "notice:{run:30,clash:1200,close:1260}", CAL = ",cal:{ids:['2'],mute:[],done:{}}";

    /** 12월 29일(화) 17:45 러닝, 30일(수)은 쉬는 날, 31일(목) 04:50 러닝 */
    private static WidgetModel at(String day, String hm, String set, String tuesday) throws Exception {
        JSONObject days = new JSONObject().put("2026-12-29", new JSONObject("{run:{km:8,time:'17:45~18:45'}" + tuesday + "}")).put("2026-12-30", new JSONObject()).put("2026-12-31", new JSONObject("{run:{km:10,time:'04:50~05:40'}}"));
        return new WidgetModel(new JSONObject("{" + set + "}").put("days", days), null, LocalDate.parse(day), WidgetModel.min(hm));
    }

    private static String left(WidgetModel m, String... told) {
        Set<String> gone = new HashSet<>(Arrays.asList(told));
        StringJoiner out = new StringJoiner(" / ");
        for (NoticePlan.One x : NoticePlan.left(m, gone)) out.add(x.kind + " " + x.at.toString().substring(5));
        return out.toString();
    }

    @Test
    public void 켜_둔_것만_이른_것부터() throws Exception {
        assertEquals("run 12-29T17:15 / close 12-29T21:00 / clash 12-30T20:00 / close 12-30T21:00 / run 12-31T04:20 / close 12-31T21:00", left(at("2026-12-29", "09:00", ALL + CAL, "")));
        assertEquals("run 12-29T17:15 / close 12-29T21:00 / close 12-30T21:00 / run 12-31T04:20 / close 12-31T21:00", left(at("2026-12-29", "09:00", ALL, ""))); // 달력 연동을 켜지 않음
        assertEquals("run 12-29T15:45 / run 12-31T02:50", left(at("2026-12-29", "09:00", "notice:{run:120}" + CAL, "")));
        assertEquals("", left(at("2026-12-29", "09:00", "hide:[]", "")));
    }

    @Test
    public void 이미_했거나_마감했으면_알리지_않음() throws Exception {
        for (String did : new String[] { ",work:true", ",ran:true", ",did:{km:8}", ",fresh:{km:8}" }) assertEquals(did, "close 12-29T21:00", left(at("2026-12-29", "09:00", "notice:{run:30,close:1260}", did), "run@2026-12-31T05:05", "close@2026-12-30", "close@2026-12-31"));
        assertEquals("run 12-31T04:20", left(at("2026-12-29", "20:00", "notice:{run:30,close:1260}", ",shut:['19:50','2026-12-29',false]"), "close@2026-12-30", "close@2026-12-31"));
    }

    @Test
    public void 때를_놓쳤으면_잠깐은_늦게라도_알리고_지나면_그만() throws Exception {
        String run = "notice:{run:30}";
        assertEquals("run 12-29T17:15 / run 12-31T04:20", left(at("2026-12-29", "17:50", run, ""))); // 폰을 막 켬
        assertEquals("run 12-31T04:20", left(at("2026-12-29", "18:00", run, "")));
        assertEquals("close 12-29T21:00", left(at("2026-12-29", "23:40", "notice:{close:1260}", ""), "close@2026-12-30", "close@2026-12-31"));
        assertEquals("", left(at("2026-12-29", "23:45", "notice:{close:1260}", ""), "close@2026-12-30", "close@2026-12-31"));
        assertEquals("", left(at("2026-12-30", "23:30", "notice:{clash:1200}" + CAL, "")));
        assertEquals("", left(at("2026-12-31", "00:10", "notice:{clash:1200}" + CAL, ""))); // 이미 그날이 됨
    }

    @Test
    public void 러닝_시각을_옮기면_새_시각에_다시() throws Exception {
        WidgetModel m = at("2026-12-29", "17:20", "notice:{run:30}", ""), moved = new WidgetModel(new JSONObject("{notice:{run:30},days:{'2026-12-29':{run:{km:8,time:'19:00~20:00'}}}}"), null, LocalDate.parse("2026-12-29"), 17 * 60 + 20);
        String key = NoticePlan.left(m, Collections.emptySet()).get(0).key;
        assertEquals("run 12-31T04:20", left(m, key));
        assertEquals("run 12-29T18:30", left(moved, key));
    }

    @Test
    public void 시간표에_자리가_없는_러닝은_알리지_않음() throws Exception {
        assertEquals("", left(new WidgetModel(new JSONObject("{notice:{run:30},days:{'2026-12-29':{run:{km:8,time:''}}}}"), null, LocalDate.parse("2026-12-29"), 60)));
    }
}
