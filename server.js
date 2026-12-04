// GPTWORLD: сайт + Telegram-бот (без зависимостей, Node 18+).
// Жалобы -> тема «Жалобы», анкеты -> тема «Анкеты» (#стажер / #тех_админ).
// Темы привязываются командой /bind прямо в Telegram (см. README).
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

// Локально подхватываем .env (на Render переменные задаются в панели)
try {
  for (const line of fs.readFileSync(path.join(__dirname, '.env'), 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/);
    if (m && !line.trim().startsWith('#') && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  }
} catch {}

const env = process.env;
const PORT = Number(env.PORT) || 3000;
const PUBLIC = path.join(__dirname, 'public');

const COMPLAINT_TYPES = {
  player: { title: 'Жалоба на игрока', icon: '🚨', tag: '#жалоба_игрок' },
  staff: { title: 'Жалоба на администрацию', icon: '🛡', tag: '#жалоба_админ' },
  bug: { title: 'Баг-репорт', icon: '🐞', tag: '#баг' },
  idea: { title: 'Идея / предложение', icon: '💡', tag: '#идея' },
};
const POSITIONS = {
  intern: { title: 'Стажёр', tag: '#стажер' },
  techadmin: { title: 'Тех. админ', tag: '#тех_админ' },
};

// ---------- утилиты ----------
const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const clean = (v, max) => String(v ?? '').replace(/\r/g, '').trim().slice(0, max);
const nowMsk = () => new Date().toLocaleString('ru-RU', { timeZone: 'Europe/Moscow', dateStyle: 'short', timeStyle: 'short' }) + ' (МСК)';
const validUrl = u => { try { const x = new URL(u); return x.protocol === 'https:' || x.protocol === 'http:'; } catch { return false; } };

// Rate limit: 3 отправки за 10 минут с одного IP (в памяти процесса)
const WINDOW_MS = 10 * 60 * 1000, MAX_HITS = 3, hits = new Map();
function limited(ip) {
  const now = Date.now();
  const list = (hits.get(ip) || []).filter(t => now - t < WINDOW_MS);
  if (list.length >= MAX_HITS) { hits.set(ip, list); return true; }
  list.push(now); hits.set(ip, list);
  if (hits.size > 5000) for (const [k, v] of hits) if (!v.some(t => now - t < WINDOW_MS)) hits.delete(k);
  return false;
}

function cors(res) {
  res.setHeader('Access-Control-Allow-Origin', env.ALLOWED_ORIGIN || '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Vary', 'Origin');
}
function send(res, status, data) {
  cors(res);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}
function readJson(req, limit = 32 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > limit) { reject(new Error('too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { reject(new Error('bad json')); } });
    req.on('error', reject);
  });
}
function clientIp(req) {
  return (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || 'unknown';
}

// ---------- привязки тем (/bind) ----------
// Приоритет: то, что привязано командой /bind (файл) -> переменные окружения.
// На бесплатном Render файловая система сбрасывается при перезапуске, поэтому после /bind
// бот присылает значения для Environment, чтобы привязка стала постоянной.
const DATA_DIR = env.DATA_DIR || path.join(__dirname, 'data');
const BIND_FILE = path.join(DATA_DIR, 'bindings.json');
const KINDS = {
  complaints: { title: 'Жалобы', envKey: 'COMPLAINTS_TOPIC_ID', aliases: ['complaints', 'complaint', 'жалобы', 'жалоба'] },
  applications: { title: 'Анкеты', envKey: 'APPLICATIONS_TOPIC_ID', aliases: ['applications', 'application', 'anketi', 'анкеты', 'анкета'] },
};
let stored = { topics: {} };
try { stored = JSON.parse(fs.readFileSync(BIND_FILE, 'utf8')); stored.topics = stored.topics || {}; } catch {}
function saveBindings() {
  try { fs.mkdirSync(DATA_DIR, { recursive: true }); fs.writeFileSync(BIND_FILE, JSON.stringify(stored, null, 2)); return true; }
  catch (e) { console.error('[bindings] не удалось сохранить:', e.message); return false; }
}
const chatId = () => stored.chat_id || env.CHAT_ID;
function topicOf(kind) {
  if (Object.prototype.hasOwnProperty.call(stored.topics, kind)) return stored.topics[kind]; // null = «Основная тема»
  return env[KINDS[kind].envKey] ? Number(env[KINDS[kind].envKey]) : null;
}
const isBound = kind => Object.prototype.hasOwnProperty.call(stored.topics, kind) || !!env[KINDS[kind].envKey];
const kindFromArg = a => Object.keys(KINDS).find(k => KINDS[k].aliases.includes(String(a || '').toLowerCase()));

// ---------- Telegram API ----------
async function tg(method, payload) {
  const res = await fetch(`https://api.telegram.org/bot${env.TG_BOT_TOKEN}/${method}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload || {}),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.ok) throw new Error(`Telegram ${method} ${res.status}: ${body.description || 'unknown error'}`);
  return body.result;
}
function sendToTelegram(text, kind) {
  const payload = { chat_id: chatId(), text, parse_mode: 'HTML', disable_web_page_preview: true };
  const topic = topicOf(kind);
  if (topic) payload.message_thread_id = Number(topic);
  return tg('sendMessage', payload);
}

// ---------- команды бота ----------
const WEBHOOK_SECRET = env.WEBHOOK_SECRET || crypto.createHash('sha256').update('gw:' + (env.TG_BOT_TOKEN || '')).digest('hex').slice(0, 32);

async function say(msg, text) {
  const p = { chat_id: msg.chat.id, text, parse_mode: 'HTML', disable_web_page_preview: true };
  if (msg.message_thread_id) p.message_thread_id = msg.message_thread_id;
  try { await tg('sendMessage', p); } catch (e) { console.error('[say]', e.message); }
}
async function isAdmin(msg) {
  if (msg.sender_chat && msg.sender_chat.id === msg.chat.id) return true; // анонимный админ группы
  if (!msg.from) return false;
  try { const m = await tg('getChatMember', { chat_id: msg.chat.id, user_id: msg.from.id }); return m.status === 'creator' || m.status === 'administrator'; }
  catch { return false; }
}
function statusText() {
  const lines = Object.entries(KINDS).map(([k, v]) => {
    const t = topicOf(k);
    return `• <b>${v.title}</b> (<code>${k}</code>): ` + (isBound(k) ? (t ? `тема <code>${t}</code>` : 'основная тема (General)') : 'не привязано ❌');
  });
  return `<b>Привязки GPTWORLD</b>\nГруппа: <code>${chatId() || 'не задана'}</code>\n${lines.join('\n')}`;
}
const helpText = () => [
  '<b>Команды (только для админов группы)</b>',
  'Откройте нужную тему и отправьте там:',
  '/bind жалобы — сюда будут приходить жалобы',
  '/bind анкеты — сюда будут приходить анкеты (#стажер / #тех_админ)',
  '/unbind жалобы | анкеты — снять привязку',
  '/binds — показать текущие привязки',
].join('\n');

async function handleCommand(msg) {
  const m = (msg.text || '').match(/^\/([a-zA-Z_]+)(?:@(\w+))?(?:\s+(.*))?$/s);
  if (!m) return;
  const cmd = m[1].toLowerCase(), arg = (m[3] || '').trim().split(/\s+/)[0];
  if (!['bind', 'unbind', 'binds', 'start', 'help'].includes(cmd)) return;

  if (msg.chat.type === 'private') {
    if (cmd === 'start' || cmd === 'help') await say(msg, 'Я принимаю жалобы и анкеты с сайта GPTWORLD и пересылаю их администрации. Привязать темы можно командой /bind в группе администрации.');
    return;
  }
  if (env.CHAT_ID && String(msg.chat.id) !== String(env.CHAT_ID)) return; // чужие группы игнорируем
  if (!(await isAdmin(msg))) return say(msg, '⛔ Эта команда доступна только администраторам группы.');

  if (cmd === 'binds') return say(msg, statusText());
  if (cmd === 'help' || cmd === 'start') return say(msg, helpText());

  const kind = kindFromArg(arg);
  if (!kind) return say(msg, (arg ? `Не понял «${esc(arg)}». ` : '') + helpText() + '\n\n' + statusText());

  if (cmd === 'unbind') {
    delete stored.topics[kind]; saveBindings();
    return say(msg, `🔓 Привязка «${KINDS[kind].title}» снята во временных настройках. Если задана переменная <code>${KINDS[kind].envKey}</code> в Environment, будет использоваться она.`);
  }

  // /bind
  const topic = msg.message_thread_id || null;
  stored.chat_id = msg.chat.id;
  stored.topics[kind] = topic;
  const saved = saveBindings();
  const envLine = `${KINDS[kind].envKey}=${topic || ''}`;
  await say(msg, [
    `✅ <b>${KINDS[kind].title}</b> привязаны к этой теме${topic ? ` (ID <code>${topic}</code>)` : ' (основная тема)'}.`,
    `Группа: <code>${msg.chat.id}</code>`,
    '',
    saved ? '' : '⚠️ Не удалось сохранить на диск, привязка действует до перезапуска.',
    '💡 Чтобы привязка пережила перезапуск на бесплатном Render, добавьте в Environment:',
    `<code>CHAT_ID=${msg.chat.id}</code>`,
    `<code>${envLine}</code>`,
  ].filter(x => x !== '').join('\n'));
}

async function handleUpdate(update) {
  const msg = update.message;
  if (msg && msg.text && msg.text.startsWith('/')) await handleCommand(msg);
}

async function setupWebhook() {
  if (!env.TG_BOT_TOKEN) return console.warn('[bot] TG_BOT_TOKEN не задан - бот не запущен');
  const base = (env.PUBLIC_URL || env.RENDER_EXTERNAL_URL || '').replace(/\/$/, '');
  if (!base) return console.warn('[bot] нет PUBLIC_URL / RENDER_EXTERNAL_URL - webhook не установлен (команды /bind работать не будут)');
  try {
    await tg('setWebhook', { url: base + '/telegram/webhook', secret_token: WEBHOOK_SECRET, allowed_updates: ['message'], drop_pending_updates: true });
    await tg('setMyCommands', { commands: [
      { command: 'bind', description: 'Привязать тему: /bind жалобы | анкеты' },
      { command: 'unbind', description: 'Снять привязку темы' },
      { command: 'binds', description: 'Показать привязки' },
    ], scope: { type: 'all_chat_administrators' } });
    console.log('[bot] webhook установлен:', base + '/telegram/webhook');
  } catch (e) { console.error('[bot] не удалось настроить webhook:', e.message); }
}

// ---------- построение сообщений ----------
function buildComplaint(d) {
  const t = COMPLAINT_TYPES[d.type] ? d.type : 'player';
  const c = COMPLAINT_TYPES[t];
  const author = clean(d.author, 32), subject = clean(d.subject, 160), details = clean(d.details, 3000);
  const target = t === 'idea' ? '' : clean(d.target, 80), evidence = clean(d.evidence, 500);
  if (!author || subject.length < 4 || details.length < 20 || (t !== 'idea' && !target)) return { error: 'Заполните обязательные поля' };
  if (evidence && !validUrl(evidence)) return { error: 'Ссылка на доказательства некорректна' };
  const text = [
    `${c.icon} <b>${esc(c.title)}</b>  ${c.tag}`, '',
    `👤 <b>Автор:</b> ${esc(author)}`,
    target ? `🎯 <b>Объект:</b> ${esc(target)}` : null,
    `📌 <b>Тема:</b> ${esc(subject)}`, '',
    `📝 <b>Описание:</b>\n${esc(details)}`, '',
    `📎 <b>Доказательства:</b> ${evidence ? esc(evidence) : 'не приложены'}`,
    `🕒 ${esc(nowMsk())}`,
  ].filter(l => l !== null).join('\n');
  return { text, kind: 'complaints' };
}

function buildApplication(d) {
  const pos = POSITIONS[d.position];
  if (!pos) return { error: 'Выберите должность' };
  const nick = clean(d.nick, 32), discord = clean(d.discord, 40), telegram = clean(d.telegram, 40);
  const age = parseInt(d.age, 10);
  const experience = clean(d.experience, 1500), motivation = clean(d.motivation, 1500), availability = clean(d.availability, 300);
  if (!nick || !discord || !(age >= 12 && age <= 99) || motivation.length < 30 || experience.length < 10 || !availability) {
    return { error: 'Заполните обязательные поля' };
  }
  if (telegram && !/^@?[A-Za-z0-9_]{4,32}$/.test(telegram)) return { error: 'Telegram указан некорректно (пример: @nickname)' };
  const tg = telegram ? '@' + telegram.replace(/^@/, '') : '';
  const text = [
    `📋 <b>Новая анкета</b>  ${pos.tag}`, '',
    `💼 <b>Должность:</b> ${esc(pos.title)}`,
    `👤 <b>Ник:</b> ${esc(nick)}`,
    `🎂 <b>Возраст:</b> ${age}`,
    `💬 <b>Discord:</b> ${esc(discord)}`,
    tg ? `✈️ <b>Telegram:</b> ${esc(tg)}` : null,
    `⏰ <b>Время на проекте:</b> ${esc(availability)}`, '',
    `🛠 <b>Опыт:</b>\n${esc(experience)}`, '',
    `🎯 <b>Почему хочет в команду:</b>\n${esc(motivation)}`, '',
    `🕒 ${esc(nowMsk())}`,
  ].filter(l => l !== null).join('\n');
  return { text, kind: 'applications' };
}

const ROUTES = { '/api/complaint': buildComplaint, '/api/application': buildApplication };

async function handleApi(req, res, pathname) {
  if (req.method === 'OPTIONS') { cors(res); res.writeHead(204); return res.end(); }
  if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'Method not allowed' });
  if (!env.TG_BOT_TOKEN || !chatId()) return send(res, 500, { ok: false, error: 'Telegram не настроен на сервере' });
  if (env.ALLOWED_ORIGIN) {
    const origin = req.headers.origin;
    if (origin && origin !== env.ALLOWED_ORIGIN) return send(res, 403, { ok: false, error: 'Forbidden' });
  }
  let d;
  try { d = await readJson(req); } catch { return send(res, 400, { ok: false, error: 'Некорректный запрос' }); }
  if (d.website) return send(res, 200, { ok: true }); // honeypot: боту говорим «ок» и молчим

  const built = ROUTES[pathname](d);
  if (built.error) return send(res, 400, { ok: false, error: built.error });
  // лимит считаем только для корректных отправок
  if (limited(clientIp(req))) return send(res, 429, { ok: false, error: 'Слишком много обращений. Подождите несколько минут' });
  try {
    await sendToTelegram(built.text, built.kind);
    return send(res, 200, { ok: true });
  } catch (e) {
    console.error('[telegram]', e.message);
    return send(res, 502, { ok: false, error: 'Не удалось доставить сообщение администрации' });
  }
}

// ---------- статика ----------
const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8',
};
function serveStatic(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
  let rel;
  try { rel = decodeURIComponent(pathname); } catch { res.writeHead(400); return res.end(); }
  if (rel.endsWith('/')) rel += 'index.html';
  const file = path.normalize(path.join(PUBLIC, rel));
  if (!file.startsWith(PUBLIC + path.sep)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Страница не найдена'); }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'public, max-age=300',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(req.method === 'HEAD' ? undefined : data);
  });
}

http.createServer((req, res) => {
  const pathname = new URL(req.url, 'http://x').pathname;
  if (pathname === '/telegram/webhook' && req.method === 'POST') {
    if (req.headers['x-telegram-bot-api-secret-token'] !== WEBHOOK_SECRET) { res.writeHead(403); return res.end(); }
    return readJson(req, 256 * 1024).then(u => { res.writeHead(200); res.end('ok'); return handleUpdate(u); })
      .catch(e => { console.error('[webhook]', e.message); if (!res.headersSent) { res.writeHead(200); res.end('ok'); } });
  }
  if (pathname === '/health') { res.writeHead(200, { 'Content-Type': 'text/plain' }); return res.end('ok'); }
  if (ROUTES[pathname] || pathname.startsWith('/api/')) {
    if (!ROUTES[pathname]) return send(res, 404, { ok: false, error: 'Not found' });
    return handleApi(req, res, pathname).catch(e => { console.error(e); send(res, 500, { ok: false, error: 'Ошибка сервера' }); });
  }
  serveStatic(req, res, pathname);
}).listen(PORT, () => { console.log(`GPTWORLD запущен на порту ${PORT}`); setupWebhook(); });
