package app.liferhythm365;

import java.time.LocalDate;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import org.json.JSONObject;

/**
 * 언제 무엇을 알릴지. 앱이 넘겨준 요약(notice 설정 · 날마다의 러닝 시각)만으로 정하므로 앱이 닫혀 있어도 됩니다.
 * 알린 것은 이름(key)을 적어 두어 한 번만 알리고, 러닝 시각을 옮기면 이름이 바뀌어 새 시각에 다시 알립니다.
 */
final class NoticePlan {

    static final String RUN = "run", CLASH = "clash", CLOSE = "close";

    static final class One {

        final String kind, key;
        final LocalDate day; // 러닝 · 겹침: 뛰는 날, 마감: 마감할 날
        final LocalDateTime at, until; // 폰이 꺼져 있어 때를 놓쳤으면 until까지는 늦게라도 알림

        One(String kind, LocalDate day, LocalDateTime at, LocalDateTime until) {
            this.kind = kind;
            this.day = day;
            this.at = at;
            this.until = until;
            key = kind + "@" + (kind.equals(RUN) ? until : day);
        }
    }

    private NoticePlan() {}

    /** 러닝이 시작하는 때. 러닝이 없거나 시간표에 자리가 없으면 null */
    static LocalDateTime start(WidgetModel m, LocalDate d) {
        JSONObject run = m.run(d);
        String time = run == null ? "" : run.optString("time");
        return time.contains("~") ? d.atStartOfDay().plusMinutes(WidgetModel.min(time.substring(0, time.indexOf('~')))) : null;
    }

    /** 요약에 있는 날까지, 아직 알리지 않았고 지금도 알릴 만한 것. 이른 것부터 */
    static List<One> left(WidgetModel m, Set<String> told) {
        List<One> out = new ArrayList<>();
        JSONObject set = m.notice();
        LocalDateTime now = m.today.atStartOfDay().plusMinutes(m.now);
        for (LocalDate d = m.today; m.known(d); d = d.plusDays(1)) {
            LocalDateTime run = m.trained(d) || m.logged(d) ? null : start(m, d);
            if (run != null && set.has(RUN)) out.add(new One(RUN, d, run.minusMinutes(set.optInt(RUN)), run.plusMinutes(15)));
            LocalDate eve = d.minusDays(1);
            if (run != null && set.has(CLASH) && m.calendar() != null && !eve.isBefore(m.today)) out.add(new One(CLASH, d, eve.atStartOfDay().plusMinutes(set.optInt(CLASH)), eve.atTime(23, 30)));
            if (set.has(CLOSE) && (d.isAfter(m.today) || m.closedAt().isEmpty())) out.add(new One(CLOSE, d, d.atStartOfDay().plusMinutes(set.optInt(CLOSE)), d.atTime(23, 45)));
        }
        out.removeIf(x -> told.contains(x.key) || !now.isBefore(x.until));
        out.sort((x, y) -> x.at.compareTo(y.at));
        return out;
    }
}
