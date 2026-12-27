package app.liferhythm365;

import org.json.JSONException;
import org.json.JSONObject;

/** 위젯이 배경화면과 어울리게 고르는 것: 바탕과 칸이 얼마나 진한지(0 없음 ~ 100 비치지 않음), 밝은 색과 어두운 색 가운데 무엇을 쓰는지 */
final class WidgetLook {

    static final String AUTO = "auto", DAY = "day", NIGHT = "night";
    static final WidgetLook PLAIN = new WidgetLook(100, 100, AUTO);
    private static final int SEEN = 70; // 이보다 옅으면 배경화면이 색을 좌우함

    final int back, card;
    final String tone;

    WidgetLook(int back, int card, String tone) {
        this.back = Math.max(0, Math.min(100, back));
        this.card = Math.max(0, Math.min(100, card));
        this.tone = tone.equals(DAY) || tone.equals(NIGHT) ? tone : AUTO;
    }

    static WidgetLook of(JSONObject o) {
        return o == null ? PLAIN : new WidgetLook(o.optInt("back", 100), o.optInt("card", 100), o.optString("tone", AUTO));
    }

    JSONObject json() throws JSONException {
        return new JSONObject().put("back", back).put("card", card).put("tone", tone);
    }

    /** 칸에 쓸 색. 고른 것이 자동이면 폰의 밝은 · 어두운 화면을 따름. 배경화면이 많이 비치면 글자가 읽히도록 배경화면의 밝기(bright, 모르면 null)에 맞춤 */
    String card(Boolean bright) {
        return fit(bright, tone.equals(AUTO) ? back : Math.max(back, card));
    }

    /** 바탕과 그 위에 바로 놓이는 글자(날짜)에 쓸 색 */
    String head(Boolean bright) {
        return fit(bright, back);
    }

    private String fit(Boolean bright, int over) {
        return bright == null || over >= SEEN ? tone : bright ? DAY : NIGHT;
    }

    /** 바탕이 옅어서 날짜가 배경화면 위에 바로 놓인 것과 같은지 */
    boolean clear() {
        return back < 50;
    }

    /** 칸도 옅어서 칸 안의 글자까지 그런지 */
    boolean bare() {
        return clear() && card < 50;
    }

    /** 그림의 진하기 0 ~ 255 */
    static int alpha(int percent) {
        return Math.round(percent * 2.55f);
    }

    /** 러닝 칸은 늘 짙은 색이라 밝은 배경화면에서도 흰 글자가 읽히게 덜 비침 */
    int run() {
        return card + (100 - card) * 7 / 10;
    }
}
