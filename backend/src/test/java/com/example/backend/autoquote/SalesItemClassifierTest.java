package com.example.backend.autoquote;

import com.example.backend.autoquote.analytics.SalesItemClassifier;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;

import static org.junit.jupiter.api.Assertions.assertEquals;

/** 실제 이지폼 명세서에 적힌 표기들 — 소재 × 잔넬형식, 제품 묶음. */
class SalesItemClassifierTest {

    @ParameterizedTest
    @CsvSource(nullValues = "-", emptyValue = "", value = {
            "갈바에폭시,MIND BRIDGE,잔넬,갈바,에폭시",
            "스텐 에폭시,SHIRT MARKET,잔넬,스텐,에폭시",
            "일체형잔넬,로고(도장),잔넬,알미늄,일체형",
            "타카잔넬,설렁탕(시트부착),잔넬,알미늄,타카",
            "스텐비조명,LOTTE E&C(고무시공),잔넬,스텐,비조명",
            "갈바먹통도시락,E,잔넬,갈바,도시락",
            "갈바먹통잔넬,LIG,잔넬,갈바,먹통",
            "골드스텐후광,돈짱(까치발),잔넬,골드스텐,후광",
            "갈바채널(a/c캡),아름다움이,잔넬,갈바,전광",
            "200,1)갈바오사이(3M)시트부착,잔넬,갈바,오사이",
            "갈바,로고(측광),잔넬,갈바,측광",
            "갈바잔넬,로고,잔넬,갈바,형식 미표기",
            "200,갈바후렘(도장2도),프레임간판,-,-",
            "200/기소포함,갈바후렉스 지주/H:9990,지주간판,-,-",
            "스텐헤어라인,현수막게시대,판·절곡 제작물,-,-",
            "아크릴5t,RESERVE(도장포함),아크릴·포맥스,-,-",
            "아크릴/5T,MIUN,아크릴·포맥스,-,-",
            "검무광3T,STORAGE,아크릴·포맥스,-,-",
            "고무스카시30t,AABCC,고무스카시,-,-",
            "아크릴네온,LAUNDRY,아트네온,-,-",
            "실리콘네온,테두리용 (일체형)6개,LED·전원,-,-",
            "500-2,도장비(2도),도장·발색,-,-",
            "700,시트컷팅,시트·실사,-,-",
            "300,후렉스비조명(실사+잔넬보강대포함),후렉스·등박스,-,-",
            "100-2,유니온 방수형 400w-12V,LED·전원,-,-",
            "유니온,유니온 방수형 300W-12V,LED·전원,-,-",
            "완조립,완조립,조립·가공,-,-",
            "'',퀵발송 (다마스),운임,-,-",
            "'',세금계산서 청라어보,할인·계산서 차감,-,-",
            "'',DC,할인·계산서 차감,-,-",
            "'',유일닭강정,기타,-,-",
            "'','',기타,-,-",
    })
    void groups(String code, String item, String group, String material, String form) {
        assertEquals(new SalesItemClassifier.Kind(group, material, form), SalesItemClassifier.classify(code, item));
    }
}
