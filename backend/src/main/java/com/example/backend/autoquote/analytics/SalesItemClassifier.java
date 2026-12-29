package com.example.backend.autoquote.analytics;

import java.util.List;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * 명세서 한 줄 → 매출분석 묶음(사용자 2026-12-29). 품목코드 표기가 제각각이라 단어로 크게 묶는다.
 * <ul>
 *   <li>잔넬 = 소재(갈바·스텐·골드스텐·알미늄…) × 잔넬형식(에폭시·일체형·비조명·먹통·도시락… 전부 한 축)</li>
 *   <li>그 밖의 간판은 홈페이지 제품사진 분류(프레임간판·지주간판·아크릴/포맥스·고무스카시·아트네온)</li>
 *   <li>나머지(LED·도장·운임…)는 부속 묶음</li>
 * </ul>
 * 숫자 코드도 뜻이 있다: 500=도장비, 700·701=시트, 400=실사, 300=후렉스, 103=등박스, 200=후렘류, 100·0000x=LED/전원.
 */
public final class SalesItemClassifier {

    private SalesItemClassifier() {
    }

    /** material·form 은 잔넬일 때만(아니면 null). */
    public record Kind(String group, String material, String form) {
    }

    public static final String CHANNEL = "잔넬";
    public static final String NO_FORM = "형식 미표기";
    static final String PLATE = "판·절곡 제작물";
    static final String FRAME = "프레임간판";
    static final String POLE = "지주간판";
    static final String ACRYL = "아크릴·포맥스";
    static final String RUBBER = "고무스카시";
    static final String NEON = "아트네온";
    static final String FLEX = "후렉스·등박스";
    static final String LED = "LED·전원";
    static final String PAINT = "도장·발색";
    static final String WORK = "조립·가공";
    static final String SHEET = "시트·실사";
    static final String SHIP = "운임";
    static final String MINUS = "할인·계산서 차감";
    static final String ETC = "기타";

    private record Rule(String name, Pattern p) {
    }

    private static Rule r(String name, String regex) {
        return new Rule(name, Pattern.compile(regex));
    }

    /** 두 형식이 같이 적히면 앞의 것(먹통도시락 → 도시락, 일체형 전후광 → 일체형). */
    private static final List<Rule> FORMS = List.of(
            r("에폭시", "에폭시"), r("일체형", "일체형"), r("타카", "타카"), r("오사이", "오사이"),
            r("도시락", "도시락"), r("측광", "측광"), r("전후광", "전후광|전/후광|전,후광"), r("후광", "후광"),
            r("전광", "전광|캡"), r("먹통", "먹통"), r("비조명", "비조명"));

    private static final List<Rule> MATERIALS = List.of(
            r("골드스텐", "골드|티타늄"), r("스텐", "스텐|스테인|sus"), r("갈바", "갈바"),
            r("알미늄", "알미늄|알루미늄|타카|일체형"), r("철판", "철판"), r("아크릴", "아크릴"));

    /** 간판이 아닌 줄(부속·작업비) — 코드에서 먼저, 없으면 품목에서 찾는다. */
    private static final List<Rule> PARTS = List.of(
            r(MINUS, "할인|네고|계산서|^[^0-9a-z가-힣]*d/?c[^0-9a-z가-힣]*$"),
            r(FLEX, "후렉스|등박스|천갈이"),
            r(LED, "네온|led조립|엘이디|smd|kpl|kdl|apl|\\bkr\\d|모듈|넘버원|로웬|미들라이트|미니원|smps|안정기|유니온|인터원|아톰|위즈|컨버터|조광기|타이머|아답터|구백색|엘광등|^우리$|^l\\d+$|^it[- ]?\\d|\\d+w\\b|전선|^led"),
            r(PLATE, "후렘|프레임|행잉|지주|트러스|파이프|각관|입간판|까치발|브라켓|앵글|게시봉|경관바"),
            r(PAINT, "도장비|발색|^도장|페인트"),
            r(PLATE, "스텐|스테인|sus|골드|티타늄|신주|황동|부식|현판|금경|갈바|철판|잔넬|채널|알미늄|알루미늄|절곡"),
            r(ACRYL, "아크|포맥|포백|포낵|스카시|피시|광?pc|렉산|고무|아스텔|무광|무아|[쓰스]리|투명\\s*\\d|[아포]\\s*/?\\d+\\s*t|자작나무|백색?포|회색포|^\\d+t$"),
            r(SHEET, "시트|실사|에칭|현수막|배너|인쇄|출력|도안|현도|썬팅|uv|필름"),
            r(SHIP, "퀵|택배|화물|화믈|용달|다마스|라보|[\\d.]+톤|운임|오토바이|배송"),
            r(WORK, "조립|부착|타공|용접|가공|[컷커]팅|재단|제작비|작업비|시공|출장|개포장"));

    private static final Pattern NUM_CODE = Pattern.compile("^(\\d+)(-\\d+)?(?=/|$|\\s)");
    private static final Pattern NOT_SIGN = Pattern.compile("도장비|조립비|부착비|도안|컷팅만|퀵|화물|^완조립");
    private static final Pattern FRAMEY = Pattern.compile("후렘|프레임|행잉|입간판");
    private static final Pattern NOT_FRAME = Pattern.compile("액자|유리|종이");
    private static final Pattern METAL = Pattern.compile("갈바|스텐|스테인|골드|티타늄");

    public static Kind classify(String code, String item) {
        String c = code == null ? "" : code.trim().toLowerCase(Locale.ROOT);
        String i = item == null ? "" : item.trim().toLowerCase(Locale.ROOT);
        Matcher m = NUM_CODE.matcher(c);
        String num = m.find() ? m.group(1) : null;
        String sub = num == null ? null : m.group(2);
        if (has(i, "계산서") || (c.isEmpty() || num != null) && MINUS.equals(first(PARTS, i))) {
            return part(MINUS);
        }
        if (num != null) {
            if (num.equals("500")) {
                return part(PAINT);
            }
            if (num.equals("700") || num.equals("701") || num.equals("400")) {
                return part(SHEET);
            }
            if (num.equals("300") && sub != null || num.equals("100") || num.equals("14")) {
                return part(LED);
            }
            if (num.equals("300") || num.equals("103")) {
                return part(FLEX);
            }
            if (num.equals("0001") && "-5".equals(sub)) {
                return part(PAINT); // 부식·발색
            }
            if (num.equals("00")) {
                return part(ETC); // 양면테이프 등 부자재
            }
            if (num.startsWith("0")) {
                return part(LED);
            }
        }
        boolean blankCode = c.isEmpty() || num != null;
        Kind sign = sign(c, i, blankCode, "200".equals(num) || "20".equals(num));
        if (sign != null) {
            return sign;
        }
        String byCode = num == null ? first(PARTS, c) : null;
        String g = byCode != null ? byCode : first(PARTS, i);
        return part(g == null ? ETC : g);
    }

    private static Kind sign(String c, String i, boolean blankCode, boolean frameCode) {
        String t = blankCode ? (c + " " + i).trim() : c;
        if (NOT_SIGN.matcher(t).find()) {
            return null;
        }
        String form = first(FORMS, t);
        // 소재만 적힌 코드(갈바·스텐잔넬…)는 품목에 적힌 형식까지 본다.
        if (form == null && c.matches("(갈바|스텐|골드스텐|아크릴)?\\s*(잔넬|채널)?")) {
            form = first(FORMS, i);
        }
        if (has(t, "아크릴네온") || has(c, "조각사인")) {
            return part(NEON);
        }
        if (has(t, "네온")) {
            return null;
        }
        if ("일체형".equals(form) || "타카".equals(form) || "에폭시".equals(form)) {
            return channel(t + " " + i, form);
        }
        if (has(t, "지주")) {
            return part(POLE);
        }
        if (FRAMEY.matcher(t).find() && !NOT_FRAME.matcher(t).find()) {
            return part(FRAME);
        }
        boolean metal = METAL.matcher(t).find();
        boolean box = has(t, "잔넬") && !has(t, "보강대") || has(t, "채널");
        if (!metal && !box && !has(t, "시공") && (has(t, "스카시") || has(t, "고무"))) {
            return part(RUBBER);
        }
        if (form != null && (metal || box || has(t, "아크릴") && !"비조명".equals(form))) {
            return channel(t, form);
        }
        if (box) {
            return channel(t, NO_FORM);
        }
        return metal || frameCode ? part(PLATE) : null;
    }

    private static Kind channel(String t, String form) {
        String mat = first(MATERIALS, t);
        return new Kind(CHANNEL, mat == null ? "소재 미표기" : mat, form);
    }

    private static Kind part(String g) {
        return new Kind(g, null, null);
    }

    private static boolean has(String s, String word) {
        return s.contains(word);
    }

    private static String first(List<Rule> rules, String t) {
        if (t.isEmpty()) {
            return null;
        }
        for (Rule x : rules) {
            if (x.p().matcher(t).find()) {
                return x.name();
            }
        }
        return null;
    }
}
