package app.liferhythm365;

import android.content.BroadcastReceiver;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import androidx.core.content.ContextCompat;
import androidx.core.content.IntentCompat;

/** 공유 창(@capacitor/share)에서 마지막으로 고른 앱. 안드로이드가 보내는 '고른 앱' 신호를 플러그인과 함께 받습니다. */
final class SharePick extends BroadcastReceiver {

    private volatile String app = "";
    private volatile long at;

    void start(Context context) {
        // 플러그인의 신호에는 받는 앱이 적혀 있지 않고, 안드로이드 14부터 그런 신호는 EXPORTED 수신기에만 옴 (NOT_EXPORTED로 바꾸지 말 것).
        // 다른 앱이 흉내 낼 수 있지만 '보냈다'는 표시에만 쓰므로 기록이나 키에는 영향이 없음
        ContextCompat.registerReceiver(context, this, new IntentFilter(Intent.EXTRA_CHOSEN_COMPONENT), ContextCompat.RECEIVER_EXPORTED);
    }

    void stop(Context context) {
        context.unregisterReceiver(this);
    }

    @Override
    public void onReceive(Context context, Intent intent) {
        ComponentName chosen = IntentCompat.getParcelableExtra(intent, Intent.EXTRA_CHOSEN_COMPONENT, ComponentName.class);
        if (chosen == null) return;
        app = chosen.getPackageName();
        at = System.currentTimeMillis();
    }

    /** time 뒤에 고른 앱의 이름표. 없으면 빈 글자 */
    String since(long time) {
        return at >= time ? app : "";
    }
}
