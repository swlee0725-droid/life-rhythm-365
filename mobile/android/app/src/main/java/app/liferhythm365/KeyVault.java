package app.liferhythm365;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.KeyStore;
import java.time.LocalDate;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * 워치 연결 키를 암호화해 이 폰에만 둡니다. 이름(name)마다 칸이 따로입니다: garmin · intervals(앱이 닫혀 있을 때 쓸 사본)
 * 암호를 푸는 열쇠는 안드로이드 보안 저장소(Keystore)에 있어 폰 밖으로 꺼낼 수 없습니다.
 */
final class KeyVault {

    private static final String STORE = "AndroidKeyStore";
    private static final String WAY = "AES/GCM/NoPadding";

    private final SharedPreferences prefs;
    private final String alias;

    KeyVault(Context context, String name) {
        prefs = context.getSharedPreferences(name, Context.MODE_PRIVATE); // data_extraction_rules.xml에서 옮기기 대상에서 뺌
        alias = name + "_key_v1";
    }

    void save(String key) throws GeneralSecurityException, IOException {
        KeyGenerator maker = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, STORE);
        maker.init(
            new KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build()
        );
        SecretKey secret = maker.generateKey(); // 같은 이름의 예전 열쇠는 바뀜
        Cipher cipher = Cipher.getInstance(WAY);
        cipher.init(Cipher.ENCRYPT_MODE, secret);
        byte[] locked = cipher.doFinal(key.getBytes(StandardCharsets.UTF_8));
        boolean ok = prefs
            .edit()
            .putString("iv", Base64.encodeToString(cipher.getIV(), Base64.NO_WRAP))
            .putString("key", Base64.encodeToString(locked, Base64.NO_WRAP))
            .putString("since", LocalDate.now().toString())
            .commit();
        if (!ok) throw new IOException("저장하지 못함");
    }

    /** 넣어 둔 키. 없거나 풀 수 없으면(다른 폰에서 옮겨 온 경우 등) 빈 글자. */
    String read() {
        String iv = prefs.getString("iv", ""), locked = prefs.getString("key", "");
        if (iv.isEmpty() || locked.isEmpty()) return "";
        try {
            KeyStore store = KeyStore.getInstance(STORE);
            store.load(null);
            SecretKey secret = (SecretKey) store.getKey(alias, null);
            if (secret == null) return "";
            Cipher cipher = Cipher.getInstance(WAY);
            cipher.init(Cipher.DECRYPT_MODE, secret, new GCMParameterSpec(128, Base64.decode(iv, Base64.NO_WRAP)));
            return new String(cipher.doFinal(Base64.decode(locked, Base64.NO_WRAP)), StandardCharsets.UTF_8);
        } catch (GeneralSecurityException | IOException | IllegalArgumentException e) {
            return "";
        }
    }

    String since() {
        return prefs.getString("since", "");
    }

    void clear() {
        prefs.edit().clear().commit();
        try {
            KeyStore store = KeyStore.getInstance(STORE);
            store.load(null);
            store.deleteEntry(alias);
        } catch (GeneralSecurityException | IOException e) {
            // 암호문은 이미 지웠으므로 열쇠만 남아도 쓸 데가 없음
        }
    }
}
