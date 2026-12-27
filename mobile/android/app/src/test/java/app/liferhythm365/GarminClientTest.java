package app.liferhythm365;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Base64;
import java.util.Collections;
import java.util.Deque;
import java.util.List;
import java.util.Locale;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;

/** Garmin 통신 시험. 진짜 Garmin 대신 이 컴퓨터 안의 작은 가짜 서버와 주고받습니다. */
public class GarminClientTest {

    private static final long NOW = 1_800_000_000L;
    private static final String KEY = "my-secret-key";
    private static final String TOKEN = "/personalapitoken-service/personal-api/personal-api-key/token";
    private static final String LIST = "/activitylist-service/activities/search/activities?start=0&limit=100&startDate=2026-11-26&endDate=2026-12-25&activityType=running";

    private Server server;
    private List<Long> pauses;
    private long now;
    private GarminClient client;

    @Before
    public void open() throws IOException {
        server = new Server();
        pauses = new ArrayList<>();
        now = NOW;
        client = new GarminClient(new Web(server.base(), clock()));
    }

    @After
    public void close() throws IOException {
        server.close();
    }

    @Test
    public void 키를_토큰으로_바꾸고_러닝_목록을_읽음() throws IOException {
        server.reply(200, jwt(NOW + 86400) + "\n").reply(200, "[{\"activityId\":1}]");
        assertEquals("[{\"activityId\":1}]", runs());
        Request a = server.got.get(0), b = server.got.get(1);
        assertEquals("POST " + TOKEN, a.line);
        assertEquals("ApiKey " + KEY, a.header("authorization"));
        assertEquals("*/*", a.header("accept"));
        assertEquals("0", a.header("content-length"));
        assertEquals("GET " + LIST, b.line);
        assertEquals("Bearer " + jwt(NOW + 86400), b.header("authorization"));
        assertEquals("application/json", b.header("accept"));
    }

    @Test
    public void 토큰은_다시_쓰고_한_시간_안에_끝나면_새로_받음() throws IOException {
        server.reply(200, jwt(NOW + 86400)).reply(200, "[]").reply(200, "[]").reply(200, jwt(NOW + 172800)).reply(200, "[]");
        runs();
        runs();
        now = NOW + 86400 - 3600;
        runs();
        assertEquals(Arrays.asList("POST", "GET", "GET", "POST", "GET"), server.methods());
    }

    @Test
    public void 화면_쪽에는_토큰만_주고_필요할_때만_새로_받음() throws IOException {
        server.reply(200, jwt(NOW + 86400)).reply(200, "[]").reply(200, jwt(NOW + 90000)).reply(200, jwt(NOW + 200000));
        assertEquals(jwt(NOW + 86400), client.token(() -> KEY, false));
        assertEquals(jwt(NOW + 86400), client.token(() -> KEY, false));
        runs(); // 러닝 목록도 같은 토큰을 씀
        assertEquals(jwt(NOW + 90000), client.token(() -> KEY, true));
        now = NOW + 90000 - 3600;
        assertEquals(jwt(NOW + 200000), client.token(() -> KEY, false));
        assertEquals(Arrays.asList("POST", "GET", "POST", "POST"), server.methods());
        assertFalse(client.token(() -> KEY, false).contains(KEY));
    }

    @Test
    public void 토큰을_새로_못_받으면_이유를_알리고_쓰던_토큰도_버림() throws IOException {
        server.reply(200, jwt(NOW + 86400)).reply(401, "").reply(200, jwt(NOW + 90000));
        client.token(() -> KEY, false);
        assertProblem("bad_key", () -> client.token(() -> KEY, true));
        assertEquals(jwt(NOW + 90000), client.token(() -> KEY, false));
    }

    @Test
    public void 토큰이_먼저_끝나면_키로_한_번만_다시_받음() throws IOException {
        server.reply(200, jwt(NOW + 86400)).reply(401, "").reply(200, jwt(NOW + 90000)).reply(200, "[]");
        assertEquals("[]", runs());
        assertEquals("Bearer " + jwt(NOW + 90000), server.got.get(3).header("authorization"));
        server.reply(401, "").reply(200, jwt(NOW + 90000)).reply(401, "");
        assertProblem("bad_key", this::runs);
        assertEquals(7, server.got.size());
    }

    @Test
    public void 틀린_키는_다시_해_보지_않고_바로_알림() {
        for (int status : new int[] { 400, 401, 403 }) {
            server.reply(status, "{\"message\":\"no\"}");
            assertProblem("bad_key", () -> client.connect(KEY));
        }
        assertEquals(3, server.got.size());
        assertTrue(pauses.isEmpty());
    }

    @Test
    public void 키에_줄바꿈이나_빈칸이_있으면_보내지_않음() {
        for (String k : new String[] { "", "a b", "a\nX-Evil: 1", "키", null }) assertProblem("bad_key", () -> client.connect(k));
        assertTrue(server.got.isEmpty());
    }

    @Test
    public void 활동_원본_파일을_받음() throws IOException {
        byte[] zip = new byte[70000];
        for (int i = 0; i < zip.length; i++) zip[i] = (byte) (i * 31);
        server.reply(200, jwt(NOW + 86400)).reply(200, zip);
        assertArrayEquals(zip, client.file(() -> KEY, "20000000002"));
        assertEquals("GET /download-service/files/activity/20000000002", server.got.get(1).line);
        assertEquals("application/zip, application/x-zip-compressed, application/octet-stream", server.got.get(1).header("accept"));
    }

    @Test
    public void 파일이_없거나_비었거나_볼_수_없으면_구분해서_알림() throws IOException {
        server.reply(200, jwt(NOW + 86400));
        client.connect(KEY);
        server.reply(200, "");
        assertProblem("empty", () -> client.file(() -> KEY, "5"));
        server.reply(404, "{}");
        assertProblem("not_found", () -> client.file(() -> KEY, "5"));
        server.reply(403, "{}");
        assertProblem("denied", () -> client.file(() -> KEY, "5"));
    }

    @Test
    public void 앱이_닫혀_있을_때_하룻밤의_기록을_읽음() throws IOException {
        server.reply(200, jwt(NOW + 86400));
        String[] want = { "/sleep-service/sleep/dailySleepSummariesByDate?startDate=2026-12-25&endDate=2026-12-25", "/hrv-service/hrv/daily/2026-12-25/2026-12-25", "/usersummary-service/v2/dailysummaries?startDate=2026-12-25&endDate=2026-12-25" }; // 화면 쪽과 같은 주소
        String[] kinds = { "sleep", "hrv", "day" };
        for (int i = 0; i < 3; i++) {
            server.reply(200, "[" + i + "]");
            assertEquals("[" + i + "]", client.night(() -> KEY, kinds[i], "2026-12-25"));
            assertEquals("GET " + want[i], server.got.get(i + 1).line);
        }
        server.reply(403, "");
        assertProblem("denied", () -> client.night(() -> KEY, "hrv", "2026-12-25"));
        assertProblem("changed", () -> client.night(() -> KEY, "hrv", "2026-12-25/.."));
        assertEquals(5, server.got.size());
    }

    @Test
    public void 이상한_번호나_날짜는_보내지_않음() {
        for (String id : new String[] { "", "0", "-1", "1/../2", "1?x=1", "abc", null }) assertProblem("not_found", () -> client.file(() -> KEY, id));
        assertProblem("changed", () -> client.runs(() -> KEY, "2026-12-01&x=1", "2026-12-25", 0, 100));
        assertTrue(server.got.isEmpty());
    }

    @Test
    public void 요청이_많다고_하면_알려_준_만큼_쉬었다가_다시() throws IOException {
        server.reply(200, jwt(NOW + 86400)).reply(429, "{\"limit\":100,\"retryInSeconds\":2}").reply(200, "[]");
        assertEquals("[]", runs());
        assertEquals(Collections.singletonList(2200L), pauses);
        server.reply(429, "{\"limit\":100,\"retryInSeconds\":60}");
        assertProblem("rate", this::runs);
        assertEquals(1, pauses.size());
    }

    @Test
    public void 서버가_잠깐_끊기면_두_번까지_다시() throws IOException {
        server.reply(200, jwt(NOW + 86400)).reply(503, "").reply(502, "").reply(200, "[]");
        assertEquals("[]", runs());
        assertEquals(Arrays.asList(1000L, 2000L), pauses);
        server.reply(500, "").reply(500, "").reply(500, "");
        assertProblem("server", this::runs);
    }

    @Test
    public void 다른_주소로_옮기라는_답은_따라가지_않음() throws IOException {
        try (Server other = new Server()) {
            server.reply(200, jwt(NOW + 86400)).replyWith("302 Found\r\nLocation: " + other.base() + "/steal", new byte[0]);
            assertProblem("changed", this::runs);
            assertTrue(other.got.isEmpty());
        }
    }

    @Test
    public void 토큰이_아닌_답이면_형식이_바뀌었다고_알림() {
        for (String s : new String[] { "", "<html>login</html>", "a.b.c", "{\"token\":1}" }) {
            server.reply(200, s);
            assertProblem("changed", () -> client.connect(KEY));
        }
    }

    @Test
    public void 너무_큰_답은_끝까지_받지_않음() throws IOException {
        server.reply(200, jwt(NOW + 86400)).reply(200, new byte[(8 << 20) + 1]);
        assertProblem("too_big", this::runs);
    }

    @Test
    public void 연결할_수_없으면_인터넷_문제로_알림() throws IOException {
        server.close();
        assertProblem("offline", () -> client.connect(KEY));
        assertEquals(Arrays.asList(1000L, 2000L), pauses);
    }

    @Test
    public void 키를_지우면_토큰도_잊음() throws IOException {
        server.reply(200, jwt(NOW + 86400));
        client.connect(KEY);
        client.forget();
        assertProblem("no_key", () ->
            client.runs(
                () -> {
                    throw new Web.Problem("no_key", "키 없음");
                },
                "2026-11-26",
                "2026-12-25",
                0,
                100
            )
        );
        assertEquals(1, server.got.size());
    }

    /* ---------- 도구 ---------- */

    private String runs() throws IOException {
        return client.runs(() -> KEY, "2026-11-26", "2026-12-25", 0, 100);
    }

    private interface Call {
        void run() throws IOException;
    }

    private static void assertProblem(String code, Call call) {
        try {
            call.run();
        } catch (Web.Problem p) {
            assertEquals(code, p.code);
            assertFalse("키가 오류 글에 들어감", String.valueOf(p.getMessage()).contains(KEY));
            assertFalse("토큰이 오류 글에 들어감", String.valueOf(p.getMessage()).contains("eyJ"));
            return;
        } catch (IOException e) {
            fail("구분하지 못한 오류: " + e);
        }
        fail(code + " 오류가 나야 함");
    }

    private static String jwt(long exp) {
        Base64.Encoder b = Base64.getUrlEncoder().withoutPadding();
        return (
            b.encodeToString("{\"alg\":\"RS256\"}".getBytes(StandardCharsets.UTF_8)) +
            "." +
            b.encodeToString(("{\"iss\":\"garmin\",\"exp\":" + exp + "}").getBytes(StandardCharsets.UTF_8)) +
            ".c2ln"
        );
    }

    private Web.Clock clock() {
        return new Web.Clock() {
            @Override
            public long seconds() {
                return now;
            }

            @Override
            public void pause(long millis) {
                pauses.add(millis);
            }
        };
    }

    static final class Request {

        final String line;
        private final List<String> headers;

        Request(List<String> lines) {
            line = lines.get(0).replaceFirst(" HTTP/1\\.\\d$", "");
            headers = lines.subList(1, lines.size());
        }

        String header(String name) {
            for (String h : headers) if (h.toLowerCase(Locale.ROOT).startsWith(name + ":")) return h.substring(name.length() + 1).trim();
            return null;
        }
    }

    /** 미리 넣어 둔 답을 차례로 돌려주고 받은 요청을 적어 두는 가짜 서버 */
    static final class Server implements AutoCloseable {

        final List<Request> got = Collections.synchronizedList(new ArrayList<>());
        private final Deque<byte[][]> replies = new ArrayDeque<>();
        private final ServerSocket socket = new ServerSocket(0, 50, InetAddress.getLoopbackAddress());

        Server() throws IOException {
            Thread t = new Thread(() -> {
                while (!socket.isClosed()) {
                    try (Socket s = socket.accept()) {
                        serve(s);
                    } catch (IOException e) {
                        // 닫히면 끝
                    }
                }
            });
            t.setDaemon(true);
            t.start();
        }

        String base() {
            return "http://127.0.0.1:" + socket.getLocalPort();
        }

        Server reply(int status, String body) {
            return reply(status, body.getBytes(StandardCharsets.UTF_8));
        }

        Server reply(int status, byte[] body) {
            return replyWith(status + " X", body);
        }

        synchronized Server replyWith(String status, byte[] body) {
            replies.add(new byte[][] { status.getBytes(StandardCharsets.UTF_8), body });
            return this;
        }

        private synchronized byte[][] next() {
            return replies.isEmpty() ? new byte[][] { "599 X".getBytes(StandardCharsets.UTF_8), new byte[0] } : replies.poll();
        }

        List<String> methods() {
            List<String> out = new ArrayList<>();
            for (Request r : got) out.add(r.line.split(" ")[0]);
            return out;
        }

        private void serve(Socket s) throws IOException {
            InputStream in = s.getInputStream();
            ByteArrayOutputStream head = new ByteArrayOutputStream();
            int c;
            while ((c = in.read()) >= 0) {
                head.write(c);
                if (head.toString("UTF-8").endsWith("\r\n\r\n")) break;
            }
            if (head.size() == 0) return;
            got.add(new Request(Arrays.asList(head.toString("UTF-8").trim().split("\r\n"))));
            byte[][] r = next();
            String top = "HTTP/1.1 " + new String(r[0], StandardCharsets.UTF_8) + "\r\nContent-Length: " + r[1].length + "\r\nConnection: close\r\n\r\n";
            s.getOutputStream().write(top.getBytes(StandardCharsets.UTF_8));
            s.getOutputStream().write(r[1]);
            s.getOutputStream().flush();
        }

        @Override
        public void close() throws IOException {
            socket.close();
        }
    }
}
