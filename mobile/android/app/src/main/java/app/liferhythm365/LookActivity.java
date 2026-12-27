package app.liferhythm365;

import android.app.Activity;
import android.appwidget.AppWidgetManager;
import android.content.Context;
import android.content.Intent;
import android.os.Bundle;
import android.util.Log;
import android.view.View;
import android.view.ViewGroup;
import android.widget.RadioGroup;
import android.widget.SeekBar;
import android.widget.TextView;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import java.io.IOException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * 위젯 배경 창. 홈 화면에서 위젯을 길게 눌러 '설정'을 고르거나(안드로이드 12부터), 앱의 월간 리포트 → 홈 화면 위젯에서 엽니다.
 * 창 뒤로 홈 화면이 그대로 보여서, 움직이는 대로 진짜 배경화면 위의 위젯이 바뀝니다.
 */
public class LookActivity extends Activity {

    private static final int STEP = 5;
    private final ExecutorService disk = Executors.newSingleThreadExecutor();
    private volatile WidgetLook next;
    private SeekBar back, card;
    private RadioGroup tone;

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        setContentView(R.layout.look);
        int id = getIntent().getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID);
        setResult(RESULT_OK, new Intent().putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, id)); // 고치지 않고 닫아도 위젯은 그대로 있게
        back = findViewById(R.id.look_back);
        card = findViewById(R.id.look_card);
        tone = findViewById(R.id.look_tone);
        set(HomeWidget.store(this).look());
        SeekBar.OnSeekBarChangeListener moved = new SeekBar.OnSeekBarChangeListener() {
            @Override
            public void onProgressChanged(SeekBar bar, int value, boolean byUser) {
                changed();
            }

            @Override
            public void onStartTrackingTouch(SeekBar bar) {}

            @Override
            public void onStopTrackingTouch(SeekBar bar) {}
        };
        back.setOnSeekBarChangeListener(moved);
        card.setOnSeekBarChangeListener(moved);
        tone.setOnCheckedChangeListener((group, on) -> changed());
        findViewById(R.id.look_plain).setOnClickListener(v -> set(WidgetLook.PLAIN));
        findViewById(R.id.look_done).setOnClickListener(v -> finish());
        findViewById(R.id.look_out).setOnClickListener(v -> finish());
        View panel = findViewById(R.id.look_panel);
        int under = panel.getPaddingBottom(), most = Math.round(520 * getResources().getDisplayMetrics().density);
        if (getResources().getDisplayMetrics().widthPixels > most) {
            ViewGroup.LayoutParams size = panel.getLayoutParams();
            size.width = most;
            panel.setLayoutParams(size);
        }
        ViewCompat.setOnApplyWindowInsetsListener(panel, (v, all) -> {
            Insets bars = all.getInsets(WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout());
            v.setPadding(v.getPaddingLeft(), v.getPaddingTop(), v.getPaddingRight(), under + bars.bottom);
            return all;
        });
        changed();
    }

    private void set(WidgetLook look) {
        back.setProgress(Math.round((float) look.back / STEP));
        card.setProgress(Math.round((float) look.card / STEP));
        tone.check(look.tone.equals(WidgetLook.DAY) ? R.id.look_day : look.tone.equals(WidgetLook.NIGHT) ? R.id.look_night : R.id.look_auto);
    }

    private static String percent(int v) {
        return v == 0 ? "없음" : v + "%";
    }

    /** 고른 값을 글로 보이고 위젯에 바로 반영. 빠르게 움직이는 동안에는 마지막 값만 그림 */
    private void changed() {
        int on = tone.getCheckedRadioButtonId();
        WidgetLook look = new WidgetLook(back.getProgress() * STEP, card.getProgress() * STEP, on == R.id.look_day ? WidgetLook.DAY : on == R.id.look_night ? WidgetLook.NIGHT : WidgetLook.AUTO);
        ((TextView) findViewById(R.id.look_back_text)).setText(percent(look.back));
        ((TextView) findViewById(R.id.look_card_text)).setText(percent(look.card));
        ViewCompat.setStateDescription(back, percent(look.back));
        ViewCompat.setStateDescription(card, percent(look.card));
        next = look;
        Context app = getApplicationContext();
        disk.execute(() -> {
            if (next != look) return;
            try {
                HomeWidget.store(app).look(look);
            } catch (IOException e) {
                Log.w("LookActivity", e);
            }
            HomeWidget.refresh(app);
        });
    }

    @Override
    protected void onDestroy() {
        super.onDestroy();
        disk.shutdown(); // 이미 맡긴 마지막 값은 끝까지 저장됨
    }
}
