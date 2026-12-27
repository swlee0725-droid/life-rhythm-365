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
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * 워치 기록이 있는 서버(Garmin · Intervals.icu)와의 통신. 정해진 주소 한 곳(base)하고만 주고받습니다.
 * 안드로이드 기능을 쓰지 않아 PC에서도 시험할 수 있습니다.
 */
final class Web {

    /** 화면에 이유를 알릴 수 있도록 구분한 문제. code는 index.html의 SAY 목록과 짝을 이룹니다. */
    static final class Problem extends IOException {

        final String code;

        Problem(String code, String message) {
            super(message);
            this.code = code;
        }
    }

    interface Clock {
        long seconds();

        void pause(long millis) throws InterruptedException;
    }

    private static final int TRIES = 3;
    private static final Pattern WAIT = Pattern.compile("\"retryInSeconds\"\\s*:\\s*(\\d{1,6})");

    private final String base;
    final Clock clock;

    Web(String base) {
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

    Web(String base, Clock clock) {
        this.base = base;
        this.clock = clock;
    }

    static void expect(Answer a, String what) throws Problem {
        if (a.status == 429) throw new Problem("rate", what + " 429");
        if (a.status >= 500) throw new Problem("server", what + " " + a.status);
        if (a.status < 200 || a.status > 299) throw new Problem("changed", what + " " + a.status);
        if (a.tooBig) throw new Problem("too_big", what + " 크기");
    }

    /** 잠깐의 끊김(429·5xx·연결 끊김)은 쉬었다가 다시 해 봅니다. */
    Answer send(String method, String path, String authorization, String accept, int max) throws IOException {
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

    static final class Answer {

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
