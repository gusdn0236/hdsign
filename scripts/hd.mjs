#!/usr/bin/env node
// HD사인 홈페이지 조회 도구(읽기만). 안경 코딩 모드의 Claude Code 가 씀.
// 토큰 절약: 거르기·정렬·합산은 전부 여기서 하고, 필요한 줄만 짧은 글로 출력한다(원본 JSON·주소·경로는 안 내보냄).
// 사용법: node scripts/hd.mjs help
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'

const BASE = process.env.HD_API || 'https://hdsign-production.up.railway.app'
const HELP = `지시서  orders [--due 오늘|내일|이번주|다음주|지남|날짜|날짜~날짜] [--client 이름] [--dept 부서] [--q 글자] [--done] [--sort 납기|거래처|최근] [--by 거래처|납기|부서]
        order 번호
명세서  statements [--client 이름] [--order 번호] [--q 품목] [--when 기간] [--rows]
매출    sales [--when 오늘|어제|이번주|이번달|지난달|올해|2026-11|날짜~날짜] [--client 이름] [--by 거래처|날짜]
거래처  clients 이름
공통    --limit 줄수(기본 10)`

const fail = m => { console.log(m); process.exit(1) }

// ───────── 날짜 ─────────
const iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const now = new Date()
const day = (n, base = now) => new Date(base.getFullYear(), base.getMonth(), base.getDate() + n)
const monday = day(-((now.getDay() + 6) % 7))
const month = n => [iso(new Date(now.getFullYear(), now.getMonth() + n, 1)), iso(new Date(now.getFullYear(), now.getMonth() + n + 1, 0))]
function range(text) {
  const t = text.replace(/\s+/g, '')
  const named = {
    오늘: [day(0), day(0)], 내일: [day(1), day(1)], 모레: [day(2), day(2)], 어제: [day(-1), day(-1)],
    이번주: [monday, day(6, monday)], 다음주: [day(7, monday), day(13, monday)], 지난주: [day(-7, monday), day(-1, monday)],
  }[t]
  if (named) return named.map(iso)
  if (t === '지남') return ['', iso(day(-1))]
  if (t === '이번달') return month(0)
  if (t === '다음달') return month(1)
  if (t === '지난달') return month(-1)
  if (t === '올해') return [`${now.getFullYear()}-01-01`, `${now.getFullYear()}-12-31`]
  const ok = d => { const x = new Date(`${d}T00:00:00`); return !isNaN(x) && iso(x) === d }
  const m = t.match(/^(\d{4})-(\d{2})$/)
  if (m && +m[2] >= 1 && +m[2] <= 12) return [`${t}-01`, iso(new Date(+m[1], +m[2], 0))]
  const [a, b = a] = t.split('~')
  if (ok(a) && ok(b) && a <= b) return [a, b]
  return fail(`기간을 모르겠어요: ${text} (예: 오늘, 이번달, 2026-11, 2026-12-01~2026-12-15)`)
}

// ───────── 조회 ─────────
async function get(path, params = {}) {
  const url = new URL(BASE + path)
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') url.searchParams.set(k, v)
  const headers = {}
  if (path.startsWith('/api/readonly/')) {
    try { headers['X-HD-Read-Key'] = readFileSync(join(homedir(), '.hdsign', 'readonly.key'), 'utf8').trim() } catch { fail('읽기 전용 열쇠가 이 노트북에 없어요 (~/.hdsign/readonly.key).') }
  }
  let r
  try { r = await fetch(url, { headers, signal: AbortSignal.timeout(20000) }) } catch { fail('홈페이지 서버에 연결하지 못했어요.') }
  if (r.status === 401 || r.status === 403) fail('명세서·매출·거래처 조회가 아직 안 열렸어요 (서버에 읽기 전용 열쇠 등록 필요).')
  if (r.status === 404) fail('찾지 못했어요.')
  if (!r.ok) fail(`서버 오류 ${r.status}`)
  return r.json()
}

// ───────── 출력 ─────────
const squeeze = s => String(s ?? '').normalize('NFC').replace(/\s+/g, '').toUpperCase()
const has = (s, q) => String(q).trim().split(/\s+/).every(w => squeeze(s).includes(squeeze(w)))
const cut = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n) + '…' : t }
const name = x => String(x.title || x.originalPdfFilename || '').normalize('NFC').replace(/\.(pdf|fs|ai)$/i, '')
const won = n => Number(n).toLocaleString('ko-KR') + '원'
const md = d => (d ? d.slice(0, 4) === String(now.getFullYear()) ? d.slice(5) : d : '미정')
const WAY = { CARGO: '화물/택배', QUICK: '퀵', DIRECT: '우리가 납품', PICKUP: '찾으러 오심', LOCAL_CARGO: '용달', TBD: '배송미정' }
function print(head, lines, limit) {
  console.log([head, ...lines.slice(0, limit), ...(lines.length > limit ? [`…외 ${lines.length - limit}건`] : [])].join('\n'))
}
function group(list, keys) {
  const m = new Map()
  for (const x of list) for (const k of keys(x)) m.set(k, (m.get(k) || 0) + 1)
  return m
}

// ───────── 명령 ─────────
async function orders(o, limit) {
  let list, note = ''
  if (o.done) {
    // 완료 건은 30일 단위. 거르는 조건이 있으면 최대 90일까지 더 봄
    list = []
    let page = 0, seen = 0
    while (page != null && seen < (o.client || o.q || o.due ? 3 : 1)) {
      const r = await get('/api/public/worksheets/completed', { page: String(page) })
      list.push(...r.items); page = r.nextPage; seen++
    }
    note = ` (완료 처리 최근 ${seen * 30}일)`
  } else list = await get('/api/public/worksheets')
  if (o.due) { const [a, b] = range(o.due); list = list.filter(x => x.dueDate && x.dueDate >= a && x.dueDate <= b) }
  if (o.client) list = list.filter(x => has(x.companyName, o.client))
  if (o.dept) list = list.filter(x => (x.departmentTags || []).some(t => has(t, o.dept)))
  if (o.q) list = list.filter(x => has([x.orderNumber, name(x), x.companyName, x.worksheetChangeNote].join(' '), o.q))
  const head = `${o.done ? '완료' : '진행 중'} 지시서 ${list.length}건${note}`
  if (o.by) {
    const keys = { 거래처: x => [x.companyName || '(없음)'], 납기: x => [md(x.dueDate)], 부서: x => (x.departmentTags?.length ? x.departmentTags : ['(부서 없음)']) }[o.by] || fail('--by 는 거래처, 납기, 부서 중 하나예요.')
    const rows = [...group(list, keys)].sort((a, b) => (o.by === '납기' ? a[0].localeCompare(b[0]) : b[1] - a[1]))
    return print(head, rows.map(([k, n]) => `${k} ${n}`), limit)
  }
  const due = x => x.dueDate || '9999'
  const recent = x => x.deletedAt || x.worksheetUpdatedAt || ''
  const sorts = {
    납기: (a, b) => due(a).localeCompare(due(b)),
    거래처: (a, b) => String(a.companyName).localeCompare(String(b.companyName), 'ko') || due(a).localeCompare(due(b)),
    최근: (a, b) => recent(b).localeCompare(recent(a)),
  }
  list.sort(sorts[o.sort || (o.done ? '최근' : '납기')] || fail('--sort 는 납기, 거래처, 최근 중 하나예요.'))
  print(head, list.map(x => [md(x.dueDate) + (x.dueTime ? ' ' + x.dueTime : ''), x.companyName, cut(name(x), 30), WAY[x.deliveryMethod], x.orderNumber].filter(Boolean).join(' | ')), limit)
}

async function order(no) {
  if (!no) fail('주문번호를 적어 주세요.')
  if (/^\d/.test(no)) no = `주문-${no}`
  const x = await get('/api/public/worksheets/' + encodeURIComponent(no))
  const done = x.workerCompletions || []
  print(`${x.orderNumber} | ${x.companyName} | ${cut(name(x), 60)}`, [
    `납기 ${md(x.dueDate)}${x.dueTime ? ' ' + x.dueTime : ''} | ${WAY[x.deliveryMethod] || '배송 미정'} | ${x.deletedAt ? '작업완료' : '진행 중'}`,
    x.departmentTags?.length && `부서 ${x.departmentTags.join(', ')}`,
    done.length && `완료한 사람 ${done.map(w => `${w.worker}(${(w.completedAt || '').slice(5, 16).replace('T', ' ')})`).join(', ')}`,
    x.note && `요청 ${cut(x.note, 300)}`,
    x.additionalItems && `추가 ${cut(x.additionalItems, 200)}`,
    x.worksheetChangeNote && `변경 ${cut(x.worksheetChangeNote, 300)}`,
    x.evidenceCount && `사진 ${x.evidenceCount}장`,
  ].filter(Boolean), 20)
}

async function statements(o, limit) {
  const [from, to] = o.when ? range(o.when) : []
  const r = await get('/api/readonly/statements', { client: o.client, order: o.order, text: o.q, from, to, limit: String(limit) })
  const lines = r.items.map(s => {
    const rows = o.q ? s.rows.filter(x => has(x.품목코드 + x.품목 + x.규격, o.q)) : s.rows
    const first = `${md(s.date)} | ${s.client} | ${cut(name(s), 30)} | ${s.sharedWith ? `${s.sharedWith} 에 합침` : won(s.total)}${s.finished ? '' : ' (임시저장)'} | ${s.orderNumber}`
    if (!o.rows && !o.order && !o.q) return first
    return [first, ...rows.slice(0, 15).map(x => '  ' + [cut(x.품목 || x.품목코드, 40), x.규격, x.수량 && `${x.수량}개`, x.단가 && `단가 ${x.단가}`].filter(Boolean).join(' / ')),
      ...(rows.length > 15 ? [`  …외 ${rows.length - 15}줄`] : [])].join('\n')
  })
  console.log([`명세서 ${r.count}건`, ...lines, ...(r.count > lines.length ? [`…외 ${r.count - lines.length}건`] : [])].join('\n'))
}

async function sales(o, limit) {
  const [from, to] = range(o.when || '이번달')
  const r = await get('/api/readonly/sales', { from, to, client: o.client })
  const by = o.by && ({ 거래처: r.clients, 날짜: r.days }[o.by] || fail('--by 는 거래처, 날짜 중 하나예요.'))
  print(`매출 ${from}~${to}${o.client ? ` ${o.client}` : ''}: ${won(r.total)}, 명세서 ${r.count}건 (부가세 제외, 이지폼 입력 끝난 것만)`,
    (by || []).map(x => `${o.by === '날짜' ? md(x.name) : x.name} ${won(x.total)} ${x.count}건`), limit)
}

async function clients(q) {
  if (!q) fail('거래처 이름을 적어 주세요.')
  const r = await get('/api/readonly/clients', { q })
  print(`거래처 ${r.items.length}곳`, r.items.map(c => [c.company, c.contact, c.phone, c.email].filter(Boolean).join(' | ')), 10)
}

let args
try {
  const s = { type: 'string' }, b = { type: 'boolean' }
  args = parseArgs({ allowPositionals: true, options: { due: s, when: s, client: s, dept: s, q: s, order: s, sort: s, by: s, limit: s, done: b, rows: b } })
} catch (e) { fail(`${e.message.split('\n')[0]}\n${HELP}`) }
const { values: o, positionals: [cmd, ...rest] } = args
const limit = Math.min(50, Math.max(1, Number(o.limit) || 10))
const run = { orders: () => orders(o, limit), order: () => order(rest[0]), statements: () => statements(o, limit), sales: () => sales(o, limit), clients: () => clients(rest.join(' ')) }[cmd]
if (run) await run()
else console.log(HELP)
