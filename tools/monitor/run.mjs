// Мониторинг и алерты на шоу (S-16): опрашивает /api/health и /api/ready, печатает в stdout
// (видно в `docker compose logs` или journalctl) и шлёт алерт в вебхук при сбое и при восстановлении.
// Зависимостей нет: node tools/monitor/run.mjs --help
import https from 'node:https';
import http from 'node:http';

const args = Object.fromEntries(process.argv.slice(2).map((a) => {
  const [k, v] = a.replace(/^--/, '').split('=');
  return [k, v ?? 'true'];
}));

if (args.help) {
  console.log(`Опрос /api/health и /api/ready, алерт в вебхук при сбое и восстановлении.

  --url=http://localhost:3000   адрес сервера
  --interval=15                 пауза между проверками, с
  --timeout=5                   таймаут одного запроса, с
  --fails=2                     подряд неудач до алерта «авария» (не шуметь из-за одного блика)
  --webhook=                    URL, куда POST-ить текст алерта (например, https://ntfy.sh/ваш-канал
                                 — бесплатно, без регистрации; или свой вебхук Slack/Discord с --json)
  --json                        тело алерта — {text: "..."} вместо обычного текста (для Slack/Discord)

  Переменные окружения MONITOR_URL и MONITOR_WEBHOOK_URL — то же самое, если ключ не передан.
  Код выхода: процесс не завершается сам, работает пока не остановят (Ctrl+C / systemd stop).`);
  process.exit(0);
}

const URL_BASE = args.url ?? process.env.MONITOR_URL ?? 'http://localhost:3000';
const INTERVAL_MS = Number(args.interval ?? 15) * 1000;
const TIMEOUT_MS = Number(args.timeout ?? 5) * 1000;
const FAILS_THRESHOLD = Math.max(1, Number(args.fails ?? 2));
const WEBHOOK = args.webhook ?? process.env.MONITOR_WEBHOOK_URL ?? null;
const AS_JSON = args.json === 'true';

const base = new URL(URL_BASE);
const client = base.protocol === 'https:' ? https : http;

function get(path) {
  return new Promise((resolve) => {
    const started = Date.now();
    const req = client.request({ hostname: base.hostname, port: base.port, path, method: 'GET', timeout: TIMEOUT_MS }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, ms: Date.now() - started, body: Buffer.concat(chunks).toString() }));
    });
    req.on('timeout', () => { req.destroy(new Error('timeout')); });
    req.on('error', (e) => resolve({ status: 0, ms: Date.now() - started, body: e.message }));
    req.end();
  });
}

function postText(url, text) {
  return new Promise((resolve) => {
    const u = new URL(url);
    const payload = Buffer.from(AS_JSON ? JSON.stringify({ text }) : text, 'utf8');
    const c = u.protocol === 'https:' ? https : http;
    const req = c.request({
      hostname: u.hostname, port: u.port, path: u.pathname + u.search, method: 'POST', timeout: TIMEOUT_MS,
      headers: { 'content-type': AS_JSON ? 'application/json' : 'text/plain; charset=utf-8', 'content-length': payload.length },
    }, (res) => { res.resume(); resolve(res.statusCode ?? 0); });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(0));
    req.write(payload);
    req.end();
  });
}

async function alert(text) {
  const line = `[${new Date().toISOString()}] АЛЕРТ: ${text}`;
  console.error(line);
  if (!WEBHOOK) return;
  const code = await postText(WEBHOOK, `WorldVision (${base.hostname}): ${text}`);
  if (code < 200 || code >= 300) console.error(`[${new Date().toISOString()}] вебхук ответил ${code || 'ошибкой сети'}`);
}

let consecutiveFails = 0;
let alerted = false; // уже оповестили об аварии — не слать повторно каждую проверку

async function tick() {
  const health = await get('/api/health');
  const ready = health.status === 200 ? await get('/api/ready') : { status: 0, ms: 0, body: '' };
  const ok = health.status === 200 && ready.status === 200;
  const stamp = new Date().toISOString();

  if (ok) {
    console.log(`[${stamp}] ok · health ${health.ms} мс · ready ${ready.ms} мс`);
    if (alerted) { await alert(`снова в порядке (health ${health.ms} мс, ready ${ready.ms} мс)`); alerted = false; }
    consecutiveFails = 0;
    return;
  }

  consecutiveFails++;
  const reason = health.status !== 200 ? `health → ${health.status || 'нет ответа'} (${health.body.slice(0, 120)})` : `ready → ${ready.status} (${ready.body.slice(0, 120)})`;
  console.log(`[${stamp}] сбой №${consecutiveFails}: ${reason}`);
  if (consecutiveFails >= FAILS_THRESHOLD && !alerted) { await alert(`${reason} (${consecutiveFails} проверок подряд)`); alerted = true; }
}

console.log(`Мониторинг ${URL_BASE}: проверка каждые ${INTERVAL_MS / 1000} с, алерт после ${FAILS_THRESHOLD} неудач подряд${WEBHOOK ? `, вебхук настроен` : ' (вебхук не задан — только лог)'}.`);
await tick();
setInterval(tick, INTERVAL_MS);
