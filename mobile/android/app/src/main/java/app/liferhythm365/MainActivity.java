package app.liferhythm365;

import android.app.AlertDialog;
import android.os.Bundle;
import android.view.View;
import android.webkit.JsResult;
import android.webkit.WebView;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebChromeClient;

public class MainActivity extends BridgeActivity {

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(LifeRhythmPlugin.class);
        super.onCreate(savedInstanceState);
        WebView web = getBridge().getWebView();
        web.setWebChromeClient(new KoreanDialogs(getBridge()));
        // 키 칸에 '비밀번호 저장'을 권하지 않게 자동완성 서비스에서 뺌 (키는 앱의 보안 저장소에만)
        web.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS);
    }

    /** 확인 창의 버튼을 한국어로 (Capacitor 기본값은 OK / Cancel) */
    private static final class KoreanDialogs extends BridgeWebChromeClient {

        private final Bridge bridge;

        KoreanDialogs(Bridge bridge) {
            super(bridge);
            this.bridge = bridge;
        }

        @Override
        public boolean onJsAlert(WebView view, String url, String message, JsResult result) {
            return ask(message, result, false);
        }

        @Override
        public boolean onJsConfirm(WebView view, String url, String message, JsResult result) {
            return ask(message, result, true);
        }

        private boolean ask(String message, JsResult result, boolean canSayNo) {
            if (bridge.getActivity().isFinishing()) {
                result.cancel();
                return true;
            }
            AlertDialog.Builder b = new AlertDialog.Builder(bridge.getActivity())
                .setMessage(message)
                .setPositiveButton("확인", (dialog, which) -> result.confirm())
                .setOnCancelListener(dialog -> result.cancel());
            if (canSayNo) b.setNegativeButton("취소", (dialog, which) -> result.cancel());
            b.show();
            return true;
        }
    }
}
