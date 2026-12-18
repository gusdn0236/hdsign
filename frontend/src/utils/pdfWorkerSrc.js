// pdf.js 워커 주소 — 최신 브라우저는 기본판, 구형(legacyPolyfills 가 보완한 브라우저)은
// legacy 판(구형 문법·기능 대응). 워커는 별도 스레드라 메인 쪽 보완 코드가 안 닿기 때문.
// 같은 버전이라 메인(기본판)과 워커(legacy) 를 섞어 써도 통신 규약은 같다.
import modernWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import legacyWorkerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';

const useLegacy = typeof window !== 'undefined' && window.__HD_LEGACY_JS === true;

export default useLegacy ? legacyWorkerUrl : modernWorkerUrl;
