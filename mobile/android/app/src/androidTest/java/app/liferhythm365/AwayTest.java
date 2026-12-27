package app.liferhythm365;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationManager;
import android.app.UiAutomation;
import android.app.job.JobInfo;
import android.app.job.JobScheduler;
import android.content.ContentResolver;
import android.content.ContentUris;
import android.content.ContentValues;
import android.content.Context;
import android.net.Uri;
import android.os.Build;
import android.provider.CalendarContract;
import android.provider.CalendarContract.Attendees;
import android.provider.CalendarContract.Calendars;
import android.provider.CalendarContract.Events;
import android.service.notification.StatusBarNotification;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import java.io.File;
import java.time.LocalDate;
import java.time.LocalTime;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import org.json.JSONObject;
import org.junit.After;
import org.junit.Assume;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;

/** 앱이 닫혀 있는 동안 하는 일을 폰에 실제로 맡겨 봄: 워치 기록을 받으러 갈 때 · 알림 · 내일 겹침(달력 읽기) · 키 사본 */
@RunWith(AndroidJUnit4.class)
public class AwayTest {

    private static final String SECRET = "SECRET 회식";
    final Context app = InstrumentationRegistry.getInstrumentation().getTargetContext();
    private final LocalDate today = LocalDate.now();
    private final int now = LocalTime.now().toSecondOfDay() / 60;
    private NotificationManager shade;

    @Before
    public void start() {
        Assume.assumeTrue("자정 앞뒤에는 날짜가 바뀌어 확인할 수 없음", now > 30 && now < 23 * 60);
        shade = app.getSystemService(NotificationManager.class);
        allow();
        end();
    }

    @After
    public void end() {
        new File(app.getNoBackupFilesDir(), "widget.json").delete();
        shade.cancelAll();
        app.getSystemService(JobScheduler.class).cancel(WatchJob.ID);
    }

    void allow() {
        if (Build.VERSION.SDK_INT >= 33) InstrumentationRegistry.getInstrumentation().getUiAutomation().grantRuntimePermission(app.getPackageName(), Manifest.permission.POST_NOTIFICATIONS);
    }

    /** set: 받기 · 알림 설정, run: 오늘 러닝 시각, more: 오늘 요약에 더할 것 */
    private void snap(String set, String run, String more) throws Exception {
        String day = "aim:360,body:[0,0,0],slots:[]";
        JSONObject days = new JSONObject().put(today.toString(), new JSONObject("{" + day + ",run:{cat:'이지런',km:8,pace:'6:20',time:'" + run + "',line:'8km 편하게',race:''}" + more + "}")).put(today.plusDays(1).toString(), new JSONObject("{" + day + ",run:{cat:'인터벌',km:10,pace:'4:50',time:'18:00~19:00',line:'1km × 5',race:''}}"));
        HomeWidget.store(app).put(new JSONObject("{" + set + "}").put("days", days).toString(), "", 0);
    }

    private static String span(int from) {
        return WidgetModel.hm(from) + "~" + WidgetModel.hm(from + 50);
    }

    List<StatusBarNotification> shown() throws InterruptedException {
        Thread.sleep(400);
        List<StatusBarNotification> out = new ArrayList<>();
        for (StatusBarNotification n : shade.getActiveNotifications()) if (n.getId() >= 5511 && n.getId() <= 5513) out.add(n);
        return out;
    }

    static String text(StatusBarNotification n) {
        return n.getNotification().extras.getCharSequence(Notification.EXTRA_TITLE) + " | " + n.getNotification().extras.getCharSequence(Notification.EXTRA_TEXT);
    }

    @Test
    public void 받으러_갈_때를_맡기고_끄면_거둠() throws Exception {
        JobScheduler jobs = app.getSystemService(JobScheduler.class);
        snap("away:{src:garmin,athlete:'',save:false,hrv:true}", span(now), "");
        WidgetModel m = HomeWidget.store(app).model(today, now);
        WatchJob.plan(app, m, new JSONObject());
        JobInfo job = jobs.getPendingJob(WatchJob.ID);
        assertNotNull(job);
        long at = job.getExtras().getLong("at"), here = System.currentTimeMillis();
        assertTrue(job.isPersisted() && at > here - 120000 && at < here + 36 * 3600000L);
        assertEquals(WatchJob.class.getName(), job.getService().getClassName());
        assertEquals(at, WatchJob.info(app).getLong("next"));
        WatchJob.plan(app, m, new JSONObject());
        assertEquals(at, jobs.getPendingJob(WatchJob.ID).getExtras().getLong("at"));
        HomeWidget.refresh(app); // 이 시험에서는 놓여 있는 위젯이 없음
        if (HomeWidget.ids(app).length == 0) assertNull(jobs.getPendingJob(WatchJob.ID));
        WatchJob.plan(app, m, new JSONObject());
        WatchJob.plan(app, null, new JSONObject());
        assertNull(jobs.getPendingJob(WatchJob.ID));
    }

    @Test
    public void 러닝_시작_전에_한_번_알리고_뛰면_치움() throws Exception {
        snap("notice:{run:30}", span(now + 10), "");
        HomeWidget.refresh(app);
        List<StatusBarNotification> one = shown();
        assertEquals(1, one.size());
        assertEquals("🏃 " + WidgetModel.hm(now + 10) + " 이지런 8km | 6:20 · 8km 편하게", text(one.get(0)));
        assertTrue(one.get(0).getNotification().contentIntent != null && one.get(0).getNotification().getTimeoutAfter() > 0);
        shade.cancelAll(); // 밀어서 지운 알림은 다시 뜨지 않음
        HomeWidget.refresh(app);
        assertEquals(0, shown().size());
        snap("notice:{run:30}", span(now + 20), ""); // 시각을 옮기면 새 시각으로 다시
        HomeWidget.refresh(app);
        assertEquals(1, shown().size());
        snap("notice:{run:30}", span(now + 20), ",ran:true,did:{km:8,pace:'',time:''}");
        HomeWidget.refresh(app);
        assertEquals(0, shown().size());
    }

    @Test
    public void 저녁_마감은_마감하면_치움() throws Exception {
        snap("notice:{close:" + (now - 1) + "}", "", "");
        HomeWidget.refresh(app);
        List<StatusBarNotification> one = shown();
        assertEquals(1, one.size());
        assertTrue(text(one.get(0)), text(one.get(0)).startsWith("🌙 하루를 마감할 시간이에요 | 오늘 습관 "));
        snap("notice:{close:" + (now - 1) + "}", "", ",shut:['21:10','" + today + "',false]");
        HomeWidget.refresh(app);
        assertEquals(0, shown().size());
    }

    @Test
    public void 시험_알림은_다음_러닝을_보여_줌() throws Exception {
        assertTrue(Notices.sample(app)); // 앱을 처음 열어 아직 요약이 없을 때
        assertEquals(1, shown().size());
        snap("", span(now + 60), "");
        assertTrue(Notices.sample(app));
        assertTrue(text(shown().get(0)).contains(WidgetModel.hm(now + 60) + " 이지런 8km"));
    }

    /** 이 시험에서만 셸의 권한으로 시험용 달력을 만들고, 끝나면 달력째 지움 */
    @Test
    public void 내일_러닝과_겹치면_일정_이름_없이_알림() throws Exception {
        Assume.assumeTrue(Build.VERSION.SDK_INT >= 29);
        UiAutomation shell = InstrumentationRegistry.getInstrumentation().getUiAutomation();
        shell.adoptShellPermissionIdentity(Manifest.permission.READ_CALENDAR, Manifest.permission.WRITE_CALENDAR);
        ContentResolver r = app.getContentResolver();
        Uri mine = Calendars.CONTENT_URI.buildUpon().appendQueryParameter(CalendarContract.CALLER_IS_SYNCADAPTER, "true").appendQueryParameter(Calendars.ACCOUNT_NAME, "swing-away").appendQueryParameter(Calendars.ACCOUNT_TYPE, CalendarContract.ACCOUNT_TYPE_LOCAL).build();
        LocalDate d = today.plusDays(1);
        ZoneId zone = ZoneId.systemDefault();
        long six = d.atTime(18, 10).atZone(zone).toInstant().toEpochMilli(), hour = 3600000L, id = 0;
        try {
            ContentValues v = new ContentValues();
            v.put(Calendars.ACCOUNT_NAME, "swing-away");
            v.put(Calendars.ACCOUNT_TYPE, CalendarContract.ACCOUNT_TYPE_LOCAL);
            v.put(Calendars.NAME, "swing-away");
            v.put(Calendars.CALENDAR_DISPLAY_NAME, "SWing 시험");
            v.put(Calendars.CALENDAR_COLOR, 0xFF2563EB);
            v.put(Calendars.CALENDAR_ACCESS_LEVEL, Calendars.CAL_ACCESS_OWNER);
            v.put(Calendars.OWNER_ACCOUNT, "swing-away");
            v.put(Calendars.VISIBLE, 1);
            v.put(Calendars.SYNC_EVENTS, 1);
            id = ContentUris.parseId(r.insert(mine, v));
            JSONObject cal = new JSONObject("{ids:['" + id + "'],mute:[],done:{}}");
            event(r, id, SECRET, six - 10 * hour, null, 0, "");
            event(r, id, "거절한 회식", six, null, Attendees.ATTENDEE_STATUS_DECLINED, "");
            event(r, id, "앱이 넣은 운동 자리", six, null, 0, "[SWing run:" + d + "]");
            assertEquals(1, Clash.read(r, cal, d, zone).size());
            assertFalse(Clash.on(Clash.read(r, cal, d, zone), cal, d, 18 * 60, 19 * 60, System.currentTimeMillis(), zone));
            long weekly = event(r, id, SECRET, six - 7 * 24 * hour, "FREQ=WEEKLY;COUNT=3", 0, "");
            List<Clash.Event> got = Clash.read(r, cal, d, zone);
            assertEquals(2, got.size());
            Clash.Event one = got.get(0).series.isEmpty() ? got.get(1) : got.get(0);
            assertEquals(weekly + "@" + six + " " + weekly + " " + SECRET, one.key + " " + one.series + " " + one.title);
            assertTrue(Clash.on(got, cal, d, 18 * 60, 19 * 60, System.currentTimeMillis(), zone));
            assertEquals(0, Clash.read(r, new JSONObject("{ids:['" + (id + 1000) + "']}"), d, zone).size());

            // 저녁이 된 것으로 하고 알림까지
            snap("notice:{clash:" + (now - 1) + "},cal:" + cal, "", "");
            HomeWidget.refresh(app);
            List<StatusBarNotification> list = shown();
            assertEquals(1, list.size());
            assertEquals("📅 내일 러닝이 다른 일정과 겹쳐요 | 내일 18:00~19:00 인터벌 10km. 눌러서 다른 날로 옮기거나 조정안을 받아 보세요.", text(list.get(0)));
            assertFalse(list.get(0).getNotification().toString().contains("SECRET") || new JSONObject(HomeWidget.store(app).taps().toString()).toString().contains("SECRET"));

            // 앱에서 '그대로 뛰기'라고 답한 일정이면 조용히
            end();
            snap("notice:{clash:" + (now - 1) + "},cal:{ids:['" + id + "'],mute:[],done:{'" + d + "':['" + one.key + "']}}", "", "");
            HomeWidget.refresh(app);
            assertEquals(0, shown().size());

            // 종일 일정은 UTC 자정으로 적힘: 앞뒤 날과 헷갈리지 않아야 함
            long night = d.atStartOfDay().toInstant(ZoneOffset.UTC).toEpochMilli();
            JSONObject done = new JSONObject("{ids:['" + id + "'],mute:['" + weekly + "'],done:{}}");
            allDay(r, id, "부산 출장", night + 24 * hour);
            assertFalse(Clash.on(Clash.read(r, done, d, zone), done, d, 18 * 60, 19 * 60, System.currentTimeMillis(), zone));
            allDay(r, id, "부산 출장", night);
            assertTrue(Clash.on(Clash.read(r, done, d, zone), done, d, 18 * 60, 19 * 60, System.currentTimeMillis(), zone));
        } finally {
            if (id > 0) r.delete(ContentUris.withAppendedId(mine, id), null, null);
            shell.dropShellPermissionIdentity();
        }
    }

    private static long event(ContentResolver r, long calendar, String title, long start, String rule, int answer, String about) {
        ContentValues v = new ContentValues();
        v.put(Events.CALENDAR_ID, calendar);
        v.put(Events.TITLE, title);
        v.put(Events.DESCRIPTION, about);
        v.put(Events.DTSTART, start);
        if (rule == null) v.put(Events.DTEND, start + 3600000L);
        else {
            v.put(Events.RRULE, rule);
            v.put(Events.DURATION, "PT1H");
        }
        v.put(Events.EVENT_TIMEZONE, ZoneId.systemDefault().getId());
        long id = ContentUris.parseId(r.insert(Events.CONTENT_URI, v));
        if (answer == 0) return id;
        ContentValues me = new ContentValues();
        me.put(Attendees.EVENT_ID, id);
        me.put(Attendees.ATTENDEE_EMAIL, "swing-away");
        me.put(Attendees.ATTENDEE_RELATIONSHIP, Attendees.RELATIONSHIP_ATTENDEE);
        me.put(Attendees.ATTENDEE_TYPE, Attendees.TYPE_REQUIRED);
        me.put(Attendees.ATTENDEE_STATUS, answer);
        r.insert(Attendees.CONTENT_URI, me);
        return id;
    }

    private static void allDay(ContentResolver r, long calendar, String title, long day) {
        ContentValues v = new ContentValues();
        v.put(Events.CALENDAR_ID, calendar);
        v.put(Events.TITLE, title);
        v.put(Events.DTSTART, day);
        v.put(Events.DTEND, day + 24 * 3600000L);
        v.put(Events.ALL_DAY, 1);
        v.put(Events.EVENT_TIMEZONE, "UTC");
        r.insert(Events.CONTENT_URI, v);
    }

    @Test
    public void 키_사본은_Garmin_키와_따로_둠() throws Exception {
        KeyVault mine = new KeyVault(app, "intervals"), garmin = new KeyVault(app, "garmin");
        garmin.clear();
        mine.clear();
        mine.save("iv-key");
        assertEquals("iv-key|", mine.read() + "|" + garmin.read());
        garmin.save("g-key");
        mine.clear();
        assertEquals("|g-key", mine.read() + "|" + garmin.read());
        garmin.clear();
    }
}
