package app.liferhythm365;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.util.SizeF;
import android.view.View;
import android.widget.RemoteViews;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * WidgetModel의 값을 홈 화면에 그릴 모양(RemoteViews)으로 바꿉니다.
 * 상태마다 색이 다른 칸은 코드에서 색을 칠하지 않고 색이 정해진 작은 레이아웃을 골라 넣습니다. 그래야 폰이 밝은 화면과 어두운 화면을 오갈 때 위젯을 다시 그리지 않아도 색이 따라갑니다.
 * 작은 레이아웃의 색은 껍데기(widget*.xml)의 테마를 물려받습니다.
 */
final class WidgetViews {

    /** 칸 이름(앱의 켜고 끄기와 같음)과 꼭 필요한 높이(dp). 중요한 순서라서 자리가 모자라면 뒤에서부터 빠짐 */
    static final Map<String, Integer> NEED = new LinkedHashMap<>();
    static final Map<String, Integer> ID = new LinkedHashMap<>();
    private static final int HEAD = 40, GAP = 8, PADDING = 24, WIDTH = 372, HEIGHT = 562; // 크기를 알려 주지 않는 홈 화면은 5칸 × 7칸으로 봄
    private static final int NARROW = 250, LOW = 170, ROOMY = 360; // 가장 작게 줄일 수 있는 크기(widget_info.xml) · 그림과 긴 안내까지 들어가는 폭

    static {
        section("run", R.id.w_run, 92);
        section("habit", R.id.w_tiles, 54);
        section("fill", R.id.w_fill, 86);
        section("now", R.id.w_now, 56);
        section("part", R.id.w_part, 74);
        section("week", R.id.w_week, 50);
        section("days", R.id.w_days_box, 66);
    }

    private static final int[] CARDS = { R.id.w_score_back, R.id.w_now_back, R.id.w_water_back, R.id.w_pages_back, R.id.w_part_back, R.id.w_week_back, R.id.w_days_back };

    private static void section(String name, int id, int need) {
        NEED.put(name, need);
        ID.put(name, id);
    }

    private final Context c;
    private final WidgetModel m;
    private final WidgetLook look;
    private final Boolean bright; // 배경화면이 밝은지. 모르면 null

    private WidgetViews(Context c, WidgetModel m, WidgetLook look, Boolean bright) {
        this.c = c;
        this.m = m;
        this.look = look;
        this.bright = bright;
    }

    /** 안드로이드 12부터는 크기별로 여러 벌을 넘기면 홈 화면이 실제 크기에 맞는 것을 고름. 알려 주는 크기(size)가 실제와 다른 홈 화면이 있어 그편이 정확함 */
    static RemoteViews of(Context c, WidgetModel m, WidgetLook look, Boolean bright, Bundle size) {
        return Build.VERSION.SDK_INT >= 31 ? new RemoteViews(each(c, m, look, bright)) : two(c, m, look, bright, size);
    }

    /** 안드로이드 11까지: 알려 준 크기로 세로 화면과 가로 화면, 두 벌 */
    static RemoteViews two(Context c, WidgetModel m, WidgetLook look, Boolean bright, Bundle size) {
        int w = size.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH), h = size.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT);
        int wideW = size.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_WIDTH), wideH = size.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT);
        WidgetViews v = new WidgetViews(c, m, look, bright);
        if (w <= 0 || h <= 0) return v.draw(WIDTH, HEIGHT);
        RemoteViews tall = v.draw(w, h);
        return wideW <= 0 || wideH <= 0 || (wideW == w && wideH == h) ? tall : new RemoteViews(v.draw(wideW, wideH), tall);
    }

    /** 그 그림이 들어가는 가장 작은 크기(dp) → 그림. 넓은 것은 큰 높이부터, 모두 합쳐 16벌까지만 받아 줌 */
    static Map<SizeF, RemoteViews> each(Context c, WidgetModel m, WidgetLook look, Boolean bright) {
        WidgetViews v = new WidgetViews(c, m, look, bright);
        Map<SizeF, RemoteViews> all = new LinkedHashMap<>();
        List<Integer> steps = steps(c.getResources().getConfiguration().fontScale, m.hidden());
        int wide = (int) Math.ceil(ROOMY * v.font());
        for (int h : steps) all.put(new SizeF(NARROW, h), v.draw(NARROW, h));
        for (int i = steps.size() - 1; i >= 0 && all.size() < 16; i--) all.put(new SizeF(wide, steps.get(i)), v.draw(wide, steps.get(i)));
        return all;
    }

    /** 들어가는 칸이 달라지는 높이(dp)들. 8dp만 더 높으면 또 달라지는 곳은 건너뜀 */
    static List<Integer> steps(float fontScale, Set<String> hidden) {
        List<Integer> out = new ArrayList<>();
        Set<String> last = null;
        for (int h = LOW; h <= 1000; h++) {
            Set<String> now = fit(h, fontScale, hidden);
            if (now.equals(last)) continue;
            if (out.size() > 1 && h - out.get(out.size() - 1) <= 8) out.remove(out.size() - 1); // 가장 작은 것은 늘 남김
            out.add(h);
            last = now;
        }
        return out;
    }

    /** 껍데기: 색을 정하고 바탕을 고른 만큼 비치게 */
    private static RemoteViews shell(Context c, WidgetLook look, Boolean bright, boolean full) {
        String card = look.card(bright), head = look.head(bright);
        int day = look.bare() ? R.layout.widget_day_clear : head.equals(WidgetLook.NIGHT) ? R.layout.widget_day_on_night : R.layout.widget_day;
        int night = look.bare() ? R.layout.widget_night_clear : head.equals(WidgetLook.DAY) ? R.layout.widget_night_on_day : R.layout.widget_night;
        RemoteViews v = new RemoteViews(c.getPackageName(), card.equals(WidgetLook.DAY) ? day : card.equals(WidgetLook.NIGHT) ? night : R.layout.widget);
        fade(v, R.id.w_back, look.back);
        see(v, R.id.w_full, full);
        see(v, R.id.w_empty, !full);
        return v;
    }

    static RemoteViews empty(Context c, WidgetLook look, Boolean bright) {
        RemoteViews v = shell(c, look, bright, false);
        v.setOnClickPendingIntent(R.id.w_empty, open(c, "today"));
        return v;
    }

    /** 높이(dp)에 들어가는 칸. 글자를 크게 쓰는 폰에서는 칸도 그만큼 높게 잡음 */
    static Set<String> fit(int height, float fontScale, Set<String> hidden) {
        float grow = Math.max(1, Math.min(1.4f, fontScale)), left = height - PADDING - HEAD * grow;
        Map<String, Integer> out = new LinkedHashMap<>();
        for (Map.Entry<String, Integer> one : NEED.entrySet()) {
            float need = GAP + one.getValue() * grow;
            if (hidden.contains(one.getKey()) || need > left) continue;
            out.put(one.getKey(), one.getValue());
            left -= need;
        }
        return out.keySet();
    }

    private RemoteViews draw(int width, int height) {
        RemoteViews v = shell(c, look, bright, true);
        for (int id : CARDS) fade(v, id, look.card);
        fade(v, R.id.w_run_back, look.run());
        Set<String> show = fit(height, c.getResources().getConfiguration().fontScale, m.hidden());
        for (Map.Entry<String, Integer> one : ID.entrySet()) see(v, one.getValue(), show.contains(one.getKey()));
        head(v, width);
        if (show.contains("now")) now(v);
        if (show.contains("run")) run(v, width);
        if (show.contains("habit")) habits(v);
        if (show.contains("fill")) fill(v);
        if (show.contains("part")) part(v);
        if (show.contains("week")) week(v);
        if (show.contains("days")) days(v);
        return v;
    }

    /* ---------- 칸 ---------- */

    private void head(RemoteViews v, int width) {
        int[] score = m.score();
        boolean clear = look.clear(), more = !m.subtitle().isEmpty(), roomy = width / font() >= ROOMY;
        for (int id : new int[] { R.id.w_date, R.id.w_date_under }) text(v, id, m.title() + (roomy && !m.off().isEmpty() ? " · " + m.off() : ""));
        for (int id : new int[] { R.id.w_sub, R.id.w_sub_clear, R.id.w_sub_under }) text(v, id, m.subtitle());
        see(v, R.id.w_under, clear);
        see(v, R.id.w_sub, more && !clear);
        see(v, R.id.w_sub_clear, more && clear);
        see(v, R.id.w_sub_under, more);
        see(v, R.id.w_logo, roomy); // 좁으면 그림보다 날짜와 남은 날을 먼저
        text(v, R.id.w_score, "오늘 " + score[0] + "/" + score[1]);
        v.setContentDescription(R.id.w_score, "오늘 습관 " + score[1] + "개 중 " + score[0] + "개 지킴");
        v.setOnClickPendingIntent(R.id.w_head, open(c, "today"));
        v.setOnClickPendingIntent(R.id.w_sync, open(c, "sync"));
    }

    private void now(RemoteViews v) {
        WidgetModel.Slot cur = m.current(), next = m.next(), on = cur == null ? next : cur;
        v.setOnClickPendingIntent(R.id.w_now, open(c, "table"));
        text(v, R.id.w_now_tag, cur != null ? "지금" : next != null ? "다음" : "오늘");
        text(v, R.id.w_now_time, on == null ? "" : on.start + "\n~" + on.end);
        see(v, R.id.w_now_time, on != null);
        text(v, R.id.w_now_title, on == null ? "오늘 일정이 끝났어요" : on.title);
        WidgetModel.Slot after = cur == null ? null : next;
        text(v, R.id.w_now_next, after == null ? "" : "다음 " + after.start + " " + after.title);
        see(v, R.id.w_now_next, after != null);
        see(v, R.id.w_now_check, cur != null);
        if (cur == null) return;
        boolean done = m.ticked(cur);
        v.setImageViewResource(R.id.w_now_check, done ? R.drawable.w_check_on : R.drawable.w_check_off);
        v.setContentDescription(R.id.w_now_check, cur.title + (done ? " 했음" : " 아직") + ". 누르면 바뀌어요");
        v.setOnClickPendingIntent(R.id.w_now_check, press("slot", cur.id, "run"));
    }

    private void run(RemoteViews v, int width) {
        JSONObject plan = m.run(m.today), did = m.ran(m.today), fresh = m.arrived(m.today);
        String tag, name, pace = "", line = "", hit = "";
        if (did != null) {
            tag = "오늘 러닝 완료 ✓";
            name = num(did.optDouble("km")) + "km";
            pace = did.optString("pace");
            line = did.optString("time") + (plan == null ? "" : " · 처방 " + label(plan));
        } else if (fresh != null) {
            tag = "⌚ 새 러닝 도착";
            name = num(fresh.optDouble("km")) + "km";
            pace = fresh.optString("pace");
            line = fresh.optString("time") + (fresh.optString("time").isEmpty() ? "" : " · ") + "눌러서 확인하고 저장";
        } else if (plan != null) {
            String race = plan.optString("race"), time = plan.optString("time");
            hit = plan.optString("hit");
            boolean tight = !hit.isEmpty() && width / font() < ROOMY; // 겹침 표시까지 한 줄에 들어가게
            tag = (race.isEmpty() ? tight ? "러닝" : "오늘 러닝" : tight ? "대회" : "오늘 대회") + (time.isEmpty() ? "" : (tight ? " " : " · ") + time);
            if (!hit.isEmpty()) hit += tight ? " 겹침" : " 일정과 겹침"; // 일정 이름은 홈 화면에 보이지 않게
            name = race.isEmpty() ? label(plan) : race + " " + num(plan.optDouble("km")) + "km";
            line = plan.optString("line");
            if (race.isEmpty()) pace = plan.optString("pace");
            else line = plan.optString("pace") + (line.isEmpty() ? "" : " · " + line); // 대회 이름이 길어 페이스는 아랫줄에
        } else {
            JSONObject after = m.run(m.today.plusDays(1));
            tag = "오늘 러닝";
            name = "회복일";
            line = after == null ? (m.known(m.today.plusDays(1)) ? "내일도 쉬어요" : "") : "내일 " + label(after) + (after.optString("time").isEmpty() ? "" : " · " + after.optString("time"));
        }
        text(v, R.id.w_run_tag, tag);
        text(v, R.id.w_run_name, name);
        text(v, R.id.w_run_pace, pace);
        text(v, R.id.w_run_line, line);
        see(v, R.id.w_run_line, !line.isEmpty());
        text(v, R.id.w_run_hit, hit);
        see(v, R.id.w_run_hit, !hit.isEmpty());
        see(v, R.id.w_run_go, width >= 330);
        v.setOnClickPendingIntent(R.id.w_run, open(c, "run"));
    }

    private void habits(RemoteViews v) {
        v.removeAllViews(R.id.w_tiles);
        tile(v, 0, "기상", "wake", "wake", "today");
        tile(v, 1, "단식", "fast", "fast", "today");
        tile(v, 2, "운동", "workout", "work", "run");
        tile(v, 3, "독서", "reading", "read", "today");
        tile(v, 4, "명상", "meditation", "med", "today");
        tile(v, 5, "금주", "sober", "sober", "today");
    }

    private void tile(RemoteViews all, int at, String name, String habit, String key, String go) {
        WidgetModel.Mark s = m.mark(habit);
        boolean ok = s == WidgetModel.Mark.OK, bad = s == WidgetModel.Mark.BAD, some = habit.equals("reading") && bad && m.pages() > 0; // 20쪽을 채우는 중이면 X 대신 쪽수
        String value = habit.equals("wake") && !m.wake().isEmpty() ? m.wake() : some ? m.pages() + "쪽" : ok ? "O" : bad ? "X" : s == WidgetModel.Mark.NA ? "·" : "—";
        RemoteViews v = new RemoteViews(c.getPackageName(), ok ? R.layout.w_tile_ok : bad && !some ? R.layout.w_tile_bad : R.layout.w_tile);
        text(v, R.id.w_tile_name, name);
        text(v, R.id.w_tile_value, value);
        v.setContentDescription(R.id.w_tile, name + " " + (ok ? "지킴" : bad ? "못 지킴" : s == WidgetModel.Mark.NA ? "오늘 계획에 없음" : "아직") + (value.matches("[OX·—]") ? "" : " " + value));
        v.setOnClickPendingIntent(R.id.w_tile, press(key, "", go));
        fade(v, R.id.w_tile_back, look.card);
        add(all, R.id.w_tiles, v, at);
    }

    private void fill(RemoteViews v) {
        text(v, R.id.w_water, String.format(Locale.US, "%,d", m.water()));
        v.setProgressBar(R.id.w_water_bar, 100, Math.min(100, m.water() * 100 / WidgetModel.WATER_GOAL), false);
        v.setOnClickPendingIntent(R.id.w_water_less, press("water", "-250", "today"));
        v.setOnClickPendingIntent(R.id.w_water_more, press("water", "250", "today"));
        String book = m.book().isEmpty() ? "독서" : m.book();
        boolean many = m.manyBooks();
        text(v, R.id.w_book, many || m.book().isEmpty() ? book : "독서 · " + book); // 어느 책의 쪽수가 바뀌는지 보이게. 여러 권이면 제목이 더 보이게 '독서' 대신 바꾸기 그림
        see(v, R.id.w_book_swap, many);
        v.setContentDescription(R.id.w_book_go, book + ". 오늘 " + m.pages() + "쪽" + (many ? ". 누르면 다음 책으로 바뀌어요" : ""));
        v.setOnClickPendingIntent(R.id.w_book_go, press("book", "", "read"));
        v.setContentDescription(R.id.w_pages_more, book + " 10쪽 더하기");
        text(v, R.id.w_pages, String.valueOf(m.pages()));
        v.setProgressBar(R.id.w_pages_bar, 100, Math.min(100, m.pages() * 100 / WidgetModel.READ_GOAL), false);
        v.setOnClickPendingIntent(R.id.w_pages_less, press("pages", "-10", "today"));
        v.setOnClickPendingIntent(R.id.w_pages_more, press("pages", "10", "today"));
    }

    private void part(RemoteViews v) {
        boolean am = m.now < WidgetModel.MORNING_END, pm = m.now >= WidgetModel.EVENING;
        see(v, R.id.w_am, am);
        see(v, R.id.w_day, !am && !pm);
        see(v, R.id.w_pm, pm);
        if (am) morning(v);
        else if (pm) evening(v);
        else work(v);
    }

    private void morning(RemoteViews v) {
        int sleep = m.body(0);
        text(v, R.id.w_sleep, sleep > 0 ? String.format(Locale.US, "%d:%02d", sleep / 60, sleep % 60) : "—");
        text(v, R.id.w_hrv, m.body(1) > 0 ? String.valueOf(m.body(1)) : "—");
        text(v, R.id.w_rhr, m.body(2) > 0 ? String.valueOf(m.body(2)) : "—");
        text(v, R.id.w_pain, m.pain() < 0 ? "—" : String.valueOf(m.pain()));
        v.setOnClickPendingIntent(R.id.w_body, open(c, "body"));
        v.setOnClickPendingIntent(R.id.w_pain_less, press("pain", "-1", "body"));
        v.setOnClickPendingIntent(R.id.w_pain_more, press("pain", "1", "body"));
    }

    private void work(RemoteViews v) {
        JSONArray list = m.top();
        int done = 0;
        v.removeAllViews(R.id.w_tops);
        for (int i = 0; i < list.length(); i++) {
            JSONArray one = list.optJSONArray(i);
            boolean on = one.optBoolean(2);
            if (on) done++;
            RemoteViews cell = new RemoteViews(c.getPackageName(), on ? R.layout.w_top_done : R.layout.w_top);
            text(cell, R.id.w_cell, (on ? "✓ " : "") + one.optString(1));
            cell.setContentDescription(R.id.w_cell, one.optString(1) + (on ? " 끝냄" : " 남음"));
            cell.setOnClickPendingIntent(R.id.w_cell, press("top", one.optString(0), "top"));
            add(v, R.id.w_tops, cell, i);
        }
        if (list.length() == 0) {
            RemoteViews cell = new RemoteViews(c.getPackageName(), R.layout.w_top);
            text(cell, R.id.w_cell, "이번 주에 끝낼 일을 적어 보세요");
            cell.setOnClickPendingIntent(R.id.w_cell, open(c, "top"));
            add(v, R.id.w_tops, cell, 0);
        }
        text(v, R.id.w_top_sum, list.length() == 0 ? "" : done + "/" + list.length());
        v.setOnClickPendingIntent(R.id.w_day, open(c, "top"));
    }

    private void evening(RemoteViews v) {
        v.removeAllViews(R.id.w_rates);
        for (int i = 1; i <= 5; i++) {
            RemoteViews cell = new RemoteViews(c.getPackageName(), m.rate() == i ? R.layout.w_star_on : R.layout.w_star);
            text(cell, R.id.w_cell, String.valueOf(i));
            cell.setContentDescription(R.id.w_cell, "오늘 평가 " + i + "점" + (m.rate() == i ? " 고름" : ""));
            cell.setOnClickPendingIntent(R.id.w_cell, press("rate", String.valueOf(i), "close"));
            add(v, R.id.w_rates, cell, i);
        }
        text(v, R.id.w_close, m.closedAt().isEmpty() ? "하루 마감" : "마감 " + m.closedAt());
        v.setOnClickPendingIntent(R.id.w_close, open(c, "close"));
    }

    private void week(RemoteViews v) {
        int rate = m.weekRate();
        double[] km = m.weekKm();
        text(v, R.id.w_rate, rate < 0 ? "—" : rate + "%");
        v.setProgressBar(R.id.w_rate_bar, 100, Math.max(0, rate), false);
        text(v, R.id.w_km, num(km[0]));
        text(v, R.id.w_km_plan, "/" + num(km[1]) + "km");
        v.setProgressBar(R.id.w_km_bar, 100, km[1] > 0 ? (int) Math.min(100, Math.round(km[0] * 100 / km[1])) : 0, false);
        v.setOnClickPendingIntent(R.id.w_week, open(c, "table"));
    }

    private void days(RemoteViews v) {
        v.removeAllViews(R.id.w_days);
        for (int i = 0; i < 7; i++) {
            LocalDate d = m.dayOfWeek(i);
            JSONObject plan = m.run(d), did = m.ran(d);
            boolean now = d.equals(m.today), done = !d.isAfter(m.today) && m.trained(d);
            RemoteViews cell = new RemoteViews(c.getPackageName(), now ? (done ? R.layout.w_day_now_done : R.layout.w_day_now) : done ? R.layout.w_day_done : plan == null ? R.layout.w_day_rest : R.layout.w_day_plan);
            String kind = plan == null ? (did == null ? "휴식" : "러닝") : plan.optString("cat"), km = did != null ? num(did.optDouble("km")) : plan == null ? "·" : num(plan.optDouble("km"));
            text(cell, R.id.w_day_name, WidgetModel.dow(d));
            text(cell, R.id.w_day_run, kind);
            text(cell, R.id.w_day_km, done ? "✓" + (did == null ? "" : km) : km);
            cell.setContentDescription(R.id.w_cell, WidgetModel.dow(d) + "요일 " + kind + (km.equals("·") ? "" : " " + km + "킬로미터") + (done ? " 완료" : ""));
            add(v, R.id.w_days, cell, i);
        }
        v.setOnClickPendingIntent(R.id.w_days_box, open(c, "week"));
    }

    /* ---------- 도구 ---------- */

    private float font() {
        return Math.max(1, c.getResources().getConfiguration().fontScale);
    }

    static String label(JSONObject run) {
        return run.optString("cat") + " " + num(run.optDouble("km")) + "km";
    }

    static String num(double v) {
        return Double.isNaN(v) ? "0" : v == Math.rint(v) ? String.valueOf((long) v) : String.format(Locale.US, "%.1f", v);
    }

    private static void text(RemoteViews v, int id, String s) {
        v.setTextViewText(id, s);
    }

    /** 그림 하나만 비치게 함. 안드로이드가 전에 그린 것을 이어 쓰므로 비치지 않을 때도 늘 알려 줌 */
    private static void fade(RemoteViews v, int id, int percent) {
        v.setInt(id, "setImageAlpha", WidgetLook.alpha(percent));
    }

    private static void see(RemoteViews v, int id, boolean on) {
        v.setViewVisibility(id, on ? View.VISIBLE : View.GONE);
    }

    /** 안드로이드 12부터는 같은 자리의 칸을 다시 만들지 않고 이어 써서 누른 표시가 끊기지 않음 */
    private static void add(RemoteViews all, int into, RemoteViews one, int at) {
        if (Build.VERSION.SDK_INT >= 31) all.addStableView(into, one, at + 1);
        else all.addView(into, one);
    }

    /** 위젯에서 바로 기록. 앱의 기록으로 정해져 위젯에서 바꿀 수 없는 상태면 앱의 그 화면을 엶 */
    private PendingIntent press(String k, String x, String go) {
        if (m.tap(k, x) == null) return open(c, go);
        Intent i = new Intent(c, HomeWidget.class).setAction(HomeWidget.TAP).setData(new Uri.Builder().scheme("swing").authority(k).appendPath(x).build()); // 버튼마다 주소가 달라야 서로 다른 누름이 됨
        i.putExtra("d", m.today.toString()).putExtra("k", k).putExtra("x", x);
        return PendingIntent.getBroadcast(c, 0, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    static PendingIntent open(Context c, String where) {
        Intent i = new Intent(c, MainActivity.class).setAction(HomeWidget.GO + where).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        return PendingIntent.getActivity(c, 0, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }
}
