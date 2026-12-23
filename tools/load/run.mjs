// Нагрузочный прогон приёма голосов: Exit Criteria R1 (3000 бюллетеней за 60 с) и NFR-01.
// Зависимостей нет: node tools/load/run.mjs --help
import http from 'node:http';
import { randomUUID } from 'node:crypto';

const args = Object.fromEntries(process.argv.slice(2).map((a) => {
  const [k, v] = a.replace(/^--/, '').split('=');
  return [k, v ?? 'true'];
}));

if (args.help) {
  console.log(`Нагрузка на POST /api/ballots.

  --url=http://localhost:3000   адрес сервера
  --total=3000                  сколько бюллетеней отправить
  --seconds=60                  за сколько секунд (скорость = total/seconds)
  --concurrency=200             максимум запросов в полёте
  --probe=SE                    код участника для замера «голос → табло» (NFR-02);
                                за него не голосует никто другой; probe=off выключает
  --warmup=50                   прогрев: столько запросов до замера, их не считаем
`);
  process.exit(0);
}

const URL_BASE = args.url ?? 'http://localhost:3000';
const TOTAL = Number(args.total ?? 3000);
const SECONDS = Number(args.seconds ?? 60);
const CONCURRENCY = Number(args.concurrency ?? 200);
const PROBE = args.probe === 'off' ? null : (args.probe ?? 'SE');
const WARMUP = Number(args.warmup ?? 50);

const base = new URL(URL_BASE);
const agent = new http.Agent({ keepAlive: true, maxSockets: CONCURRENCY + 8 });

function request(method, path, body, headers = {}) {
  const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
  return new Promise((resolve) => {
    const started = process.hrtime.bigint();
    const req = http.request({
      agent, method, host: base.hostname, port: base.port, path,
      headers: { ...(payload ? { 'content-type': 'application/json', 'content-length': payload.length } : {}), ...headers },
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({
        status: res.statusCode,
        ms: Number(process.hrtime.bigint() - started) / 1e6,
        body: Buffer.concat(chunks).toString(),
      }));
    });
    req.on('error', (e) => resolve({ status: 0, ms: Number(process.hrtime.bigint() - started) / 1e6, body: e.message }));
    if (payload) req.write(payload);
    req.end();
  });
}

const pct = (sorted, p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)] : NaN);
const ms = (x) => (Number.isFinite(x) ? `${x.toFixed(0)} мс` : '—');

/** Поток табло: запоминаем, когда у кода впервые появился нужный счёт. */
function watchBoard(onRow) {
  const req = http.request({ agent, method: 'GET', host: base.hostname, port: base.port, path: '/api/stream', headers: { accept: 'text/event-stream' } }, (res) => {
    let buf = '';
    res.setEncoding('utf8');
    res.on('data', (c) => {
      buf += c;
      let i;
      while ((i = buf.indexOf('\n\n')) !== -1) {
        const block = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const line = block.split('\n').find((l) => l.startsWith('data: '));
        if (!line) continue;
        try {
          const msg = JSON.parse(line.slice(6));
          if (msg.rows) onRow(msg, performance.now());
        } catch { /* hb и служебные кадры */ }
      }
    });
  });
  req.on('error', () => {});
  req.end();
  return () => req.destroy();
}

const event = JSON.parse((await request('GET', '/api/event')).body);
if (!event.contestants) { console.error('Нет активного события'); process.exit(1); }
if (event.window.status !== 'open') { console.error(`Окно голосования: ${event.window.status}, нужно open`); process.exit(1); }
const codes = event.contestants.map((c) => c.code).filter((c) => c !== PROBE);
const picksPerBallot = event.scoring.picksPerBallot;
if (codes.length < picksPerBallot) { console.error('Мало участников для бюллетеня'); process.exit(1); }

function ballot(n) {
  const start = n % codes.length;
  const picks = Array.from({ length: picksPerBallot }, (_, i) => ({ code: codes[(start + i) % codes.length] }));
  return { voteId: randomUUID(), sentAt: new Date().toISOString(), picks };
}

const send = (b, device) => request('POST', '/api/ballots', b, { 'x-device-id': device, 'x-turnstile-token': 'load-test' });

// Прогрев: первые соединения и планы запросов в PostgreSQL не должны попасть в замер.
for (let i = 0; i < WARMUP; i++) await send(ballot(i), `warmup-${randomUUID()}`);

console.log(`Прогон: ${TOTAL} бюллетеней за ${SECONDS} с (${(TOTAL / SECONDS).toFixed(0)}/с), в полёте до ${CONCURRENCY}`);

const lat = [];
const byStatus = new Map();
const byCode = new Map();
const bump = (m, k) => m.set(k, (m.get(k) ?? 0) + 1);

// Замер «голос → табло»: за PROBE не голосует больше никто, поэтому рост его счёта — это наш голос.
const probeMarks = [];
let probeExpected = null;
let probeSentAt = 0;
const stopBoard = PROBE ? watchBoard((msg, at) => {
  if (probeExpected === null) return;
  const row = msg.rows.find((r) => r.code === PROBE);
  if (row && row.score >= probeExpected) { probeMarks.push(at - probeSentAt); probeExpected = null; }
}) : null;

const startedAt = performance.now();
const gapMs = (SECONDS * 1000) / TOTAL;
let sent = 0;
let inFlight = 0;
let probeScore = 0;

async function fireProbe() {
  const b = { voteId: randomUUID(), sentAt: new Date().toISOString(), picks: [{ code: PROBE }, ...codes.slice(0, picksPerBallot - 1).map((c) => ({ code: c }))] };
  probeScore += event.scoring.scale[0];
  probeExpected = probeScore;
  probeSentAt = performance.now();
  const r = await send(b, `probe-${randomUUID()}`);
  if (r.status !== 201) { probeExpected = null; console.warn(`  проба отклонена: ${r.status} ${r.body.slice(0, 80)}`); }
}

await new Promise((done) => {
  const timer = setInterval(async () => {
    const due = Math.min(TOTAL, Math.floor((performance.now() - startedAt) / gapMs));
    while (sent < due && inFlight < CONCURRENCY) {
      const n = sent++;
      inFlight++;
      send(ballot(n), `load-${randomUUID()}`).then((r) => {
        inFlight--;
        lat.push(r.ms);
        bump(byStatus, r.status);
        if (r.status !== 201) {
          let code = 'не JSON';
          try { code = JSON.parse(r.body).code ?? code; } catch { /* сетевая ошибка */ }
          bump(byCode, `${r.status} ${code}`);
        }
      });
    }
    if (sent >= TOTAL && inFlight === 0) { clearInterval(timer); done(); }
  }, 5);
  // Пробы раз в 10 с, пока идёт нагрузка.
  if (PROBE) {
    const p = setInterval(() => { if (sent >= TOTAL) clearInterval(p); else fireProbe(); }, 10_000);
    setTimeout(fireProbe, 3000);
  }
});

const wall = (performance.now() - startedAt) / 1000;
await new Promise((r) => setTimeout(r, 2500)); // дать табло догнать последние голоса
stopBoard?.();

const sorted = [...lat].sort((a, b) => a - b);
const ok = byStatus.get(201) ?? 0;
const errors = lat.length - ok;

console.log(`
Отправлено:      ${lat.length} за ${wall.toFixed(1)} с (${(lat.length / wall).toFixed(0)}/с)
Принято (201):   ${ok}
Ошибки:          ${errors} (${((errors / lat.length) * 100).toFixed(2)} %)
p50 / p95 / p99: ${ms(pct(sorted, 50))} / ${ms(pct(sorted, 95))} / ${ms(pct(sorted, 99))}
max:             ${ms(sorted.at(-1))}`);
if (byCode.size) {
  console.log('Причины отказов:');
  for (const [k, v] of [...byCode].sort((a, b) => b[1] - a[1])) console.log(`  ${k}: ${v}`);
}
if (PROBE) {
  const p = [...probeMarks].sort((a, b) => a - b);
  console.log(`\nГолос → табло (NFR-02), ${p.length} проб: p50 ${ms(pct(p, 50))}, p95 ${ms(pct(p, 95))}, max ${ms(p.at(-1))}`);
}

// Критерии: Exit Criteria R1 (3000 за 60 с) и NFR-01 (p95 < 1 с, p99 < 2 с, ошибок < 1%).
const verdict = [
  ['ошибки < 1%', errors / lat.length < 0.01],
  ['p95 < 1 с', pct(sorted, 95) < 1000],
  ['p99 < 2 с', pct(sorted, 99) < 2000],
  ...(PROBE && probeMarks.length ? [['голос → табло p95 ≤ 2 с', pct([...probeMarks].sort((a, b) => a - b), 95) <= 2000]] : []),
];
console.log('');
for (const [name, pass] of verdict) console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}`);
agent.destroy();
process.exit(verdict.every(([, p]) => p) ? 0 : 1);
