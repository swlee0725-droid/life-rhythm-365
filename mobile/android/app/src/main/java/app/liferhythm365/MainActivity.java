package app.liferhythm365;

import android.app.AlertDialog;
import android.os.Bundle;
import android.view.View;
import android.webkit.JsResult;
import android.webkit.WebView;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebChromeClient;
import com.getcapacitor.WebViewListener;
import java.util.Locale;

public class MainActivity extends BridgeActivity {

    private String safeArea; // 화면에 마지막으로 알려 준 여백

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(LifeRhythmPlugin.class);
        super.onCreate(savedInstanceState);
        WebView web = getBridge().getWebView();
        web.setWebChromeClient(new KoreanDialogs(getBridge()));
        // 키 칸에 '비밀번호 저장'을 권하지 않게 자동완성 서비스에서 뺌 (키는 앱의 보안 저장소에만)
        web.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS);
        tellSafeArea(web);
    }

    /**
     * 안드로이드 15부터 앱 화면이 시계 줄과 홈 줄 뒤까지 넓어집니다. 가려지는 높이를 CSS 픽셀로 바꿔 화면에
     * --safe-top, --safe-bottom으로 알려 주면 index.html의 머리글과 아래 탭이 그만큼 비켜섭니다.
     * 웹뷰에 직접 거는 이유: Capacitor(SystemBars)가 바깥에서 이미 비켜 준 기기에서는 여기까지 0이 내려와 여백이 두 번 들어가지 않습니다.
     */
    private void tellSafeArea(WebView web) {
        ViewCompat.setOnApplyWindowInsetsListener(web, (view, insets) -> {
            Insets bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout());
            float density = getResources().getDisplayMetrics().density;
            safeArea = safeAreaScript(bars.top / density, bars.bottom / density);
            web.evaluateJavascript(safeArea, null);
            return ViewCompat.onApplyWindowInsets(view, insets); // 웹뷰가 원래 하던 일(env(safe-area-inset-*), 자판)은 그대로
        });
        getBridge()
            .addWebViewListener(
                new WebViewListener() {
                    @Override
                    public void onPageLoaded(WebView view) {
                        if (safeArea != null) view.evaluateJavascript(safeArea, null); // 화면을 새로 불러오면 값이 사라지므로 다시
                    }
                }
            );
    }

    static String safeAreaScript(float top, float bottom) {
        return String.format(
            Locale.US, // 소수점이 쉼표로 바뀌지 않게
            "(s=>{if(s){s.setProperty('--safe-top','%.2fpx');s.setProperty('--safe-bottom','%.2fpx')}})(document.documentElement?.style)",
            top,
            bottom
        );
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
