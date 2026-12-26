package app.liferhythm365;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.time.LocalDate;
import java.util.Collections;
import java.util.HashSet;
import java.util.Set;
import java.util.Iterator;
import java.util.Locale;
import java.util.StringJoiner;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;

/** 위젯의 계산이 앱의 계산과 같은지. widget-cases.json은 웹 테스트(P19-B)가 앱을 실제로 눌러 만든 답 */
public class WidgetModelTest {

    static JSONArray cases() throws Exception {
        try (InputStream in = WidgetModelTest.class.getResourceAsStream("/widget-cases.json")) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] part = new byte[8192];
            for (int n; (n = in.read(part)) > 0; ) out.write(part, 0, n);
            return new JSONArray(out.toString("UTF-8"));
        }
    }

    private static String word(WidgetModel.Mark m) {
        return m == WidgetModel.Mark.OK ? "ok" : m == WidgetModel.Mark.BAD ? "bad" : m == WidgetModel.Mark.NA ? "na" : "none";
    }

    private static String num(double v) {
        return v == Math.rint(v) ? String.valueOf((long) v) : String.format(Locale.US, "%.1f", v);
    }

    /** 앱이 계산한 답(is)과 같은 모양 */
    private static JSONObject answer(WidgetModel m) throws Exception {
        StringJoiner habits = new StringJoiner(" "), on = new StringJoiner(" ");
        for (String k : new String[] { "wake", "fast", "workout", "reading", "meditation", "sober" }) habits.add(word(m.mark(k)));
        for (WidgetModel.Slot s : m.slots()) if (m.ticked(s)) on.add(s.id);
        int[] score = m.score(), day = m.done(m.today);
        double[] km = m.weekKm();
        return new JSONObject().put("habits", habits.toString()).put("score", score[0] + "/" + score[1]).put("day", day[0] + "/" + day[1]).put("week", m.weekRate()).put("sober", m.soberDays()).put("on", on.toString()).put("km", num(km[0]) + "/" + num(km[1]));
    }

    private static void same(String what, JSONObject app, JSONObject widget) throws Exception {
        for (Iterator<String> it = app.keys(); it.hasNext(); ) {
            String k = it.next();
            assertEquals(what + " · " + k, app.get(k).toString(), widget.get(k).toString());
        }
    }

    @Test
    public void 앱과_같은_답() throws Exception {
        JSONArray cases = cases();
        int taps = 0, locked = 0;
        for (int i = 0; i < cases.length(); i++) {
            JSONObject c = cases.getJSONObject(i), snap = c.getJSONObject("snap"), is = c.getJSONObject("is");
            LocalDate today = LocalDate.parse(c.getString("today"));
            int now = c.getInt("now");
            WidgetModel m = new WidgetModel(snap, null, today, now);
            assertTrue(m.ready());
            same(c.getString("name"), is, answer(m));
            for (int j = 0; j < c.getJSONArray("taps").length(); j++) {
                JSONObject t = c.getJSONArray("taps").getJSONObject(j), got = m.tap(t.getString("k"), t.getString("x"));
                String what = c.getString("name") + " · " + t.getString("k") + " " + t.getString("x");
                if (t.optBoolean("lock")) {
                    assertNull(what, got);
                    locked++;
                    continue;
                }
                assertNotNull(what, got);
                assertEquals(what, t.get("v").toString(), got.get("v").toString());
                JSONObject after = new JSONObject(is.toString());
                for (Iterator<String> it = t.getJSONObject("is").keys(); it.hasNext(); ) {
                    String k = it.next();
                    after.put(k, t.getJSONObject("is").get(k));
                }
                same(what, after, answer(new WidgetModel(snap, new JSONArray().put(got), today, now)));
                taps++;
            }
        }
        assertEquals(9, cases.length());
        assertTrue(taps > 200 && locked > 0);
    }

    private static JSONObject day(String more) throws Exception {
        return new JSONObject("{rec:true,aim:300,slots:[[a,'05:00','05:15','명상',meditation],[b,'08:00','11:30','오전 업무',''],[c,'17:45','18:45','운동',workout],[d,'21:30','22:00','수면 준비',bedStretch]],plan:[workout,meditation]" + more + "}");
    }

    private static WidgetModel at(String hm, String more) throws Exception {
        JSONObject days = new JSONObject().put("2026-12-29", day(more)).put("2026-12-30", day(""));
        return new WidgetModel(new JSONObject("{races:[['2026-12-01',옛대회],['2027-02-21','하프 TT']],sober:11}").put("days", days), null, LocalDate.parse("2026-12-29"), WidgetModel.min(hm));
    }

    @Test
    public void 지금_할_일과_다음_일정() throws Exception {
        assertNull(at("04:00", "").current());
        assertEquals("a", at("04:00", "").next().id);
        assertEquals("b", at("08:00", "").current().id);
        assertEquals("c", at("08:00", "").next().id);
        assertNull(at("11:30", "").current()); // 끝나는 시각은 이미 끝난 것
        assertNull(at("22:00", "").next());
    }

    @Test
    public void 다음에_저절로_바뀔_시각() throws Exception {
        assertEquals(3 * 60, at("00:00", "").nextChange()); // 기상을 누를 수 있게 되는 때
        assertEquals(10 * 60, at("08:00", "").nextChange()); // 아침 칸 → 낮 칸
        assertEquals(17 * 60 + 45, at("12:00", "").nextChange());
        assertEquals(20 * 60, at("18:45", "").nextChange());
        assertEquals(24 * 60, at("22:00", "").nextChange()); // 자정: 다음 날로
    }

    @Test
    public void 기상은_아침에_한_번만() throws Exception {
        assertEquals("05:07", at("05:07", "").tap("wake", "").get("v"));
        assertNull(at("02:59", "").tap("wake", ""));
        assertNull(at("12:00", "").tap("wake", ""));
        assertNull(at("06:00", ",wake:'05:00'").tap("wake", ""));
    }

    @Test
    public void 숫자는_범위를_넘지_않음() throws Exception {
        assertEquals(0, at("09:00", ",water:100").tap("water", "-250").get("v"));
        assertEquals(5000, at("09:00", ",water:4900").tap("water", "250").get("v"));
        assertEquals(0, at("09:00", ",pages:5").tap("pages", "-10").get("v"));
        assertEquals(10, at("09:00", ",pain:10").tap("pain", "1").get("v"));
        assertEquals(0, at("09:00", "").tap("pain", "-1").get("v")); // 아직 적지 않은 날의 [−]는 '통증 없음'
        assertNull(at("09:00", "").tap("water", "많이"));
        assertNull(at("09:00", "").tap("없는 것", ""));
    }

    @Test
    public void 머리글과_연속_금주() throws Exception {
        assertEquals("12월 29일 화", at("09:00", "").title());
        assertEquals("하프 TT D-54 · 금주 11일째", new WidgetModel(new JSONObject("{races:[['2027-02-21','하프 TT']],sober:11}").put("days", new JSONObject().put("2026-12-29", day(""))), null, LocalDate.parse("2026-12-29"), 0).subtitle());
        assertEquals("하프 TT D-54 · 금주 12일째", at("09:00", ",sober:true").subtitle());
        assertEquals("하프 TT D-54", at("09:00", ",sober:false").subtitle());
    }

    @Test
    public void 요약이_없거나_날짜가_지났으면_준비되지_않음() throws Exception {
        assertFalse(new WidgetModel(null, null, LocalDate.parse("2026-12-29"), 0).ready());
        assertFalse(new WidgetModel(new JSONObject().put("days", new JSONObject().put("2026-12-29", day(""))), null, LocalDate.parse("2027-01-12"), 0).ready());
        WidgetModel empty = new WidgetModel(new JSONObject(), new JSONArray("[{d:'2026-12-29',k:'fast',v:true},5,{}]"), LocalDate.parse("2026-12-29"), 0);
        assertEquals("", empty.subtitle());
        assertNull(empty.tap("fast", ""));
        assertEquals(24 * 60, empty.nextChange() + 21 * 60);
    }

    @Test
    public void 어제_누른_것은_어제_기록에() throws Exception {
        JSONObject days = new JSONObject().put("2026-12-28", day("")).put("2026-12-29", day(""));
        WidgetModel m = new WidgetModel(new JSONObject().put("days", days), new JSONArray("[{d:'2026-12-28',k:'sober',v:true}]"), LocalDate.parse("2026-12-29"), 0);
        assertEquals(WidgetModel.Mark.NONE, m.mark("sober"));
        assertEquals(1, m.soberDays());
    }

    @Test
    public void 높이에_따라_중요한_칸부터() throws Exception {
        assertEquals(new HashSet<>(java.util.Arrays.asList("run", "habit", "fill", "now", "part", "week", "days")), WidgetViews.fit(650, 1, Collections.emptySet())); // 5 × 8
        assertEquals(new HashSet<>(java.util.Arrays.asList("run", "habit", "fill", "now", "part", "week")), WidgetViews.fit(562, 1, Collections.emptySet())); // 5 × 7
        assertEquals(new HashSet<>(java.util.Arrays.asList("run", "habit")), WidgetViews.fit(240, 1, Collections.emptySet()));
        assertTrue(WidgetViews.fit(562, 1.3f, Collections.emptySet()).size() < 6); // 큰 글씨
        assertTrue(WidgetViews.fit(562, 1, new HashSet<>(Collections.singleton("fill"))).contains("days")); // 하나를 빼면 다음 것이 들어옴
    }

    @Test
    public void 높이마다_한_벌씩_빠짐없이() {
        for (float font : new float[] { 1, 1.15f, 1.3f, 2 }) for (Set<String> hidden : java.util.Arrays.asList(Collections.<String>emptySet(), Collections.singleton("fill"), new HashSet<>(java.util.Arrays.asList("run", "habit")), WidgetViews.NEED.keySet())) {
            java.util.List<Integer> steps = WidgetViews.steps(font, hidden);
            assertTrue(steps + "", steps.get(0) == 170 && steps.size() <= 12); // 가장 작은 크기부터. 넓은 것과 합쳐 16벌이 한도
            for (int i = 0; i < steps.size(); i++) for (int h = steps.get(i); h < (i + 1 < steps.size() ? steps.get(i + 1) - 8 : 1200); h++) assertEquals(font + " " + hidden + " " + h, WidgetViews.fit(h, font, hidden), WidgetViews.fit(steps.get(i), font, hidden));
        }
        assertEquals("[170, 226, 290, 320, 384, 442, 466, 524, 598]", WidgetViews.steps(1, Collections.emptySet()).toString());
    }
}
