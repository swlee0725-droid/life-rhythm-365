package app.liferhythm365;

import android.content.ClipData;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import androidx.annotation.RequiresApi;
import androidx.core.content.FileProvider;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;

/**
 * 화면에서 조각으로 받은 파일(백업·CSV)을 모아 다운로드 폴더에 저장하거나, 보내기 창에 넘깁니다.
 * 웹뷰에는 내려받기와 공유가 없어서 필요합니다. 사진이 든 백업은 커서 한 번에 넘기지 않습니다.
 */
final class OutFiles {

    private static final long DAY = 24L * 60 * 60 * 1000;

    private static final class Item {

        final File file;
        final String type;

        Item(File file, String type) {
            this.file = file;
            this.type = type;
        }
    }

    private final Context context;
    private final File folder;
    private final Map<String, Item> open = new HashMap<>();

    OutFiles(Context context) {
        this.context = context;
        folder = new File(context.getCacheDir(), "out");
    }

    /** 앱을 켤 때: 하루 지난 임시 파일과, 카메라로 찍고 남은 원본을 지움 (보낸 파일은 받는 앱이 아직 읽는 중일 수 있어 하루 둠) */
    void tidy() {
        long old = System.currentTimeMillis() - DAY;
        for (File f : files(folder)) if (f.lastModified() < old) wipe(f);
        for (File f : files(context.getExternalFilesDir(Environment.DIRECTORY_PICTURES))) if (f.lastModified() < old) f.delete();
    }

    String begin(String name, String type) throws IOException {
        String id = UUID.randomUUID().toString();
        File place = new File(folder, id);
        if (!place.mkdirs()) throw new IOException("임시 폴더를 만들지 못함");
        open.put(id, new Item(new File(place, clean(name)), type == null || type.isEmpty() ? "application/octet-stream" : type));
        return id;
    }

    void write(String id, byte[] part) throws IOException {
        try (OutputStream out = new FileOutputStream(item(id).file, true)) {
            out.write(part);
        }
    }

    /** 다른 앱에 파일 하나를 보내는 요청 */
    Intent send(String id) throws IOException {
        Item it = item(id);
        Uri give = FileProvider.getUriForFile(context, context.getPackageName() + ".fileprovider", it.file);
        Intent send = new Intent(Intent.ACTION_SEND)
            .setType(it.type)
            .putExtra(Intent.EXTRA_STREAM, give)
            .putExtra(Intent.EXTRA_SUBJECT, it.file.getName())
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        send.setClipData(ClipData.newRawUri(it.file.getName(), give)); // 읽기 허락은 ClipData를 따라감
        return send;
    }

    void save(String id) throws IOException {
        Item it = item(id);
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) throw new UnsupportedOperationException();
        String name = it.file.getName();
        try {
            store(it, name);
        } catch (IOException | RuntimeException e) {
            // 지운 파일의 이름이 안드로이드 목록에 남아 있으면 같은 이름을 쓸 수 없음 → 시각을 붙여 한 번 더
            store(it, stamped(name, new SimpleDateFormat("HHmmss", Locale.US).format(new Date())));
        }
        drop(id);
    }

    static String stamped(String name, String time) {
        int dot = name.lastIndexOf('.');
        return dot < 1 ? name + "_" + time : name.substring(0, dot) + "_" + time + name.substring(dot);
    }

    @RequiresApi(Build.VERSION_CODES.Q)
    private void store(Item it, String name) throws IOException {
        ContentResolver resolver = context.getContentResolver();
        ContentValues v = new ContentValues();
        v.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
        v.put(MediaStore.MediaColumns.MIME_TYPE, it.type);
        v.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
        v.put(MediaStore.MediaColumns.IS_PENDING, 1);
        Uri to = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
        if (to == null) throw new IOException("다운로드 폴더를 열지 못함");
        try {
            try (InputStream in = new FileInputStream(it.file); OutputStream out = resolver.openOutputStream(to)) {
                if (out == null) throw new IOException("다운로드 폴더에 쓰지 못함");
                byte[] part = new byte[65536];
                int n;
                while ((n = in.read(part)) > 0) out.write(part, 0, n);
            }
            v.clear();
            v.put(MediaStore.MediaColumns.IS_PENDING, 0);
            resolver.update(to, v, null, null);
        } catch (IOException | RuntimeException e) {
            resolver.delete(to, null, null); // 반쯤 쓴 파일을 남기지 않음
            throw e;
        }
    }

    void drop(String id) {
        Item it = open.remove(id);
        if (it != null) wipe(it.file.getParentFile());
    }

    private Item item(String id) throws IOException {
        Item it = open.get(id);
        if (it == null) throw new IOException("없는 파일 번호");
        return it;
    }

    static String clean(String name) {
        String s = name == null ? "" : name.replaceAll("[\\\\/:*?\"<>|\\p{Cntrl}]", "_").replaceAll("^\\.+", "").trim();
        if (s.length() > 120) s = s.substring(s.length() - 120);
        return s.isEmpty() ? "SWing" : s;
    }

    private static File[] files(File folder) {
        File[] list = folder == null ? null : folder.listFiles();
        return list == null ? new File[0] : list;
    }

    private static void wipe(File f) {
        if (f == null) return;
        for (File x : files(f)) wipe(x);
        f.delete();
    }
}
