package app.liferhythm365;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import android.Manifest;
import android.app.PendingIntent;
import android.app.UiAutomation;
import android.content.ComponentName;
import android.content.ContentResolver;
import android.content.ContentUris;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.os.ParcelFileDescriptor;
import android.provider.CalendarContract;
import android.provider.CalendarContract.Attendees;
import android.provider.CalendarContract.Calendars;
import android.provider.CalendarContract.Events;
import android.provider.MediaStore;
import androidx.core.content.FileProvider;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.time.LocalDate;
import java.util.HashSet;
import java.util.Random;
import java.util.Set;
import org.json.JSONArray;
import org.junit.After;
import org.junit.Assume;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;

/** 폰(또는 에뮬레이터) 안에서만 확인할 수 있는 것: 키 보관 · 다운로드 폴더 저장 · 공유할 파일 주소 · 공유 창에서 고른 앱 · 달력에서 거절한 일정. ./gradlew :app:connectedDebugAndroidTest */
@RunWith(AndroidJUnit4.class)
public class PhoneTest {

    private static final String KEY = "test-key-가나다-0123456789";
    private final Context app = InstrumentationRegistry.getInstrumentation().getTargetContext();
    private KeyVault vault;
    private OutFiles files;

    @Before
    public void start() {
        vault = new KeyVault(app, "garmin");
        vault.clear();
        files = new OutFiles(app);
    }

    @After
    public void end() {
        vault.clear();
        files.tidy();
    }

    private static byte[] all(InputStream in) throws IOException {
        try (InputStream from = in) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] part = new byte[8192];
            int n;
            while ((n = from.read(part)) > 0) out.write(part, 0, n);
            return out.toByteArray();
        }
    }

    private String prefsFile() throws IOException {
        File f = new File(app.getApplicationInfo().dataDir, "shared_prefs/garmin.xml");
        return f.exists() ? new String(all(new FileInputStream(f)), StandardCharsets.UTF_8) : "";
    }

    @Test
    public void 키는_암호문으로만_저장되고_다시_읽힘() throws Exception {
        assertEquals("", vault.read());
        vault.save(KEY);
        assertEquals(KEY, vault.read());
        assertEquals(KEY, new KeyVault(app, "garmin").read());
        assertEquals(LocalDate.now().toString(), vault.since());
        assertTrue(prefsFile().contains("name=\"key\""));
        assertFalse(prefsFile().contains("test-key"));
        String first = prefsFile();
        vault.save(KEY);
        assertFalse("같은 키라도 암호문은 매번 달라야 함", first.equals(prefsFile()));
        vault.save("other");
        assertEquals("other", vault.read());
    }

    @Test
    public void 키를_지우거나_암호문이_깨지면_빈_글자() throws Exception {
        vault.save(KEY);
        app.getSharedPreferences("garmin", Context.MODE_PRIVATE).edit().putString("key", "AAAAAAAAAAAAAAAAAAAAAAAAAAAA").commit();
        assertEquals("", vault.read());
        vault.save(KEY);
        vault.clear();
        assertEquals("", vault.read());
        assertEquals("", vault.since());
        assertFalse(prefsFile().contains("name=\"key\""));
    }

    @Test
    public void 나눠_받은_파일이_다운로드_폴더에_그대로_저장됨() throws Exception {
        Assume.assumeTrue(Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q);
        byte[] data = new byte[900_001];
        new Random(5).nextBytes(data);
        String name = "SWing_시험_" + System.nanoTime() + ".json", id = files.begin(name, "application/json");
        for (int at = 0; at < data.length; at += 393_216) files.write(id, java.util.Arrays.copyOfRange(data, at, Math.min(data.length, at + 393_216)));
        files.save(id);
        ContentResolver r = app.getContentResolver();
        String[] want = { MediaStore.MediaColumns._ID, MediaStore.MediaColumns.RELATIVE_PATH, MediaStore.MediaColumns.IS_PENDING, MediaStore.MediaColumns.SIZE };
        try (Cursor c = r.query(MediaStore.Downloads.EXTERNAL_CONTENT_URI, want, MediaStore.MediaColumns.DISPLAY_NAME + "=?", new String[] { name }, null)) {
            assertEquals(1, c.getCount());
            assertTrue(c.moveToFirst());
            assertEquals(Environment.DIRECTORY_DOWNLOADS + "/", c.getString(1));
            assertEquals(0, c.getInt(2));
            assertEquals(data.length, c.getLong(3));
            Uri saved = Uri.withAppendedPath(MediaStore.Downloads.EXTERNAL_CONTENT_URI, c.getString(0));
            assertArrayEquals(data, all(r.openInputStream(saved)));
            r.delete(saved, null, null);
        }
        assertFalse("임시 파일은 지워져야 함", new File(app.getCacheDir(), "out/" + id).exists());
    }

    @Test
    public void 지운_파일의_이름이_목록에_남아_있어도_다시_저장됨() throws Exception {
        Assume.assumeTrue(Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q);
        String base = "SWing_시험_" + System.nanoTime();
        for (int i = 0; i < 2; i++) {
            String id = files.begin(base + ".json", "application/json");
            files.write(id, ("{\"n\":" + i + "}").getBytes(StandardCharsets.UTF_8));
            files.save(id);
            // 셸로 지우면 파일만 없어지고 목록은 남음
            if (i == 0) all(new ParcelFileDescriptor.AutoCloseInputStream(InstrumentationRegistry.getInstrumentation().getUiAutomation().executeShellCommand("rm /sdcard/Download/" + base + ".json")));
        }
        ContentResolver r = app.getContentResolver();
        String[] want = { MediaStore.MediaColumns._ID, MediaStore.MediaColumns.DISPLAY_NAME };
        int read = 0;
        try (Cursor c = r.query(MediaStore.Downloads.EXTERNAL_CONTENT_URI, want, MediaStore.MediaColumns.DISPLAY_NAME + " LIKE ?", new String[] { base + "%" }, null)) {
            while (c.moveToNext()) {
                Uri one = Uri.withAppendedPath(MediaStore.Downloads.EXTERNAL_CONTENT_URI, c.getString(0));
                try {
                    if ("{\"n\":1}".equals(new String(all(r.openInputStream(one)), StandardCharsets.UTF_8))) read++;
                } catch (IOException gone) {
                    // 셸로 지운 첫 파일
                }
                r.delete(one, null, null);
            }
        }
        assertTrue("두 번째 저장이 온전히 남아야 함", read >= 1); // 이름이 부딪히면 같은 내용이 원래 이름과 시각 붙은 이름으로 둘 남을 수 있음
    }

    @Test
    public void 공유할_임시_파일은_다른_앱이_읽을_수_있고_하루_뒤에_정리됨() throws Exception {
        // 화면(lr365-native-bridge-addon)이 @capacitor/filesystem으로 쓰는 자리: cache/out/<번호>/<파일 이름>
        File place = new File(app.getCacheDir(), "out/test" + System.nanoTime()), file = new File(place, "SWing_내서재_2026-12-25.csv");
        assertTrue(place.mkdirs());
        try (FileOutputStream out = new FileOutputStream(file)) {
            out.write("{\"a\":1}".getBytes(StandardCharsets.UTF_8));
        }
        Uri give = FileProvider.getUriForFile(app, app.getPackageName() + ".fileprovider", file);
        assertEquals("content", give.getScheme());
        assertEquals("SWing_내서재_2026-12-25.csv", give.getLastPathSegment());
        assertEquals("{\"a\":1}", new String(all(app.getContentResolver().openInputStream(give)), StandardCharsets.UTF_8));
        files.tidy();
        assertTrue("받는 앱이 읽는 중일 수 있어 바로 지우지 않음", file.exists());
        assertTrue(place.setLastModified(System.currentTimeMillis() - 25L * 60 * 60 * 1000));
        files.tidy();
        assertFalse("하루가 지나면 정리", place.exists());
    }

    @Test
    public void 공유_창에서_고른_앱_신호를_받음() throws Exception {
        SharePick pick = new SharePick();
        pick.start(app);
        try {
            // @capacitor/share와 같은 신호: 받는 앱을 적지 않고, 고른 앱은 안드로이드가 나중에 채워 넣음
            int flags = PendingIntent.FLAG_UPDATE_CURRENT;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) flags |= PendingIntent.FLAG_MUTABLE;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) flags |= PendingIntent.FLAG_ALLOW_UNSAFE_IMPLICIT_INTENT;
            PendingIntent signal = PendingIntent.getBroadcast(app, 0, new Intent(Intent.EXTRA_CHOSEN_COMPONENT), flags);
            long since = System.currentTimeMillis();
            assertEquals("", pick.since(since));
            signal.send(app, 0, new Intent().putExtra(Intent.EXTRA_CHOSEN_COMPONENT, new ComponentName("com.example.drive", "Save")));
            for (int i = 0; i < 100 && pick.since(since).isEmpty(); i++) Thread.sleep(100);
            assertEquals("com.example.drive", pick.since(since));
            assertEquals("예전에 고른 것은 치지 않음", "", pick.since(System.currentTimeMillis() + 1000));
        } finally {
            pick.stop(app);
        }
    }

    private static final long HOUR = 60L * 60 * 1000;

    /** answer: 내 참석 응답 (0이면 참석자 없는 내 일정) */
    private long event(ContentResolver r, long calendar, String title, long start, String rule, int answer) {
        ContentValues v = new ContentValues();
        v.put(Events.CALENDAR_ID, calendar);
        v.put(Events.TITLE, title);
        v.put(Events.DTSTART, start);
        if (rule == null) v.put(Events.DTEND, start + HOUR);
        else {
            v.put(Events.RRULE, rule);
            v.put(Events.DURATION, "PT1H");
        }
        v.put(Events.EVENT_TIMEZONE, "Asia/Seoul");
        long id = ContentUris.parseId(r.insert(Events.CONTENT_URI, v));
        if (answer == 0) return id;
        ContentValues me = new ContentValues();
        me.put(Attendees.EVENT_ID, id);
        me.put(Attendees.ATTENDEE_EMAIL, "swing-test");
        me.put(Attendees.ATTENDEE_RELATIONSHIP, Attendees.RELATIONSHIP_ATTENDEE);
        me.put(Attendees.ATTENDEE_TYPE, Attendees.TYPE_REQUIRED);
        me.put(Attendees.ATTENDEE_STATUS, answer);
        r.insert(Attendees.CONTENT_URI, me);
        return id;
    }

    private static Set<String> set(JSONArray a) throws Exception {
        Set<String> out = new HashSet<>();
        for (int i = 0; i < a.length(); i++) out.add(a.getString(i));
        return out;
    }

    /** 이 시험에서만 셸의 권한으로 시험용 달력을 만들고, 끝나면 달력째 지움. 앱 자체에는 달력을 고치는 권한이 없음 */
    @Test
    public void 달력에서_내가_거절한_일정의_번호와_시각만_골라냄() throws Exception {
        Assume.assumeTrue(Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q);
        UiAutomation shell = InstrumentationRegistry.getInstrumentation().getUiAutomation();
        shell.adoptShellPermissionIdentity(Manifest.permission.READ_CALENDAR, Manifest.permission.WRITE_CALENDAR);
        ContentResolver r = app.getContentResolver();
        Uri mine = Calendars.CONTENT_URI.buildUpon().appendQueryParameter(CalendarContract.CALLER_IS_SYNCADAPTER, "true").appendQueryParameter(Calendars.ACCOUNT_NAME, "swing-test").appendQueryParameter(Calendars.ACCOUNT_TYPE, CalendarContract.ACCOUNT_TYPE_LOCAL).build();
        long calendar = 0;
        try {
            ContentValues v = new ContentValues();
            v.put(Calendars.ACCOUNT_NAME, "swing-test");
            v.put(Calendars.ACCOUNT_TYPE, CalendarContract.ACCOUNT_TYPE_LOCAL);
            v.put(Calendars.NAME, "swing-test");
            v.put(Calendars.CALENDAR_DISPLAY_NAME, "SWing 시험");
            v.put(Calendars.CALENDAR_COLOR, 0xFF2563EB);
            v.put(Calendars.CALENDAR_ACCESS_LEVEL, Calendars.CAL_ACCESS_OWNER);
            v.put(Calendars.OWNER_ACCOUNT, "swing-test");
            v.put(Calendars.VISIBLE, 1);
            v.put(Calendars.SYNC_EVENTS, 1);
            calendar = ContentUris.parseId(r.insert(mine, v));
            long now = System.currentTimeMillis() / HOUR * HOUR, day = 24 * HOUR;
            Set<String> before = set(Declined.between(r, now, now + 7 * day));
            long no = event(r, calendar, "거절한 회의", now + day, null, Attendees.ATTENDEE_STATUS_DECLINED);
            event(r, calendar, "참석하는 회의", now + day, null, Attendees.ATTENDEE_STATUS_ACCEPTED);
            event(r, calendar, "아직 답하지 않은 회의", now + day, null, Attendees.ATTENDEE_STATUS_INVITED);
            event(r, calendar, "내 일정", now + day, null, 0);
            event(r, calendar, "범위 밖에서 거절한 회의", now + 20 * day, null, Attendees.ATTENDEE_STATUS_DECLINED);
            long series = event(r, calendar, "거절한 반복 회의", now + 2 * day, "FREQ=DAILY;INTERVAL=3;COUNT=5", Attendees.ATTENDEE_STATUS_DECLINED);
            Set<String> got = set(Declined.between(r, now, now + 7 * day)), want = new HashSet<>();                    // 반복 회의는 2 · 5 · 8일 뒤라 앞의 두 번만
            got.removeAll(before);
            want.add(no + "@" + (now + day));
            want.add(series + "@" + (now + 2 * day));
            want.add(series + "@" + (now + 5 * day));
            assertEquals(want, got);
        } finally {
            if (calendar > 0) r.delete(ContentUris.withAppendedId(mine, calendar), null, null);
            shell.dropShellPermissionIdentity();
        }
    }

    @Test
    public void 카메라_사진_자리도_주소를_만들_수_있고_다른_폴더는_막힘() throws Exception {
        File shot = new File(app.getExternalFilesDir(Environment.DIRECTORY_PICTURES), "JPEG_1.jpg");
        assertEquals("content", FileProvider.getUriForFile(app, app.getPackageName() + ".fileprovider", shot).getScheme());
        for (File secret : new File[] { new File(app.getApplicationInfo().dataDir, "shared_prefs/garmin.xml"), new File(app.getFilesDir(), "auto_backups/auto_backup_2026-12-25.json") }) {
            try {
                FileProvider.getUriForFile(app, app.getPackageName() + ".fileprovider", secret);
            } catch (IllegalArgumentException expected) {
                continue; // 허용한 폴더(out, Pictures) 밖은 거절
            }
            throw new AssertionError("주소가 만들어지면 안 되는 파일: " + secret.getName());
        }
    }
}
