package app.liferhythm365;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.time.LocalDate;
import java.util.UUID;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * 앱이 준 요약(snap)과 위젯에서 누른 입력(taps)을 앱 안쪽 파일 하나에 보관합니다.
 * 입력은 앱이 기록에 저장했다고 알려 줄 때까지 남습니다. 번호(i)는 계속 커지고, id는 이 파일이 새로 생길 때마다 바뀌어 앱이 같은 입력을 두 번 넣지 않게 합니다.
 */
final class WidgetStore {

    private static final Object LOCK = new Object(); // 홈 화면의 누름(메인 스레드)과 앱의 요청(뒤쪽 스레드)이 겹치지 않게
    private final File file;

    WidgetStore(File dir) {
        file = new File(dir, "widget.json");
    }

    private JSONObject read() {
        try (InputStream in = new FileInputStream(file)) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] part = new byte[8192];
            for (int n; (n = in.read(part)) > 0; ) out.write(part, 0, n);
            JSONObject all = new JSONObject(out.toString("UTF-8"));
            if (!all.optString("id").isEmpty() && all.optJSONArray("taps") != null) return all;
        } catch (IOException | JSONException e) {
            // 아직 없거나 읽을 수 없으면 새로 시작
        }
        try {
            return new JSONObject().put("id", UUID.randomUUID().toString().substring(0, 8)).put("n", 0).put("taps", new JSONArray());
        } catch (JSONException e) {
            throw new IllegalStateException(e);
        }
    }

    /** 다 쓴 다음 이름을 바꿈: 쓰는 중에 폰이 꺼져도 이전 파일이 남음 */
    private void write(JSONObject all) throws IOException {
        File next = new File(file.getPath() + ".new");
        try (FileOutputStream out = new FileOutputStream(next)) {
            out.write(all.toString().getBytes(StandardCharsets.UTF_8));
            out.getFD().sync();
        }
        if (!next.renameTo(file)) throw new IOException("위젯 파일을 바꾸지 못함");
    }

    WidgetModel model(LocalDate today, int now) {
        synchronized (LOCK) {
            JSONObject all = read();
            return new WidgetModel(all.optJSONObject("snap"), all.optJSONArray("taps"), today, now);
        }
    }

    /** 위젯에서 누름. 바뀌었으면 true. 지금 상태에서 다시 계산하므로 빠르게 두 번 눌러도 두 번 다 셈 */
    boolean tap(LocalDate today, int now, long at, String k, String x) throws IOException {
        synchronized (LOCK) {
            JSONObject all = read();
            JSONArray taps = all.optJSONArray("taps");
            JSONObject t = new WidgetModel(all.optJSONObject("snap"), taps, today, now).tap(k, x);
            if (t == null) return false;
            try {
                long n = all.optLong("n") + 1;
                taps.put(t.put("i", n).put("t", at));
                write(all.put("n", n));
            } catch (JSONException e) {
                throw new IOException(e);
            }
            return true;
        }
    }

    /** 앱에 넘겨줄 입력 { id, taps } */
    JSONObject taps() throws IOException {
        synchronized (LOCK) {
            JSONObject all = read();
            if (!file.exists()) write(all); // id가 정해지면 바뀌지 않게
            try {
                return new JSONObject().put("id", all.optString("id")).put("taps", all.optJSONArray("taps"));
            } catch (JSONException e) {
                throw new IOException(e);
            }
        }
    }

    /** 새 요약을 받고, 앱이 저장까지 마친 입력(id가 같고 번호가 upTo 이하)을 함께 지움 */
    void put(String snapshot, String id, long upTo) throws IOException {
        synchronized (LOCK) {
            JSONObject all = read();
            JSONArray left = new JSONArray(), taps = all.optJSONArray("taps");
            try {
                for (int i = 0; i < taps.length(); i++) if (!id.equals(all.optString("id")) || taps.getJSONObject(i).optLong("i") > upTo) left.put(taps.get(i));
                write(all.put("snap", new JSONObject(snapshot)).put("taps", left));
            } catch (JSONException e) {
                throw new IOException(e);
            }
        }
    }
}
