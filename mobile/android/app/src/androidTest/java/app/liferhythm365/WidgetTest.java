package app.liferhythm365;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;

import android.app.Instrumentation;
import android.app.UiAutomation;
import android.appwidget.AppWidgetHost;
import android.appwidget.AppWidgetHostView;
import android.appwidget.AppWidgetManager;
import android.content.ComponentName;
import android.content.Context;
import android.content.res.Configuration;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Rect;
import android.graphics.drawable.Drawable;
import android.graphics.drawable.GradientDrawable;
import android.os.Bundle;
import android.os.Parcel;
import android.os.ParcelFileDescriptor;
import android.text.Layout;
import android.util.SizeF;
import android.view.View;
import android.view.ViewGroup;
import android.widget.FrameLayout;
import android.widget.RemoteViews;
import android.widget.TextView;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.Callable;
import java.util.concurrent.atomic.AtomicReference;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;

/** 홈 화면 위젯을 폰에서 실제로 그려 보고 눌러 봄. 그린 그림은 앱 폴더 files/widget에 남음 */
@RunWith(AndroidJUnit4.class)
public class WidgetTest {

    private final Instrumentation run = InstrumentationRegistry.getInstrumentation();
    private final Context app = run.getTargetContext();

    private static JSONObject nice() throws Exception {
        try (InputStream in = WidgetTest.class.getResourceAsStream("/widget-cases.json")) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] part = new byte[8192];
            for (int n; (n = in.read(part)) > 0; ) out.write(part, 0, n);
            JSONArray all = new JSONArray(out.toString("UTF-8"));
            return all.getJSONObject(all.length() - 1);
        }
    }

    private static Bundle size(int w, int h) {
        Bundle b = new Bundle();
        b.putInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, w);
        b.putInt(AppWidgetManager.OPTION_APPWIDGET_MAX_WIDTH, w);
        b.putInt(AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT, h);
        b.putInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT, h);
        return b;
    }

    /** 홈 화면(AppWidgetHostView)이 고르는 방법: 들어가는 것 가운데 가장 가까운 크기 */
    private static RemoteViews pick(Map<SizeF, RemoteViews> all, int w, int h) {
        SizeF best = null;
        for (SizeF s : all.keySet()) if (s.getWidth() < w + 1 && s.getHeight() < h + 1 && (best == null || far(s, w, h) < far(best, w, h))) best = s;
        return all.get(best);
    }

    private static double far(SizeF s, int w, int h) {
        return Math.hypot(s.getWidth() - w, s.getHeight() - h);
    }

    private static boolean shown(View v) {
        for (View at = v; ; at = (View) at.getParent()) {
            if (at.getVisibility() != View.VISIBLE) return false;
            if (!(at.getParent() instanceof View)) return true;
        }
    }

    private static void all(View v, List<View> into) {
        into.add(v);
        if (v instanceof ViewGroup) for (int i = 0; i < ((ViewGroup) v).getChildCount(); i++) all(((ViewGroup) v).getChildAt(i), into);
    }

    /** 글자가 잘리거나 칸 밖으로 나가지 않는지, 누르는 곳이 충분히 큰지. 잘려도 되는 긴 제목은 loose */
    private static List<String> trouble(View root, float dp, List<Integer> loose) {
        List<String> bad = new ArrayList<>();
        List<View> list = new ArrayList<>();
        all(root, list);
        for (View v : list) {
            if (!shown(v)) continue;
            Rect r = new Rect(0, 0, v.getWidth(), v.getHeight());
            ((ViewGroup) root).offsetDescendantRectToMyCoords(v, r);
            if (r.left < 0 || r.top < 0 || r.right > root.getWidth() || r.bottom > root.getHeight()) bad.add("밖으로 나감 " + name(v) + r);
            if (v.isClickable() && (v.getHeight() < 33 * dp || v.getWidth() < 35 * dp)) bad.add("누를 곳이 작음 " + name(v) + Math.round(v.getWidth() / dp) + "x" + Math.round(v.getHeight() / dp));
            if (!(v instanceof TextView)) continue;
            TextView t = (TextView) v;
            Layout l = t.getLayout();
            if (t.length() == 0 || l == null) continue;
            if (t.getTextSize() < 11 * dp - 0.5) bad.add("글자가 작음 " + name(v));
            if (l.getHeight() + t.getCompoundPaddingTop() + t.getCompoundPaddingBottom() > t.getHeight() + 1.5 * dp) bad.add("세로로 잘림 " + name(v) + t.getText());
            for (int i = 0; i < l.getLineCount(); i++) if (l.getEllipsisCount(i) > 0 && !loose.contains(v.getId())) bad.add("줄임표 " + name(v) + t.getText());
        }
        return bad;
    }

    private static String name(View v) {
        try {
            return v.getId() == View.NO_ID ? v.getClass().getSimpleName() + " " : v.getResources().getResourceEntryName(v.getId()) + " ";
        } catch (RuntimeException e) {
            return "? ";
        }
    }

    private static final List<Integer> LONG = Arrays.asList(R.id.w_run_line, R.id.w_now_next, R.id.w_now_title, R.id.w_sub, R.id.w_sub_clear, R.id.w_sub_under, R.id.w_book);

    private List<String> draw(String file, RemoteViews views, int w, int h, boolean night, float font) {
        return draw(file, views, w, h, night, font, null);
    }

    /** wall: 뒤에 깔 배경화면. 있으면 비치는 위젯의 글자가 그 위에서 읽히는지도 봄 */
    private List<String> draw(String file, RemoteViews views, int w, int h, boolean night, float font, Drawable wall) {
        AtomicReference<List<String>> out = new AtomicReference<>();
        AtomicReference<Exception> error = new AtomicReference<>();
        run.runOnMainSync(() -> {
            try {
                Context c = look(night, font);
                float dp = c.getResources().getDisplayMetrics().density;
                FrameLayout box = new FrameLayout(c);
                View v = views.apply(c, box);
                box.addView(v, new FrameLayout.LayoutParams(-1, -1));
                box.measure(View.MeasureSpec.makeMeasureSpec(Math.round(w * dp), View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(Math.round(h * dp), View.MeasureSpec.EXACTLY));
                box.layout(0, 0, box.getMeasuredWidth(), box.getMeasuredHeight());
                Bitmap b = Bitmap.createBitmap(box.getWidth(), box.getHeight(), Bitmap.Config.ARGB_8888);
                Canvas on = new Canvas(b);
                if (wall != null) {
                    wall.setBounds(0, 0, b.getWidth(), b.getHeight());
                    wall.draw(on);
                }
                box.draw(on);
                File dir = new File(app.getFilesDir(), "widget");
                dir.mkdirs();
                try (FileOutputStream to = new FileOutputStream(new File(dir, file + ".png"))) {
                    b.compress(Bitmap.CompressFormat.PNG, 100, to);
                }
                List<String> bad = trouble(v, dp, LONG);
                if (wall != null) bad.addAll(faint(box, b, wall, file.contains("-mix-") ? 2 : 3)); // 밝은 곳과 짙은 곳이 섞이면 어느 색도 맞지 않아 둘레의 그림자로 읽음
                out.set(bad);
            } catch (Exception e) {
                error.set(e);
            }
        });
        if (error.get() != null) throw new AssertionError(file, error.get());
        return out.get();
    }

    /** 글자색과 글자 둘레의 색이 너무 비슷한 곳 (명암비 least 미만) */
    private static List<String> faint(View box, Bitmap drawn, Drawable wall, double least) {
        List<View> list = new ArrayList<>();
        all(box, list);
        List<TextView> texts = new ArrayList<>();
        for (View v : list) if (v instanceof TextView && shown(v) && ((TextView) v).length() > 0) texts.add((TextView) v);
        List<Integer> color = new ArrayList<>();
        for (TextView t : texts) {
            color.add(t.getCurrentTextColor());
            t.setTextColor(0); // 글자만 지우고 다시 그리면 글자 뒤에 있던 색(번진 둘레까지)이 남음
        }
        Bitmap bare = Bitmap.createBitmap(drawn.getWidth(), drawn.getHeight(), Bitmap.Config.ARGB_8888);
        Canvas on = new Canvas(bare);
        wall.draw(on);
        box.draw(on);
        List<String> bad = new ArrayList<>();
        for (int i = 0; i < texts.size(); i++) {
            TextView t = texts.get(i);
            Rect r = new Rect(0, 0, t.getWidth(), t.getHeight());
            ((ViewGroup) box).offsetDescendantRectToMyCoords(t, r);
            Layout l = t.getLayout();
            int left = r.left + t.getCompoundPaddingLeft() + (int) l.getLineLeft(0), top = r.top + t.getExtendedPaddingTop(), right = left + (int) l.getLineWidth(0), low = top + l.getLineBottom(0);
            double sum = 0;
            int n = 0;
            for (int x = Math.max(0, left); x < Math.min(bare.getWidth(), right); x += 2) for (int y = Math.max(0, top); y < Math.min(bare.getHeight(), low); y += 2, n++) sum += Color.luminance(bare.getPixel(x, y));
            double back = n == 0 ? 0 : sum / n, ink = Color.luminance(color.get(i)), ratio = (Math.max(back, ink) + 0.05) / (Math.min(back, ink) + 0.05);
            if (ratio < least) bad.add(String.format(java.util.Locale.US, "흐림 %.1f %s%s", ratio, name(t), t.getText()));
        }
        return bad;
    }

    private Context look(boolean night, float font) {
        Configuration conf = new Configuration(app.getResources().getConfiguration());
        conf.uiMode = (conf.uiMode & ~Configuration.UI_MODE_NIGHT_MASK) | (night ? Configuration.UI_MODE_NIGHT_YES : Configuration.UI_MODE_NIGHT_NO);
        conf.fontScale = font;
        conf.densityDpi = 450; // 5칸이 372dp쯤 되는 큰 폰
        conf.orientation = Configuration.ORIENTATION_PORTRAIT;
        return app.createConfigurationContext(conf);
    }

    @Test
    public void 크기와_시간대마다_잘리지_않게_그려짐() throws Exception {
        JSONObject c = nice(), snap = c.getJSONObject("snap");
        LocalDate thu = LocalDate.parse(c.getString("today"));
        JSONObject ran = new JSONObject(snap.toString()), clash = new JSONObject(snap.toString()), race = new JSONObject(snap.toString());
        ran.getJSONObject("days").getJSONObject(thu.toString()).put("ran", true).put("did", new JSONObject("{km:12.1,pace:'4:32/km',time:'54분 51초'}"));
        clash.getJSONObject("days").getJSONObject(thu.toString()).getJSONObject("run").put("hit", "18:00");
        race.getJSONObject("days").getJSONObject(thu.toString()).getJSONObject("run").put("race", "서울국제마라톤 동마").put("km", 42.2);
        JSONObject off = new JSONObject(snap.toString()).put("books", new JSONArray("[[a,'어떻게 말해야 사람이 움직이는가'],[b,'총 균 쇠']]")).put("book", "a"), one = new JSONObject(snap.toString()).put("books", new JSONArray("[[a,'총 균 쇠']]")).put("book", "a");
        off.getJSONObject("days").getJSONObject(thu.toString()).put("off", "설날 대체공휴일");
        one.getJSONObject("days").getJSONObject(thu.toString()).put("off", "신정");
        List<String> bad = new ArrayList<>();
        Object[][] shots = {
            { "day", snap, thu, 14 * 60 + 20, 372, 650, false, 1f },
            { "day-5x7", snap, thu, 14 * 60 + 20, 372, 562, false, 1f },
            { "morning", snap, thu, 7 * 60 + 10, 372, 650, false, 1f },
            { "evening-dark", ran, thu, 21 * 60 + 10, 372, 650, true, 1f },
            { "clash-dark", clash, thu, 16 * 60, 372, 562, true, 1f },
            { "rest", snap, thu.plusDays(1), 9 * 60, 372, 562, false, 1f },
            { "race", race, thu, 13 * 60, 372, 562, false, 1f },
            { "narrow", clash, thu, 12 * 60 + 30, 320, 600, false, 1f },
            { "small", snap, thu, 14 * 60 + 20, 270, 240, false, 1f },
            { "wide", snap, thu, 14 * 60 + 20, 640, 320, false, 1f },
            { "bigtext", clash, thu, 7 * 60 + 10, 372, 650, false, 1.3f },
            { "bigtext-day", clash, thu, 14 * 60 + 20, 372, 650, true, 1.3f },
            { "slim-evening", ran, thu, 21 * 60 + 10, 336, 600, false, 1f }, // 화면이 360dp인 폰
            { "limit", clash, thu, 14 * 60 + 20, 350, 524, false, 1f }, // 러닝 7일만 빠지는 가장 낮은 높이
            { "limit-evening", ran, thu, 21 * 60 + 10, 350, 524, true, 1f },
            { "off", off, thu, 7 * 60 + 10, 372, 650, false, 1f },
            { "off-slim", off, thu, 14 * 60 + 20, 360, 562, true, 1f }, // 날짜 옆에 쉬는 날 이름이 들어가는 가장 좁은 폭
            { "off-one", one, thu, 14 * 60 + 20, 320, 562, false, 1f },
            { "off-bigtext", off, thu, 14 * 60 + 20, 470, 650, false, 1.3f },
        };
        for (Object[] s : shots) {
            int w = (int) s[4], h = (int) s[5];
            WidgetModel m = new WidgetModel((JSONObject) s[1], null, (LocalDate) s[2], (int) s[3]);
            assertTrue(m.ready());
            for (String t : draw((String) s[0], pick(WidgetViews.each(look((boolean) s[6], (float) s[7]), m, WidgetLook.PLAIN, null), w, h), w, h, (boolean) s[6], (float) s[7])) bad.add(s[0] + ": " + t);
        }
        for (String t : draw("old-5x7", WidgetViews.two(look(false, 1), new WidgetModel(clash, null, thu, 14 * 60 + 20), WidgetLook.PLAIN, null, size(372, 562)), 372, 562, false, 1)) bad.add("old-5x7: " + t); // 안드로이드 11까지
        for (String t : draw("empty", WidgetViews.empty(app, WidgetLook.PLAIN, null), 372, 562, false, 1)) bad.add("empty: " + t);
        assertEquals(String.join("\n", bad), 0, bad.size());
    }

    @Test
    public void 크기별_그림이_저마다_가장_작은_크기에서도_잘리지_않음() throws Exception {
        JSONObject c = nice(), snap = c.getJSONObject("snap");
        LocalDate thu = LocalDate.parse(c.getString("today"));
        snap.getJSONObject("days").getJSONObject(thu.toString()).getJSONObject("run").put("hit", "18:00");
        Map<SizeF, RemoteViews> all = WidgetViews.each(look(false, 1), new WidgetModel(snap, null, thu, 14 * 60 + 20), new WidgetLook(30, 70, WidgetLook.AUTO), false);
        assertEquals(16, all.size());
        List<String> bad = new ArrayList<>();
        for (Map.Entry<SizeF, RemoteViews> one : all.entrySet()) {
            int w = Math.max(320, (int) one.getKey().getWidth()), h = (int) one.getKey().getHeight(); // 폭이 360dp인 폰의 5칸
            for (String t : draw("fit-" + w + "x" + h, one.getValue(), w, h, false, 1)) bad.add(w + "x" + h + ": " + t);
        }
        assertEquals(String.join("\n", bad), 0, bad.size());
        Parcel p = Parcel.obtain(); // 홈 화면에 한꺼번에 넘기는 양. 1MB를 넘으면 안드로이드가 거절함
        new RemoteViews(all).writeToParcel(p, 0);
        int kb = p.dataSize() / 1024;
        p.recycle();
        Bundle b = new Bundle();
        b.putString("넘기는_양", kb + "KB");
        run.sendStatus(2, b);
        assertTrue(kb + "KB", kb < 300);
    }

    /** 배경화면: 흰 벽 · 검은 벽 · 하늘과 풀밭(밝음) · 밤거리(짙고 어수선함) · 위는 밝고 아래는 짙음(폰은 어둡다고 알려 줌). bright는 폰이 알려 주는 값 */
    private static Drawable wall(String name) {
        int[] c = name.equals("white") ? new int[] { 0xFFFFFFFF, 0xFFF5F5F5 } : name.equals("black") ? new int[] { 0xFF000000, 0xFF101010 } : name.equals("sky") ? new int[] { 0xFF9CCBF2, 0xFFE8F3FB, 0xFFCFE3B0, 0xFF9DBF6E } : name.equals("mix") ? new int[] { 0xFFDCDFEA, 0xFF8FAEE6, 0xFF14141C, 0xFF101018 } : new int[] { 0xFF1B2340, 0xFF5B3A6E, 0xFFB0603F, 0xFF2A1E2E };
        return new GradientDrawable(name.equals("night") ? GradientDrawable.Orientation.TL_BR : GradientDrawable.Orientation.TOP_BOTTOM, c);
    }

    @Test
    public void 배경화면이_비쳐도_글자가_읽힘() throws Exception {
        JSONObject c = nice(), snap = c.getJSONObject("snap");
        LocalDate thu = LocalDate.parse(c.getString("today"));
        snap.getJSONObject("days").getJSONObject(thu.toString()).getJSONObject("run").put("hit", "18:00");
        List<String> bad = new ArrayList<>();
        String walls = InstrumentationRegistry.getArguments().getString("walls", "white,black,sky,night,mix"); // 느린 가상 폰에서는 -e walls sky 처럼 나눠서
        for (String wall : walls.split(",")) {
            boolean bright = wall.equals("white") || wall.equals("sky");
            String other = bright ? "night" : "day"; // 배경화면과 반대로 고른 색
            for (WidgetLook look : wall.equals("mix") ? new WidgetLook[] { new WidgetLook(0, 100, "auto"), new WidgetLook(0, 40, "auto") } : new WidgetLook[] { new WidgetLook(0, 100, "auto"), new WidgetLook(0, 60, "auto"), new WidgetLook(40, 40, "auto"), new WidgetLook(0, 0, "auto"), new WidgetLook(0, 100, other), new WidgetLook(0, 70, other), new WidgetLook(0, 65, other), new WidgetLook(65, 80, other), new WidgetLook(70, 0, other) })
                for (int now : new int[] { 7 * 60 + 10, 14 * 60 + 20, 21 * 60 + 10 }) {
                    String name = "look-" + wall + "-" + look.back + "-" + look.card + "-" + look.tone + "-" + now / 60;
                    for (String t : draw(name, pick(WidgetViews.each(look(false, 1), new WidgetModel(snap, null, thu, now), look, bright), 372, 650), 372, 650, false, 1, wall(wall))) bad.add(name + ": " + t);
                }
            if (wall.equals("mix")) continue;
            for (String t : draw("look-empty-" + wall, WidgetViews.empty(app, new WidgetLook(0, 0, "auto"), bright), 372, 562, false, 1, wall(wall))) bad.add("empty-" + wall + ": " + t);
        }
        assertEquals(String.join("\n", bad), 0, bad.size());
    }

    /* ---------- 진짜 위젯 자리에 놓고 눌러 보기 ---------- */

    private void shell(String cmd) throws Exception {
        UiAutomation ui = run.getUiAutomation();
        try (ParcelFileDescriptor fd = ui.executeShellCommand(cmd); FileInputStream in = new FileInputStream(fd.getFileDescriptor())) {
            while (in.read() >= 0) continue;
        }
    }

    private <T> T main(Callable<T> job) throws Exception {
        AtomicReference<T> out = new AtomicReference<>();
        AtomicReference<Exception> error = new AtomicReference<>();
        run.runOnMainSync(() -> {
            try {
                out.set(job.call());
            } catch (Exception e) {
                error.set(e);
            }
        });
        if (error.get() != null) throw error.get();
        return out.get();
    }

    private void until(String what, Callable<Boolean> ok) throws Exception {
        for (int i = 0; i < 300; i++) {
            if (main(ok)) return;
            Thread.sleep(200);
        }
        throw new AssertionError("기다려도 되지 않음: " + what);
    }

    private static String text(View v, int id) {
        TextView t = v.findViewById(id);
        return t == null ? "" : t.getText().toString();
    }

    /** 창에 붙이지 않은 화면이라 isShown()은 늘 거짓 */
    private static boolean seen(View v, int id) {
        View one = v.findViewById(id);
        return one != null && one.getVisibility() == View.VISIBLE;
    }

    @Test
    public void 놓고_누르면_앱을_열지_않고_바뀜() throws Exception {
        File file = new File(app.getNoBackupFilesDir(), "widget.json");
        file.delete();
        JSONObject c = nice(), days = c.getJSONObject("snap").getJSONObject("days"), shifted = new JSONObject();
        LocalDate now = LocalDate.now(), mon = now.minusDays(now.getDayOfWeek().getValue() - 1), from = LocalDate.parse(c.getString("today")).minusDays(3);
        for (int i = 0; i < 7; i++) shifted.put(mon.plusDays(i).toString(), days.getJSONObject(from.plusDays(i).toString()).put("water", 0));
        String snap = c.getJSONObject("snap").put("days", shifted).toString();
        shell("appwidget grantbind --package " + app.getPackageName() + " --user 0");
        AppWidgetManager all = AppWidgetManager.getInstance(app);
        AppWidgetHost host = main(() -> new AppWidgetHost(app, 365));
        int had = HomeWidget.ids(app).length, id = host.allocateAppWidgetId(); // 홈 화면에 이미 놓아 둔 것이 있을 수 있음
        try {
            assertTrue(all.bindAppWidgetIdIfAllowed(id, new ComponentName(app, HomeWidget.class), size(372, 562)));
            assertEquals(had + 1, HomeWidget.ids(app).length);
            AppWidgetHostView v = main(() -> {
                host.startListening();
                AppWidgetHostView view = host.createView(app, id, all.getAppWidgetInfo(id));
                view.measure(View.MeasureSpec.makeMeasureSpec(1000, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(1500, View.MeasureSpec.EXACTLY));
                view.layout(0, 0, 1000, 1500);
                return view;
            });
            until("요약이 없으면 앱을 열어 달라고 함", () -> seen(v, R.id.w_empty) && !seen(v, R.id.w_full));
            HomeWidget.store(app).put(snap, "", 0);
            HomeWidget.refresh(app);
            until("요약을 넘기면 그려짐", () -> text(v, R.id.w_water).equals("0") && !text(v, R.id.w_date).isEmpty() && seen(v, R.id.w_full) && !seen(v, R.id.w_empty));
            float dp = app.getResources().getDisplayMetrics().density, font = app.getResources().getConfiguration().fontScale;
            for (int high : new int[] { 562, 420, 240, 800 }) { // 홈 화면에서 크기를 바꾸면 앱이 다시 그려 주지 않아도 그 크기에 맞게. 폰의 글자 크기에 따라 들어가는 칸이 다름
                int w = Math.round(372 * dp), h = Math.round(high * dp);
                Set<String> want = null, seen = main(() -> {
                    v.measure(View.MeasureSpec.makeMeasureSpec(w, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(h, View.MeasureSpec.EXACTLY));
                    v.layout(0, 0, w, h);
                    Set<String> on = new HashSet<>();
                    for (Map.Entry<String, Integer> one : WidgetViews.ID.entrySet()) if (v.findViewById(one.getValue()).getVisibility() == View.VISIBLE) on.add(one.getKey());
                    return on;
                });
                for (int step : WidgetViews.steps(font, Collections.emptySet())) if (step <= Math.ceil((h - v.getPaddingTop() - v.getPaddingBottom()) / dp)) want = WidgetViews.fit(step, font, Collections.emptySet());
                assertEquals(high + "dp, 글자 " + font, want, seen);
            }
            assertEquals(View.VISIBLE, v.findViewById(R.id.w_days_box).getVisibility());
            for (int i = 1; i <= 3; i++) {
                String want = String.valueOf(i * 250);
                main(() -> v.findViewById(R.id.w_water_more).performClick());
                until("물 " + want, () -> text(v, R.id.w_water).equals(want));
            }
            main(() -> v.findViewById(R.id.w_water_less).performClick());
            until("물을 뺌", () -> text(v, R.id.w_water).equals("500"));
            ViewGroup tiles = v.findViewById(R.id.w_tiles);
            assertNotNull(tiles);
            String was = main(() -> text(((ViewGroup) v.findViewById(R.id.w_tiles)).getChildAt(5), R.id.w_tile_value));
            main(() -> ((ViewGroup) v.findViewById(R.id.w_tiles)).getChildAt(5).findViewById(R.id.w_tile).performClick());
            until("금주를 누르면 바뀜", () -> !text(((ViewGroup) v.findViewById(R.id.w_tiles)).getChildAt(5), R.id.w_tile_value).equals(was));
            String book = text(v, R.id.w_book), pages = text(v, R.id.w_pages);
            main(() -> v.findViewById(R.id.w_book_go).performClick());
            until("책을 누르면 다음 책으로", () -> !text(v, R.id.w_book).equals(book) && seen(v, R.id.w_book_swap));
            main(() -> v.findViewById(R.id.w_pages_more).performClick());
            until("쪽수를 더함", () -> !text(v, R.id.w_pages).equals(pages));
            JSONArray taps = HomeWidget.store(app).taps().getJSONArray("taps");
            assertEquals("[water,water,water,water,sober,book,pages]", kinds(taps));
            assertEquals(taps.getJSONObject(5).getString("v"), taps.getJSONObject(6).getString("b")); // 쪽수는 방금 고른 책에
            assertEquals(now.toString(), taps.getJSONObject(0).getString("d"));
        } finally {
            main(() -> {
                host.stopListening();
                host.deleteHost();
                return null;
            });
            file.delete();
        }
    }

    private static String kinds(JSONArray taps) throws Exception {
        List<String> out = new ArrayList<>();
        for (int i = 0; i < taps.length(); i++) out.add(taps.getJSONObject(i).getString("k"));
        return "[" + String.join(",", out) + "]";
    }
}
