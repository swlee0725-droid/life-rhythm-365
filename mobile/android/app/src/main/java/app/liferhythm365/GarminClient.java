package app.liferhythm365;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.SocketException;
import java.net.SocketTimeoutException;
import java.net.URL;
import java.net.UnknownHostException;
import java.nio.charset.StandardCharsets;
import java.util.Base64;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Garmin Connect 개인용 API를 읽기만 하는 통신.
 *
 * 주소와 헤더는 Garmin이 공개한 예제(github.com/garmin/connect-personal-api-python)를 따랐습니다.
 * 할 수 있는 일은 네 가지뿐입니다: 키 확인, 러닝 목록 읽기, 활동 원본 파일 받기, 하루짜리 토큰 내주기.
 * 키는 이 클래스 밖(화면 쪽)으로 나가지 않습니다. 수면·HRV를 읽는 화면 쪽 동기화에는 하루 뒤 저절로 끝나는 토큰만 줍니다.
 * 안드로이드 기능을 쓰지 않아 PC에서도 시험할 수 있습니다.
 */
final class GarminClient {

    /** 화면에 이유를 알릴 수 있도록 구분한 문제. code는 index.html의 SAY 목록과 짝을 이룹니다. */
    static final class Problem extends IOException {

        final String code;

        Problem(String code, String message) {
            super(message);
            this.code = code;
        }
    }

    interface KeySource {
        String key() throws IOException;
    }

    interface Clock {
        long seconds();

        void pause(long millis) throws InterruptedException;
    }

    private static final String TOKEN = "/personalapitoken-service/personal-api/personal-api-key/token";
    private static final String LIST = "/activitylist-service/activities/search/activities";
    private static final String FILE = "/download-service/files/activity/";
    private static final String ZIP = "application/zip, application/x-zip-compressed, application/octet-stream";

    private static final int MAX_LIST = 8 << 20;
    private static final int MAX_FILE = 40 << 20;
    private static final int TRIES = 3;
    private static final long REFRESH = 3600; // 토큰이 1시간 안에 끝나면 새로 받음 (공식 예제와 같음)

    private static final Pattern DAY = Pattern.compile("20\\d\\d-\\d\\d-\\d\\d");
    private static final Pattern ID = Pattern.compile("[1-9]\\d{0,18}");
    private static final Pattern VISIBLE = Pattern.compile("[\\x21-\\x7E]{1,8192}");
    private static final Pattern EXP = Pattern.compile("\"exp\"\\s*:\\s*(\\d{9,11})");
    private static final Pattern WAIT = Pattern.compile("\"retryInSeconds\"\\s*:\\s*(\\d{1,6})");

    private final String base;
    private final Clock clock;
    private String token = "";
    private long until = 0;

    GarminClient(String base) {
        this(
            base,
            new Clock() {
                @Override
                public long seconds() {
                    return System.currentTimeMillis() / 1000;
                }

                @Override
                public void pause(long millis) throws InterruptedException {
                    Thread.sleep(millis);
                }
            }
        );
    }

    GarminClient(String base, Clock clock) {
        this.base = base;
        this.clock = clock;
    }

    /** 키를 하루짜리 토큰으로 바꿉니다. 키가 맞는지 확인할 때도 씁니다. */
    synchronized void connect(String key) throws IOException {
        if (key == null || !VISIBLE.matcher(key).matches()) throw new Problem("bad_key", "키 형식");
        Answer a = send("POST", TOKEN, "ApiKey " + key, "*/*", 1 << 16);
        if (a.status == 400 || a.status == 401 || a.status == 403) throw new Problem("bad_key", "키 확인 " + a.status);
        expect(a, "키 확인");
        String t = a.text().trim();
        long exp = expiry(t);
        if (!VISIBLE.matcher(t).matches() || exp == 0) throw new Problem("changed", "키 확인 응답 형식");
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
        if (token.isEmpty() || until - clock.seconds() <= REFRESH) connect(keys.key());
        return token;
    }

    /** 러닝 목록(JSON 글자 그대로). 날짜는 양 끝을 포함합니다. */
    String runs(KeySource keys, String start, String end, int from, int limit) throws IOException {
        if (!DAY.matcher(start).matches() || !DAY.matcher(end).matches()) throw new Problem("changed", "날짜 형식");
        int size = Math.max(1, Math.min(100, limit));
        String query = "?start=" + Math.max(0, from) + "&limit=" + size + "&startDate=" + start + "&endDate=" + end + "&activityType=running";
        return get(keys, LIST + query, "application/json", MAX_LIST, "러닝 목록").text();
    }

    /** 활동 원본 파일(보통 FIT이 든 zip). */
    byte[] file(KeySource keys, String id) throws IOException {
        if (id == null || !ID.matcher(id).matches()) throw new Problem("not_found", "활동 번호 형식");
        byte[] body = get(keys, FILE + id, ZIP, MAX_FILE, "활동 파일").body;
        if (body.length == 0) throw new Problem("empty", "빈 파일");
        return body;
    }

    private synchronized Answer get(KeySource keys, String path, String accept, int max, String what) throws IOException {
        Answer a = send("GET", path, "Bearer " + token(keys, false), accept, max);
        if (a.status == 401) {
            // 토큰이 먼저 끝난 경우: 키로 한 번만 다시 받아 봄
            a = send("GET", path, "Bearer " + token(keys, true), accept, max);
            if (a.status == 401) throw new Problem("bad_key", what + " 401");
        }
        if (a.status == 403) throw new Problem("denied", what + " 403");
        if (a.status == 404) throw new Problem("not_found", what + " 404");
        expect(a, what);
        return a;
    }

    private static void expect(Answer a, String what) throws Problem {
        if (a.status == 429) throw new Problem("rate", what + " 429");
        if (a.status >= 500) throw new Problem("server", what + " " + a.status);
        if (a.status < 200 || a.status > 299) throw new Problem("changed", what + " " + a.status);
        if (a.tooBig) throw new Problem("too_big", what + " 크기");
    }

    /** 잠깐의 끊김(429·5xx·연결 끊김)은 쉬었다가 다시 해 봅니다. */
    private Answer send(String method, String path, String authorization, String accept, int max) throws IOException {
        for (int turn = 1; ; turn++) {
            long wait;
            try {
                Answer a = once(method, path, authorization, accept, max);
                if (turn == TRIES || (a.status != 429 && a.status < 500)) return a;
                wait = a.status == 429 ? a.retryMillis() : 1000L * turn;
                if (wait > 15000) return a;
            } catch (UnknownHostException e) {
                throw new Problem("offline", "주소를 찾지 못함");
            } catch (SocketTimeoutException | SocketException | java.io.EOFException e) {
                if (turn == TRIES) throw new Problem("offline", "연결 끊김");
                wait = 1000L * turn;
            } catch (IOException e) {
                throw new Problem("server", "연결 오류 " + e.getClass().getSimpleName());
            }
            try {
                clock.pause(wait);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                throw new Problem("offline", "멈춤");
            }
        }
    }

    private Answer once(String method, String path, String authorization, String accept, int max) throws IOException {
        HttpURLConnection c = (HttpURLConnection) new URL(base + path).openConnection();
        try {
            c.setInstanceFollowRedirects(false); // 다른 주소로 옮겨 가며 토큰을 넘기지 않게
            c.setUseCaches(false);
            c.setConnectTimeout(15000);
            c.setReadTimeout(30000);
            c.setRequestMethod(method);
            c.setRequestProperty("Authorization", authorization);
            c.setRequestProperty("Accept", accept);
            c.setRequestProperty("User-Agent", "LifeRhythm365/5.0");
            if ("POST".equals(method)) {
                c.setDoOutput(true);
                c.setFixedLengthStreamingMode(0);
                c.getOutputStream().close();
            }
            int status = c.getResponseCode();
            try (InputStream in = status >= 400 ? c.getErrorStream() : c.getInputStream()) {
                return read(status, in, max);
            }
        } finally {
            c.disconnect();
        }
    }

    private static Answer read(int status, InputStream in, int max) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] part = new byte[16384];
        int n;
        while (in != null && (n = in.read(part)) > 0) {
            if (out.size() + n > max) return new Answer(status, new byte[0], true);
            out.write(part, 0, n);
        }
        return new Answer(status, out.toByteArray(), false);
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

    private static final class Answer {

        final int status;
        final byte[] body;
        final boolean tooBig;

        Answer(int status, byte[] body, boolean tooBig) {
            this.status = status;
            this.body = body;
            this.tooBig = tooBig;
        }

        String text() {
            return new String(body, StandardCharsets.UTF_8);
        }

        long retryMillis() {
            Matcher m = WAIT.matcher(text());
            return (m.find() ? Math.max(1, Long.parseLong(m.group(1))) : 2) * 1000 + 200;
        }
    }
}
