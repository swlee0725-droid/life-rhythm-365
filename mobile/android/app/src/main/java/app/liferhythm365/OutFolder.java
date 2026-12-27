package app.liferhythm365;

import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.UriPermission;
import android.database.Cursor;
import android.net.Uri;
import android.provider.DocumentsContract;
import android.provider.DocumentsContract.Document;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.List;
import java.util.regex.Pattern;

/**
 * 앱 밖에 남기는 사본. 사용자가 한 번 고른 폴더(또는 드라이브의 파일 하나)에만 안드로이드의 문서 창구(Storage Access Framework)로 쓰므로 저장소 권한이 필요 없고, 앱을 지워도 남습니다.
 * 폴더면 그 안에 SWing_backup을 만들어 하루 한 벌씩 두고, 사진은 그 아래 photos에 한 장씩 한 번만 둡니다. 이름이 정해진 모양(NAME)인 것만 읽고 지웁니다.
 */
final class OutFolder {

    static final String HOME = "SWing_backup", PHOTOS = "photos";
    private static final Pattern NAME = Pattern.compile("SWing_auto_20\\d\\d-\\d\\d-\\d\\d(_\\d{1,3})?\\.json|[A-Za-z0-9_-]{1,64}\\.(jpg|png|webp|gif)");
    private static final String ON_PHONE = "com.android.externalstorage.documents", DOWNLOADS = "com.android.providers.downloads.documents", DRIVE = "com.google.android.apps.docs.", ONEDRIVE = "com.microsoft.skydrive.", DROPBOX = "com.dropbox.";
    private static final int BOTH = Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION, MAX = 60 << 20;

    private final ContentResolver files;
    private final SharedPreferences prefs;

    OutFolder(Context context) {
        files = context.getContentResolver();
        prefs = context.getSharedPreferences("place", Context.MODE_PRIVATE); // 이 폰에서만 뜻이 있는 주소라 새 폰으로 옮기지 않음 (data_extraction_rules.xml)
    }

    /* ---------- 고르기 ---------- */

    /** 고르는 화면. file이면 드라이브처럼 폴더를 고를 수 없는 곳에 둘 파일 하나 */
    static Intent ask(boolean file, String name) {
        Intent i = file ? new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("application/json").putExtra(Intent.EXTRA_TITLE, name) : new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
        if (!file) i.putExtra(DocumentsContract.EXTRA_INITIAL_URI, DocumentsContract.buildDocumentUri(ON_PHONE, "primary:Documents")); // 폰 맨 위 · 다운로드 폴더는 안드로이드가 고르지 못하게 하므로 문서 폴더부터
        return i.addFlags(BOTH | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
    }

    /** 고른 곳을 폰을 껐다 켜도 쓸 수 있게 해 둠 */
    void use(Uri uri) throws IOException {
        Uri old = place();
        try {
            files.takePersistableUriPermission(uri, BOTH);
        } catch (SecurityException e) {
            throw new Web.Problem("not_kept", "계속 쓸 수 있게 허락하지 않는 곳");
        }
        prefs.edit().clear().putString("uri", uri.toString()).commit();
        if (old != null && !old.equals(uri)) release(old);
    }

    void forget() {
        Uri old = place();
        prefs.edit().clear().commit();
        if (old != null) release(old);
    }

    private void release(Uri uri) {
        try {
            files.releasePersistableUriPermission(uri, BOTH);
        } catch (SecurityException e) {
            // 이미 거두어진 허락
        }
    }

    private Uri place() {
        String s = prefs.getString("uri", "");
        return s.isEmpty() ? null : Uri.parse(s);
    }

    private static boolean tree(Uri uri) {
        return DocumentsContract.isTreeUri(uri);
    }

    /** { kind: ''(안 고름) · tree · file, ok: 지금도 쓸 수 있는지, phone: 이 폰 안(폰을 잃어버리면 함께 없어짐), name: 보여 줄 이름 } */
    JSObject info() {
        Uri uri = place();
        if (uri == null) return new JSObject().put("kind", "").put("ok", false).put("phone", false).put("name", "");
        boolean ok = false;
        for (UriPermission p : files.getPersistedUriPermissions()) ok |= p.getUri().equals(uri) && p.isWritePermission();
        Uri doc = tree(uri) ? DocumentsContract.buildDocumentUriUsingTree(uri, DocumentsContract.getTreeDocumentId(uri)) : uri;
        String title = ok ? title(doc) : "";
        if (!title.isEmpty()) prefs.edit().putString("name", where(uri, title)).apply();
        return new JSObject().put("kind", tree(uri) ? "tree" : "file").put("ok", !title.isEmpty()).put("phone", cloud(uri).isEmpty()).put("name", title.isEmpty() ? prefs.getString("name", "") : where(uri, title));
    }

    /** 폰 밖에 남는 곳의 이름. 모르는 곳은 폰 안으로 봄: 백업한 줄 알고 안내를 멈추는 쪽이 더 위험 */
    private static String cloud(Uri uri) {
        String from = String.valueOf(uri.getAuthority());
        return from.startsWith(DRIVE) ? "Google 드라이브" : from.startsWith(ONEDRIVE) ? "OneDrive" : from.startsWith(DROPBOX) ? "Dropbox" : "";
    }

    private static String where(Uri uri, String title) {
        String from = String.valueOf(uri.getAuthority()), id = tree(uri) ? DocumentsContract.getTreeDocumentId(uri) : DocumentsContract.getDocumentId(uri);
        if (from.equals(ON_PHONE) && id.indexOf(':') > 0) {
            String disk = id.substring(0, id.indexOf(':')), path = id.substring(id.indexOf(':') + 1).replace("/", " › ");
            return (disk.equals("primary") ? "내장 저장공간" : disk.equals("home") ? "내장 저장공간 › Documents" : "SD 카드") + (path.isEmpty() ? "" : " › " + path) + (tree(uri) && !title.equals(HOME) ? " › " + HOME : "");
        }
        String at = from.equals(DOWNLOADS) ? "다운로드" : cloud(uri);
        return (at.isEmpty() ? "" : at + " › ") + title + (tree(uri) && !title.equals(HOME) ? " › " + HOME : "");
    }

    /** 문서의 이름. 없어졌으면 빈 글자 */
    private String title(Uri doc) {
        try (Cursor c = files.query(doc, new String[] { Document.COLUMN_DISPLAY_NAME }, null, null)) {
            return c != null && c.moveToFirst() && c.getString(0) != null ? c.getString(0) : "";
        } catch (RuntimeException e) {
            return ""; // 폴더를 지웠거나 옮김, SD 카드를 뺌
        }
    }

    /* ---------- 읽고 쓰기 ---------- */

    private static final class Item {

        final Uri uri;
        final String name;
        final long size, time;

        Item(Uri uri, String name, long size, long time) {
            this.uri = uri;
            this.name = name;
            this.size = size;
            this.time = time;
        }
    }

    private List<Item> inside(Uri folder) throws IOException {
        List<Item> out = new ArrayList<>();
        String[] want = { Document.COLUMN_DOCUMENT_ID, Document.COLUMN_DISPLAY_NAME, Document.COLUMN_SIZE, Document.COLUMN_LAST_MODIFIED };
        try (Cursor c = files.query(DocumentsContract.buildChildDocumentsUriUsingTree(folder, DocumentsContract.getDocumentId(folder)), want, null, null)) {
            if (c == null) throw new Web.Problem("lost", "폴더를 읽지 못함");
            while (c.moveToNext()) if (!c.isNull(1)) out.add(new Item(DocumentsContract.buildDocumentUriUsingTree(folder, c.getString(0)), c.getString(1), c.getLong(2), c.getLong(3)));
        }
        return out;
    }

    private Uri find(Uri folder, String name) throws IOException {
        for (Item i : inside(folder)) if (i.name.equals(name)) return i.uri;
        return null;
    }

    /** 사본을 두는 폴더. make가 아니고 아직 없으면 null */
    private Uri folder(boolean photos, boolean make) throws IOException {
        Uri uri = place();
        if (uri == null) throw new Web.Problem("none", "고른 곳이 없음");
        Uri top = DocumentsContract.buildDocumentUriUsingTree(uri, DocumentsContract.getTreeDocumentId(uri));
        String title = title(top);
        if (title.isEmpty()) throw new Web.Problem("lost", "폴더가 없음");
        Uri home = title.equals(HOME) ? top : sub(top, HOME, make);
        if (!photos || home == null) return home;
        Uri album = find(home, PHOTOS);
        if (album != null || !make) return album;
        album = create(home, Document.MIME_TYPE_DIR, PHOTOS);
        try {
            create(album, "application/octet-stream", ".nomedia"); // 식단 사진이 갤러리에 섞여 나오지 않게
        } catch (IOException | RuntimeException e) {
            // 만들지 못해도 사본에는 지장이 없음
        }
        return album;
    }

    private Uri sub(Uri folder, String name, boolean make) throws IOException {
        Uri at = find(folder, name);
        return at != null || !make ? at : create(folder, Document.MIME_TYPE_DIR, name);
    }

    private Uri create(Uri folder, String type, String name) throws IOException {
        Uri made = DocumentsContract.createDocument(files, folder, type, name);
        if (made == null) throw new Web.Problem("lost", "만들지 못함");
        return made;
    }

    private interface Work<T> {
        T run() throws IOException;
    }

    /** 문서 창구의 여러 오류를 화면이 알아듣는 말로: full 공간 없음, lost 폴더가 없어지거나 허락이 거두어짐, write 그 밖 */
    private <T> T safely(Work<T> work) throws IOException {
        try {
            return work.run();
        } catch (Web.Problem p) {
            throw p;
        } catch (IOException | RuntimeException e) {
            for (Throwable t = e; t != null; t = t.getCause()) if (String.valueOf(t.getMessage()).contains("ENOSPC")) throw new Web.Problem("full", "남은 공간 없음");
            throw new Web.Problem(Boolean.TRUE.equals(info().getBoolean("ok", false)) ? "write" : "lost", e.getClass().getSimpleName());
        }
    }

    JSArray list(boolean photos) throws IOException {
        return safely(() -> {
            JSArray out = new JSArray();
            Uri at = folder(photos, false);
            if (at != null) for (Item i : inside(at)) if (NAME.matcher(i.name).matches()) out.put(new JSObject().put("name", i.name).put("size", i.size).put("time", i.time));
            return out;
        });
    }

    /** 다 쓴 뒤 다시 읽어 똑같은지 봄. over: 같은 이름이 있으면 덮어씀 (아니면 새 이름으로 만들어진 채 둠) */
    void save(File from, String name, String type, boolean photo, boolean over) throws IOException {
        safely(() -> {
            Uri uri = place();
            if (uri != null && !tree(uri)) {
                if (photo) throw new Web.Problem("write", "파일 하나에는 사진을 두지 않음");
                pour(from, uri); // 드라이브는 쓴 것을 나중에 올리므로 다시 읽어 견주지 않음
                return null;
            }
            if (!NAME.matcher(name).matches()) throw new Web.Problem("write", "이름 모양");
            Uri folder = folder(photo, true), to = over ? find(folder, name) : null;
            boolean made = to == null;
            if (made) to = create(folder, type, name);
            try {
                pour(from, to);
                if (!same(from, to)) throw new Web.Problem("write", "쓴 것과 읽은 것이 다름");
            } catch (IOException | RuntimeException e) {
                if (made) remove(to); // 반쯤 쓴 파일을 남기지 않음
                throw e;
            }
            return null;
        });
    }

    private void pour(File from, Uri to) throws IOException {
        try (InputStream in = new FileInputStream(from); OutputStream out = empty(to)) {
            if (out == null) throw new Web.Problem("lost", "열지 못함");
            byte[] part = new byte[65536];
            for (int n; (n = in.read(part)) > 0; ) out.write(part, 0, n);
        }
    }

    /** 비우고(t) 열기: 전보다 짧아져도 뒤에 옛 내용이 남지 않게. 곳에 따라 받아 주는 방식이 달라 둘 다 해 봄 */
    private OutputStream empty(Uri to) throws IOException {
        try {
            return files.openOutputStream(to, "wt");
        } catch (IllegalArgumentException | UnsupportedOperationException e) {
            return files.openOutputStream(to, "rwt");
        }
    }

    private boolean same(File a, Uri b) throws IOException {
        try (InputStream x = new BufferedInputStream(new FileInputStream(a), 65536); InputStream raw = files.openInputStream(b)) {
            if (raw == null) return false;
            InputStream y = new BufferedInputStream(raw, 65536);
            for (int c; (c = x.read()) >= 0; ) if (y.read() != c) return false;
            return y.read() < 0;
        }
    }

    private void remove(Uri doc) {
        try {
            DocumentsContract.deleteDocument(files, doc);
        } catch (IOException | RuntimeException e) {
            // 지우지 못하면 다음에 덮어씀
        }
    }

    byte[] read(String name, boolean photo) throws IOException {
        return safely(() -> {
            Uri uri = place();
            if (uri != null && tree(uri)) {
                Uri folder = NAME.matcher(name).matches() ? folder(photo, false) : null;
                uri = folder == null ? null : find(folder, name);
            }
            if (uri == null) throw new Web.Problem("gone", "그 파일이 없음");
            try (InputStream in = files.openInputStream(uri)) {
                if (in == null) throw new Web.Problem("gone", "열지 못함");
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                byte[] part = new byte[65536];
                for (int n; (n = in.read(part)) > 0; ) {
                    out.write(part, 0, n);
                    if (out.size() > MAX) throw new Web.Problem("write", "너무 큼");
                }
                return out.toByteArray();
            }
        });
    }

    /** 오래된 하루치 사본을 지움. 사진은 지우지 않음 */
    void delete(String name) throws IOException {
        safely(() -> {
            Uri folder = NAME.matcher(name).matches() && name.endsWith(".json") ? folder(false, false) : null, doc = folder == null ? null : find(folder, name);
            if (doc != null) DocumentsContract.deleteDocument(files, doc);
            return null;
        });
    }
}
