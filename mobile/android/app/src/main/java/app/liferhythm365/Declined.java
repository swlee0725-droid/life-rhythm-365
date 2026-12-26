package app.liferhythm365;

import android.content.ContentResolver;
import android.content.ContentUris;
import android.database.Cursor;
import android.net.Uri;
import android.provider.CalendarContract.Attendees;
import android.provider.CalendarContract.Instances;
import org.json.JSONArray;

/**
 * 폰 달력에서 내가 '참석 안 함'으로 답한 일정 찾기.
 * 일정 읽기는 @ebarooni/capacitor-calendar가 맡지만, 이 플러그인(8.12.1)은 참석 응답을 읽지 않아 거절한 회의도 바쁜 시간으로 보입니다.
 * 여기서는 번호와 시작 시각만 읽습니다 (제목 · 장소 · 참석자는 읽지 않음).
 */
final class Declined {

    private Declined() {}

    /** from~to(1970년부터의 밀리초)에 걸친 일정 중 거절한 것의 '일정 번호@시작 시각' */
    static JSONArray between(ContentResolver resolver, long from, long to) {
        Uri.Builder range = Instances.CONTENT_URI.buildUpon();
        ContentUris.appendId(range, from);
        ContentUris.appendId(range, to);
        String[] want = { Instances.EVENT_ID, Instances.BEGIN };
        String only = Instances.SELF_ATTENDEE_STATUS + "=" + Attendees.ATTENDEE_STATUS_DECLINED;
        JSONArray keys = new JSONArray();
        try (Cursor c = resolver.query(range.build(), want, only, null, null)) {
            while (c != null && c.moveToNext()) keys.put(c.getLong(0) + "@" + c.getLong(1));
        }
        return keys;
    }
}
