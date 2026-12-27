package app.liferhythm365;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.Base64;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Garmin Connect 개인용 API를 읽기만 하는 통신.
 *
 * 주소와 헤더는 Garmin이 공개한 예제(github.com/garmin/connect-personal-api-python)를 따랐습니다.
 * 할 수 있는 일은 다섯 가지뿐입니다: 키 확인, 러닝 목록 읽기, 활동 원본 파일 받기, 하룻밤 기록 읽기(앱이 닫혀 있을 때), 하루짜리 토큰 내주기.
 * 키는 이 클래스 밖(화면 쪽)으로 나가지 않습니다. 수면·HRV를 읽는 화면 쪽 동기화에는 하루 뒤 저절로 끝나는 토큰만 줍니다.
 * 안드로이드 기능을 쓰지 않아 PC에서도 시험할 수 있습니다.
 */
final class GarminClient {

    interface KeySource {
        String key() throws IOException;
    }

    private static final String TOKEN = "/personalapitoken-service/personal-api/personal-api-key/token";
    private static final String LIST = "/activitylist-service/activities/search/activities";
    private static final String FILE = "/download-service/files/activity/";
    private static final String ZIP = "application/zip, application/x-zip-compressed, application/octet-stream";

    private static final int MAX_LIST = 8 << 20;
    private static final int MAX_FILE = 40 << 20;
    private static final long REFRESH = 3600; // 토큰이 1시간 안에 끝나면 새로 받음 (공식 예제와 같음)

    private static final Pattern DAY = Pattern.compile("20\\d\\d-\\d\\d-\\d\\d");
    private static final Pattern ID = Pattern.compile("[1-9]\\d{0,18}");
    private static final Pattern VISIBLE = Pattern.compile("[\\x21-\\x7E]{1,8192}");
    private static final Pattern EXP = Pattern.compile("\"exp\"\\s*:\\s*(\\d{9,11})");

    private final Web web;
    private String token = "";
    private long until = 0;

    GarminClient(String base) {
        this(new Web(base));
    }

    GarminClient(Web web) {
        this.web = web;
    }

    /** 키를 하루짜리 토큰으로 바꿉니다. 키가 맞는지 확인할 때도 씁니다. */
    synchronized void connect(String key) throws IOException {
        if (key == null || !VISIBLE.matcher(key).matches()) throw new Web.Problem("bad_key", "키 형식");
        Web.Answer a = web.send("POST", TOKEN, "ApiKey " + key, "*/*", 1 << 16);
        if (a.status == 400 || a.status == 401 || a.status == 403) throw new Web.Problem("bad_key", "키 확인 " + a.status);
        Web.expect(a, "키 확인");
        String t = a.text().trim();
        long exp = expiry(t);
        if (!VISIBLE.matcher(t).matches() || exp == 0) throw new Web.Problem("changed", "키 확인 응답 형식");
        token = t;
        until = exp;
    }

    synchronized void forget() {
        token = "";
        until = 0;
    }

    /** 화면 쪽 동기화(CapacitorHttp)가 수면·HRV를 읽을 때 쓰는 하루짜리 토큰. fresh면 지금 것을 버리고 새로 받습니다. */
    synchronized String token(KeySource keys, boolean fresh) throws IOException {
        if (fresh) forget();
        if (token.isEmpty() || until - web.clock.seconds() <= REFRESH) connect(keys.key());
        return token;
    }

    /** 러닝 목록(JSON 글자 그대로). 날짜는 양 끝을 포함합니다. */
    String runs(KeySource keys, String start, String end, int from, int limit) throws IOException {
        if (!DAY.matcher(start).matches() || !DAY.matcher(end).matches()) throw new Web.Problem("changed", "날짜 형식");
        int size = Math.max(1, Math.min(100, limit));
        String query = "?start=" + Math.max(0, from) + "&limit=" + size + "&startDate=" + start + "&endDate=" + end + "&activityType=running";
        return get(keys, LIST + query, "application/json", MAX_LIST, "러닝 목록").text();
    }

    /** 활동 원본 파일(보통 FIT이 든 zip). */
    byte[] file(KeySource keys, String id) throws IOException {
        if (id == null || !ID.matcher(id).matches()) throw new Web.Problem("not_found", "활동 번호 형식");
        byte[] body = get(keys, FILE + id, ZIP, MAX_FILE, "활동 파일").body;
        if (body.length == 0) throw new Web.Problem("empty", "빈 파일");
        return body;
    }

    /** 하룻밤의 기록(JSON 글자 그대로). kind: sleep 수면 · hrv 야간 HRV · day 안정 시 심박 */
    String night(KeySource keys, String kind, String day) throws IOException {
        if (!DAY.matcher(day).matches()) throw new Web.Problem("changed", "날짜 형식");
        String path = kind.equals("sleep") ? "/sleep-service/sleep/dailySleepSummariesByDate?startDate=" + day + "&endDate=" + day : kind.equals("hrv") ? "/hrv-service/hrv/daily/" + day + "/" + day : "/usersummary-service/v2/dailysummaries?startDate=" + day + "&endDate=" + day;
        return get(keys, path, "application/json", MAX_LIST, "하룻밤 기록 " + kind).text();
    }

    private synchronized Web.Answer get(KeySource keys, String path, String accept, int max, String what) throws IOException {
        Web.Answer a = web.send("GET", path, "Bearer " + token(keys, false), accept, max);
        if (a.status == 401) {
            // 토큰이 먼저 끝난 경우: 키로 한 번만 다시 받아 봄
            a = web.send("GET", path, "Bearer " + token(keys, true), accept, max);
            if (a.status == 401) throw new Web.Problem("bad_key", what + " 401");
        }
        if (a.status == 403) throw new Web.Problem("denied", what + " 403");
        if (a.status == 404) throw new Web.Problem("not_found", what + " 404");
        Web.expect(a, what);
        return a;
    }

    /** 토큰(JWT)에 적힌 끝나는 때(초). 없으면 0. */
    static long expiry(String jwt) {
        String[] parts = jwt.split("\\.");
        if (parts.length < 2) return 0;
        try {
            Matcher m = EXP.matcher(new String(Base64.getUrlDecoder().decode(parts[1].replace("=", "")), StandardCharsets.UTF_8));
            return m.find() ? Long.parseLong(m.group(1)) : 0;
        } catch (IllegalArgumentException e) {
            return 0;
        }
    }
}
