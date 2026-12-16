// =====================================================================
//  HD사인 QR 작업완료 스캐너  (ATOM Lite + Atomic QRCode2 Base)
//
//  작업지시서 QR(https://hdsigncraft.com/p/{주문번호})을 찍으면
//  hdsign 의 기존 모바일 [작업완료]와 같은 API 로 완료 신고를 보낸다.
//    POST /api/public/worksheets/{주문번호}/worker-complete
//    body: {"worker": "<기계 이름>"}   예) "QR 시트커팅실"
//
//  자리 = 폰 설정 화면의 드롭다운에서 고른다 (홈페이지 'QR 기계 배치 현황'과 같은 표).
//    찍으면 사람 이름이 아니라 '기계 이름' 하나로 완료 신고 → 작업현황엔 자리 이름(시트커팅실)이 뜨고,
//    부서 점은 홈페이지가 그 자리 사람들이 속한 부서를 알아서 초록으로 칠한다.
//    ⚠️ 기계 이름은 홈페이지 frontend/src/data/workers.js 의 QR_MACHINES name 과 글자까지 같아야 한다.
//    테스트용(QR스캐너)은 부서 점에 영향 없음, 작업현황에 '추가' 단계로만 보임.
//
//  필요한 라이브러리: WiFiManager (tzapu)
//
//  LED
//    파랑        와이파이 연결 중
//    보라        설정 모드 → 폰으로 HDSIGN-QR 접속
//    초록 1초    와이파이 연결 성공 / 완료 신고 성공
//    빨강 2번    주문을 못 찾음 또는 이미 마감된 작업
//    주황 2번    서버 연결 실패 (다시 찍어보세요)
//    주황 유지   와이파이 끊김
//    빨강 유지   버튼 5초 → 와이파이·자리 초기화 후 재시작
// =====================================================================
#include <WiFi.h>
#include <WiFiManager.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <Preferences.h>

#define QR_RX   22
#define QR_TX   19
#define BTN     39
#define LED     27

const char* API_BASE = "https://hdsign-production.up.railway.app";

// ── QR 기계 배치표 (홈페이지 QR 기계 배치 현황 / workers.js QR_MACHINES 와 동일) ──
struct Seat { const char* label; const char* name; };
const Seat SEATS[] = {
  {"테스트용 (QR스캐너)",   "QR스캐너"},
  {"5층 아크릴부(레이져)",  "QR 아크릴부(레이져)"},
  {"4층 캡/일체형",         "QR 캡/일체형"},
  {"4층 시트커팅실",        "QR 시트커팅실"},
  {"4층 에폭시",            "QR 에폭시"},
  {"4층 LED조립",           "QR LED조립"},
  {"3층 김민우과장",        "QR 김민우과장"},
  {"3층 신문식과장",        "QR 신문식과장"},
  {"1층 도장실",            "QR 도장실"},
  {"1층 배송1팀",           "QR 배송1팀"},
};
const int SEAT_COUNT = sizeof(SEATS) / sizeof(SEATS[0]);

Preferences prefs;
int seatIndex = 0;
String scannerName = "QR스캐너";   // 고른 자리의 기계 이름 (완료 기록에 이 이름이 남음)
bool shouldSave = false;

// ---------------------------------------------------------------------
void led(uint8_t r, uint8_t g, uint8_t b) { neopixelWrite(LED, r, g, b); }

void blink(uint8_t r, uint8_t g, uint8_t b, int times, int ms) {
  for (int i = 0; i < times; i++) {
    led(r, g, b); delay(ms);
    led(0, 0, 0); delay(ms);
  }
}

// 설정 명령 전송. 스캐너가 응답(0x22 ...)을 주면 true. 안 주면 최대 3번 재시도.
bool sendCmd(const uint8_t *c, size_t n) {
  for (int attempt = 0; attempt < 3; attempt++) {
    while (Serial1.available()) Serial1.read();
    Serial1.write(c, n);
    unsigned long t = millis();
    while (millis() - t < 300) {
      if (Serial1.available()) {
        uint8_t b = Serial1.read();
        if (b == 0x22) {
          delay(20);
          while (Serial1.available()) Serial1.read();
          return true;
        }
      }
    }
  }
  return false;
}

// 한글 등 URL 에 그대로 못 넣는 글자만 %XX 로 바꾼다 (이미 %XX 인 건 그대로 둠)
String urlEncodePath(const String &s) {
  const char *hex = "0123456789ABCDEF";
  String out;
  for (int i = 0; i < s.length(); i++) {
    uint8_t c = (uint8_t)s[i];
    if (isalnum(c) || c == '-' || c == '_' || c == '.' || c == '~' || c == '%') {
      out += (char)c;
    } else {
      out += '%';
      out += hex[c >> 4];
      out += hex[c & 0x0F];
    }
  }
  return out;
}

// QR 내용에서 주문번호 부분만 꺼낸다
//   "https://hdsigncraft.com/p/%EC%A3%BC%EB%AC%B8-261216-03" → "%EC%A3%BC%EB%AC%B8-261216-03"
//   "주문-261216-03" 처럼 주문번호만 있어도 그대로 사용
String extractOrderNumber(String data) {
  data.trim();
  int p = data.indexOf("/p/");
  if (p >= 0) data = data.substring(p + 3);
  int q = data.indexOf('?');  if (q >= 0) data = data.substring(0, q);
  int h = data.indexOf('#');  if (h >= 0) data = data.substring(0, h);
  while (data.endsWith("/")) data.remove(data.length() - 1);
  return data;
}

String jsonEscape(const String &s) {
  String out;
  for (int i = 0; i < s.length(); i++) {
    char c = s[i];
    if (c == '"' || c == '\\') out += '\\';
    out += c;
  }
  return out;
}

// 기계 이름으로 완료 신고 한 번. 반환: HTTP 코드 (실패 시 음수)
int reportComplete(const String &orderNumber) {
  WiFiClientSecure client;
  client.setInsecure();               // 파일럿용: 인증서 검증 생략
  HTTPClient http;
  String url = String(API_BASE) + "/api/public/worksheets/"
             + urlEncodePath(orderNumber) + "/worker-complete";
  if (!http.begin(client, url)) return -1;
  http.setTimeout(8000);
  http.addHeader("Content-Type", "application/json");
  String body = "{\"worker\":\"" + jsonEscape(scannerName) + "\"}";
  int code = http.POST(body);
  Serial.printf("POST %s (%s) -> %d\n", url.c_str(), scannerName.c_str(), code);
  if (code > 0) Serial.println(http.getString());
  http.end();
  return code;
}

// ---------------------------------------------------------------------
void setup() {
  Serial.begin(115200);
  delay(300);
  Serial1.begin(115200, SERIAL_8N1, QR_RX, QR_TX);
  pinMode(BTN, INPUT);

  prefs.begin("hdsign", false);
  seatIndex = prefs.getInt("seat", 0);
  if (seatIndex < 0 || seatIndex >= SEAT_COUNT) seatIndex = 0;
  scannerName = SEATS[seatIndex].name;

  // 설정 화면의 자리 드롭다운 (고르면 숨은 입력칸 'seat' 에 번호가 들어감)
  static String seatHtml;
  seatHtml = "<br><label for='seatsel'><b>스캐너 자리</b></label>"
             "<select id='seatsel' style='width:100%;padding:8px;font-size:16px' "
             "onchange=\"document.getElementById('seat').value=this.value\">";
  for (int i = 0; i < SEAT_COUNT; i++) {
    seatHtml += "<option value='" + String(i) + "'" + (i == seatIndex ? " selected" : "") + ">";
    seatHtml += String(SEATS[i].label) + "</option>";
  }
  seatHtml += "</select><br>";
  static char seatDefault[4];
  snprintf(seatDefault, sizeof(seatDefault), "%d", seatIndex);

  // 와이파이 + 자리 설정
  led(0, 0, 40);
  WiFi.mode(WIFI_STA);
  WiFiManager wm;
  WiFiManagerParameter seatSelect(seatHtml.c_str());
  WiFiManagerParameter seatParam("seat", "", seatDefault, 3, "type='hidden'");
  wm.addParameter(&seatSelect);
  wm.addParameter(&seatParam);
  wm.setSaveConfigCallback([]() { shouldSave = true; });
  wm.setConnectTimeout(20);
  wm.setAPCallback([](WiFiManager*) { led(40, 0, 40); });
  wm.autoConnect("HDSIGN-QR");
  WiFi.setAutoReconnect(true);

  if (shouldSave) {
    int idx = atoi(seatParam.getValue());
    if (idx >= 0 && idx < SEAT_COUNT) {
      seatIndex = idx;
      scannerName = SEATS[seatIndex].name;
      prefs.putInt("seat", seatIndex);
    }
  }
  Serial.println("연결됨: " + WiFi.localIP().toString() + " / 자리: " + SEATS[seatIndex].label + " / 기계 이름: " + scannerName);
  led(0, 40, 0); delay(1000); led(0, 0, 0);

  // 스캐너 설정
  const uint8_t motionMode[] = {0x21, 0x61, 0x41, 0x05};       // 동작 감지 모드
  const uint8_t fillLight[]  = {0x21, 0x62, 0x41, 0x02};       // 조명: 스캔할 때만
  const uint8_t brightness[] = {0x21, 0x62, 0x48, 30};         // 조명 밝기 30%
  const uint8_t posLight[]   = {0x21, 0x62, 0x42, 0x02};       // 조준등: 스캔할 때만
  const uint8_t sameCode[]   = {0x21, 0x64, 0x82, 0x0B, 0xB8}; // 같은 QR 3초 간격
  delay(500);
  int ok = 0;
  ok += sendCmd(motionMode, 4);
  ok += sendCmd(fillLight, 4);
  ok += sendCmd(brightness, 4);
  ok += sendCmd(posLight, 4);
  ok += sendCmd(sameCode, 5);
  Serial.printf("스캐너 설정 응답: %d/5\n", ok);

  // 설정 결과를 LED 로 표시: 하양 깜빡 횟수 = 스캐너가 받아들인 설정 개수 (정상 5번)
  delay(500);
  blink(30, 30, 30, ok, 250);
  if (ok == 0) blink(40, 0, 0, 5, 100);   // 하나도 안 먹히면 빨강 빠르게 5번
  Serial.println("준비됨");
}

void loop() {
  // 버튼 5초 → 와이파이·자리 초기화
  static unsigned long pressStart = 0;
  if (digitalRead(BTN) == LOW) {
    if (pressStart == 0) pressStart = millis();
    if (millis() - pressStart > 5000) {
      led(40, 0, 0);
      prefs.remove("seat");
      WiFiManager wm; wm.resetSettings();
      delay(1000); ESP.restart();
    }
  } else pressStart = 0;

  if (WiFi.status() != WL_CONNECTED) led(40, 20, 0);
  else led(0, 0, 0);

  // 스캔 읽기
  if (!Serial1.available()) return;
  String data = "";
  unsigned long last = millis();
  while (millis() - last < 20) {
    if (Serial1.available()) { data += (char)Serial1.read(); last = millis(); }
  }
  if (data.length() == 0) return;
  if ((uint8_t)data[0] == 0x22 || (uint8_t)data[0] == 0x33) return;  // 명령 응답 무시

  String orderNumber = extractOrderNumber(data);
  Serial.println("스캔: " + data + "  → 주문번호: " + orderNumber);
  if (orderNumber.length() == 0) { blink(40, 0, 0, 2, 200); return; }

  if (WiFi.status() != WL_CONNECTED) { blink(40, 20, 0, 2, 200); return; }

  led(0, 0, 40);                       // 전송 중 파랑
  int code = reportComplete(orderNumber);
  if (code == 200)                     { led(0, 40, 0); delay(1000); led(0, 0, 0); }
  else if (code == 400 || code == 404) { blink(40, 0, 0, 2, 300); }   // 없음 / 이미 마감
  else                                 { blink(40, 20, 0, 2, 300); }  // 네트워크·서버 오류
}
