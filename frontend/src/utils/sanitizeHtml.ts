/**
 * dangerouslySetInnerHTML 로 그리는 HTML 의 최소 정화(2026-12-17 보안 점검).
 *
 * 안내창 문구는 대부분 코드에 박힌 <b>·<br>·<span style> 이지만, 서버/워처가 돌려준
 * 메시지(r.message 등)도 섞여 들어간다. 그 안에 <script>·<img onerror> 같은 게 끼면
 * 관리자 화면에서 실행될 수 있어, 실행 가능한 태그·속성만 걷어낸다.
 * (서식 태그와 style 은 유지 → 기존 화면 모양 그대로)
 */
const BLOCKED_TAGS = new Set([
  // INPUT/BUTTON 등은 유지(명세서 확인창이 <input readonly> 를 씀) — on* 속성은 아래에서 제거됨.
  'SCRIPT', 'IFRAME', 'OBJECT', 'EMBED', 'LINK', 'META', 'BASE', 'FORM',
  'STYLE', 'SVG', 'MATH', 'TEMPLATE', 'FRAME', 'FRAMESET',
]);

const URL_ATTRS = new Set(['href', 'src', 'xlink:href', 'action', 'formaction', 'srcset']);

export function sanitizeHtml(html: string): string {
  if (!html) return '';
  if (typeof document === 'undefined') return html.replace(/</g, '&lt;');
  const tpl = document.createElement('template');
  tpl.innerHTML = html;
  const walk = (root: ParentNode) => {
    for (const el of Array.from(root.querySelectorAll('*'))) {
      if (BLOCKED_TAGS.has(el.tagName.toUpperCase())) {
        el.remove();
        continue;
      }
      for (const attr of Array.from(el.attributes)) {
        const name = attr.name.toLowerCase();
        const value = attr.value.replace(/[\s\u0000-\u001f]/g, '').toLowerCase();
        if (name.startsWith('on')) {
          el.removeAttribute(attr.name);
        } else if (URL_ATTRS.has(name) && /^(javascript|vbscript|data):/.test(value)) {
          el.removeAttribute(attr.name);
        } else if (name === 'style' && /expression\(|url\(\s*['"]?\s*javascript:/i.test(attr.value)) {
          el.removeAttribute(attr.name);
        }
      }
    }
  };
  walk(tpl.content);
  return tpl.innerHTML;
}
