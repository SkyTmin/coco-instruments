import express from 'express';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'url';
import { validate as validateInitDataSig } from '@telegram-apps/init-data-node';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const app = express();
const UPLOAD_DIR = process.env.UPLOAD_DIR || path.join(__dirname, 'uploads');
const PUBLIC_UPLOAD_PATH = '/uploads';
const MAX_UPLOAD_BYTES = Number(process.env.MAX_UPLOAD_BYTES || 3 * 1024 * 1024);

fs.mkdirSync(UPLOAD_DIR, { recursive: true });

// Per-user app-data store (reliable persistence). Lives next to uploads so it
// survives deploys (the app checkout is reset, /var/lib/coco is not).
const STORE_DIR = process.env.STORE_DIR || path.join(path.dirname(UPLOAD_DIR), 'store');
const MAX_STORE_BYTES = Number(process.env.MAX_STORE_BYTES || 2 * 1024 * 1024);
fs.mkdirSync(STORE_DIR, { recursive: true });

// Everything worth keeping lives under DATA_ROOT (/var/lib/coco) — that's what
// the backups archive and restore.sh restores.
const DATA_ROOT = path.dirname(UPLOAD_DIR);
const BACKUP_DIR = process.env.BACKUP_DIR || path.join(DATA_ROOT, 'backups');
const ADMIN_FILE = path.join(DATA_ROOT, 'admin.json');
const LOG_FILE = path.join(DATA_ROOT, 'errors.log');
const MAX_LOG_BYTES = 256 * 1024;
fs.mkdirSync(BACKUP_DIR, { recursive: true });

// Atomic file write (temp + rename) so a crash mid-write can't corrupt data.
function writeFileAtomic(file, data) {
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
}
function writeJsonAtomic(file, obj) {
  writeFileAtomic(file, JSON.stringify(obj));
}

// Append a line to the rotating error log (kept small; rides along in backups).
function appendLog(line) {
  try {
    fs.appendFileSync(LOG_FILE, line + '\n');
    const size = fs.statSync(LOG_FILE).size;
    if (size > MAX_LOG_BYTES * 2) {
      const buf = fs.readFileSync(LOG_FILE);
      writeFileAtomic(LOG_FILE, buf.subarray(buf.length - MAX_LOG_BYTES));
    }
  } catch {
    /* logging must never throw */
  }
}

// Tiny in-memory rate limiter (per key, sliding window).
const rateBuckets = new Map();
function rateLimit(keyId, max, windowMs) {
  const now = Date.now();
  const hits = (rateBuckets.get(keyId) || []).filter((t) => now - t < windowMs);
  hits.push(now);
  rateBuckets.set(keyId, hits);
  return hits.length <= max;
}

// The backup recipient: a configured admin chat id, or the first person to send
// /backup to the bot (it's a personal bot — first come claims it).
function getAdminChatId() {
  const env = (process.env.ADMIN_CHAT_ID || '').trim();
  if (env) return env;
  try {
    return String(JSON.parse(fs.readFileSync(ADMIN_FILE, 'utf8')).chatId || '') || null;
  } catch {
    return null;
  }
}
function setAdminChatId(chatId) {
  try {
    writeJsonAtomic(ADMIN_FILE, { chatId: String(chatId), at: Date.now() });
  } catch {
    /* non-fatal */
  }
}

app.use(express.json({ limit: '8mb' }));

// Security headers. NB: no X-Frame-Options — the Mini App runs inside an iframe
// on web.telegram.org, so framing is restricted via frame-ancestors instead.
app.use((req, res, next) => {
  res.setHeader(
    'Content-Security-Policy',
    'frame-ancestors https://web.telegram.org https://*.telegram.org',
  );
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
  next();
});

function safeName(name = 'file') {
  const cleaned = name
    .normalize('NFKD')
    .replace(/[^\w.-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 80);
  return cleaned || 'file';
}

// Allowlist of uploadable content types → the extension we store them under.
// Only raster images: the file is served from our own origin, so allowing
// text/html or image/svg+xml would let an attacker host a script on the app
// domain (stored XSS). The extension is derived from THIS map (never from the
// user-supplied filename), and the file is served with a matching Content-Type.
const UPLOAD_TYPE_EXT = {
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/heic': '.heic',
  'image/heif': '.heif',
};

/** Normalise a content-type header to its bare lowercase mime (drops params). */
function normalizeType(type = '') {
  return String(type).toLowerCase().split(';')[0].trim();
}

app.post('/api/notes/attachments', (req, res) => {
  const { name, type, dataUrl } = req.body ?? {};
  const user = authUser(req, res);
  if (!user) return;
  if (!rateLimit(`upload:${user.id}`, 60, 60_000)) {
    res.status(429).json({ error: 'rate_limited' });
    return;
  }
  if (typeof name !== 'string' || typeof dataUrl !== 'string') {
    res.status(400).json({ error: 'invalid_payload' });
    return;
  }

  const match = dataUrl.match(/^data:([^;,]+)?(;base64)?,(.*)$/);
  if (!match?.[2]) {
    res.status(400).json({ error: 'expected_base64_data_url' });
    return;
  }

  const contentType =
    typeof type === 'string' && type ? type : match[1] || 'application/octet-stream';
  // Extension comes from our allowlist, keyed by the declared content-type —
  // NOT from the user filename. Anything that isn't a known raster image is
  // rejected outright (blocks .html/.svg → stored XSS on our origin).
  const ext = UPLOAD_TYPE_EXT[normalizeType(contentType)];
  if (!ext) {
    res.status(400).json({ error: 'unsupported_type', allowed: Object.keys(UPLOAD_TYPE_EXT) });
    return;
  }

  const buffer = Buffer.from(match[3], 'base64');
  if (!buffer.length || buffer.length > MAX_UPLOAD_BYTES) {
    res.status(413).json({ error: 'file_too_large', maxBytes: MAX_UPLOAD_BYTES });
    return;
  }

  const label = safeName(path.basename(name).replace(/\.[^.]+$/, ''));
  const id = crypto.randomUUID();
  const fileName = `${id}-${label}${ext}`;
  writeFileAtomic(path.join(UPLOAD_DIR, fileName), buffer);

  res.json({
    id,
    name,
    type: contentType,
    size: buffer.length,
    url: `${PUBLIC_UPLOAD_PATH}/${fileName}`,
  });
});

// Удаление загруженного файла (когда снимок/эскиз убирают из приложения), чтобы
// не копить осиротевшие фото на диске. URL с uuid в имени — это и есть право
// на файл (как и для чтения); принимаем только имена нашего формата и никогда
// не выходим за пределы UPLOAD_DIR.
app.post('/api/notes/attachments/delete', (req, res) => {
  const user = authUser(req, res);
  if (!user) return;
  if (!rateLimit(`upload-del:${user.id}`, 60, 60_000)) {
    res.status(429).json({ error: 'rate_limited' });
    return;
  }
  const { url } = req.body ?? {};
  if (typeof url !== 'string' || !url.startsWith(`${PUBLIC_UPLOAD_PATH}/`)) {
    res.status(400).json({ error: 'invalid_url' });
    return;
  }
  const fileName = path.basename(url.slice(PUBLIC_UPLOAD_PATH.length + 1));
  if (!/^[0-9a-f-]{36}-[\w.-]+\.(jpg|png|webp|gif|heic|heif)$/i.test(fileName)) {
    res.status(400).json({ error: 'invalid_name' });
    return;
  }
  const filePath = path.join(UPLOAD_DIR, fileName);
  if (!filePath.startsWith(UPLOAD_DIR + path.sep)) {
    res.status(400).json({ error: 'invalid_path' });
    return;
  }
  try {
    fs.unlinkSync(filePath);
  } catch {
    /* уже удалён или не существует — для клиента это тот же успех */
  }
  res.json({ ok: true });
});

app.use(
  PUBLIC_UPLOAD_PATH,
  express.static(UPLOAD_DIR, {
    immutable: true,
    maxAge: '365d',
    // Only image extensions ever reach disk (see the allowlist above), but be
    // explicit: never let the browser sniff a stored file into a script type.
    setHeaders(res) {
      res.setHeader('X-Content-Type-Options', 'nosniff');
    },
  }),
);

// ---------------------------------------------------------------------------
// Payment reminders. The Mini App syncs its upcoming payments + preferences
// here; a 1-minute scheduler messages the user via the bot at the chosen time.
// Requires BOT_TOKEN in the environment (set by deploy/setup.sh).
// ---------------------------------------------------------------------------
const BOT_TOKEN = (process.env.BOT_TOKEN || '').trim();
const REMINDERS_FILE =
  process.env.REMINDERS_FILE || path.join(path.dirname(UPLOAD_DIR), 'reminders.json');
const WEBHOOK_SECRET = BOT_TOKEN
  ? crypto.createHash('sha256').update(BOT_TOKEN).digest('hex').slice(0, 48)
  : '';
const RELAY_SECRET = BOT_TOKEN
  ? crypto.createHash('sha256').update(`relay:${BOT_TOKEN}`).digest('hex').slice(0, 48)
  : '';
// Secret for the localhost backup trigger (used by the systemd timer).
const BACKUP_SECRET = BOT_TOKEN
  ? crypto.createHash('sha256').update(`backup:${BOT_TOKEN}`).digest('hex').slice(0, 48)
  : '';
// Secret for signing website session cookies (browser login via the Telegram
// Login Widget — see /api/auth/telegram). Derived from BOT_TOKEN so it needs no
// extra config and rotates with the token.
const SESSION_SECRET = BOT_TOKEN
  ? crypto.createHash('sha256').update(`session:${BOT_TOKEN}`).digest('hex')
  : '';
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const SESSION_COOKIE = 'coco_session';
// Optional GitHub token (fine-grained PAT, Actions: read+write) so the VPS can
// trigger the delivery workflow on demand — GitHub's own `schedule` is too slow.
const GH_TOKEN = (process.env.GH_DISPATCH_TOKEN || '').trim();
const GH_REPO = process.env.GH_REPO || 'SkyTmin/coco-instruments';
const GH_REF = process.env.GH_REF || 'prod';
let lastDispatch = 0;
let lastDispatchInfo = null;

// Max accepted age of a Telegram initData string. Bounding it means a captured
// initData (leaked via logs, a shared device, etc.) stops authenticating after
// a day, instead of forever. The Mini App gets fresh initData on each launch.
const INITDATA_MAX_AGE_SEC = 24 * 60 * 60;

/**
 * Authenticate a reminder request using Telegram's official validator (handles
 * the hash + signature correctly). Sets a specific error and returns null on failure.
 */
function authReminder(raw, res) {
  if (!BOT_TOKEN) {
    res.status(503).json({ error: 'server_no_token' });
    return null;
  }
  try {
    validateInitDataSig(raw, BOT_TOKEN, { expiresIn: INITDATA_MAX_AGE_SEC });
  } catch (e) {
    res.status(401).json({ error: 'bad_init_data', detail: String(e?.message || e).slice(0, 120) });
    return null;
  }
  try {
    const user = JSON.parse(new URLSearchParams(raw).get('user') || 'null');
    if (!user || !user.id) {
      res.status(401).json({ error: 'no_user' });
      return null;
    }
    return user;
  } catch {
    res.status(401).json({ error: 'no_user' });
    return null;
  }
}

// --- Website auth: "Log in with Telegram" (Login Widget) -------------------
// Browser users (outside Telegram) log in once via Telegram's Login Widget; we
// verify its signature and issue a signed session cookie. Every data route
// accepts EITHER Mini App initData OR this cookie — both resolve to the same
// Telegram user id, so the Mini App and the website share the same data.

function signSession(user) {
  const payload = Buffer.from(
    JSON.stringify({
      id: user.id,
      first_name: user.first_name,
      username: user.username,
      exp: Date.now() + SESSION_TTL_MS,
    }),
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function verifySession(value) {
  if (!value || !SESSION_SECRET) return null;
  const dot = value.indexOf('.');
  if (dot < 0) return null;
  const payload = value.slice(0, dot);
  const expected = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  const a = Buffer.from(value.slice(dot + 1));
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!data || !data.id || !data.exp || data.exp < Date.now()) return null;
    return data;
  } catch {
    return null;
  }
}

function readSessionCookie(req) {
  const m = (req.headers.cookie || '').match(/(?:^|;\s*)coco_session=([^;]+)/);
  return m ? verifySession(decodeURIComponent(m[1])) : null;
}

// Verify a Telegram Login Widget payload — https://core.telegram.org/widgets/login
function verifyTelegramLogin(data) {
  if (!BOT_TOKEN || !data || typeof data !== 'object' || !data.hash || !data.id) return null;
  const { hash, ...fields } = data;
  const checkString = Object.keys(fields)
    .sort()
    .map((k) => `${k}=${fields[k]}`)
    .join('\n');
  const secretKey = crypto.createHash('sha256').update(BOT_TOKEN).digest();
  const computed = crypto.createHmac('sha256', secretKey).update(checkString).digest('hex');
  const a = Buffer.from(computed);
  const b = Buffer.from(String(hash));
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  const authDate = Number(fields.auth_date || 0);
  if (!authDate || Date.now() / 1000 - authDate > 86400) return null; // stale (>24h)
  return fields;
}

function setSessionCookie(res, user) {
  res.setHeader(
    'Set-Cookie',
    `${SESSION_COOKIE}=${encodeURIComponent(signSession(user))}; Path=/; Max-Age=${Math.floor(
      SESSION_TTL_MS / 1000,
    )}; HttpOnly; Secure; SameSite=Lax`,
  );
}

// Unified auth for data routes: Mini App initData (in the body) OR a website
// session cookie. Returns the user ({ id, … }) or null (after sending an error).
function authUser(req, res) {
  const initData = req.body?.initData;
  if (initData) return authReminder(initData, res);
  const sess = readSessionCookie(req);
  if (sess) return sess;
  res.status(401).json({ error: 'unauthorized' });
  return null;
}

// Client IP for rate-limiting unauthenticated endpoints.
const clientIp = (req) => req.ip || req.socket?.remoteAddress || 'unknown';

app.post('/api/auth/telegram', (req, res) => {
  if (!rateLimit(`auth-tg:${clientIp(req)}`, 20, 60_000)) {
    return res.status(429).json({ error: 'rate_limited' });
  }
  const user = verifyTelegramLogin(req.body);
  if (!user) {
    res.status(401).json({ error: 'bad_login' });
    return;
  }
  setSessionCookie(res, user);
  res.json({
    ok: true,
    user: {
      id: user.id,
      first_name: user.first_name,
      username: user.username,
      photo_url: user.photo_url,
    },
  });
});

app.get('/api/auth/me', (req, res) => {
  const sess = readSessionCookie(req);
  if (!sess) {
    res.status(401).json({ error: 'unauthorized' });
    return;
  }
  res.json({ user: { id: sess.id, first_name: sess.first_name, username: sess.username } });
});

app.post('/api/auth/logout', (req, res) => {
  res.setHeader(
    'Set-Cookie',
    `${SESSION_COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`,
  );
  res.json({ ok: true });
});

// --- Website login via the bot (deep link) ---------------------------------
// The browser asks for a one-time token, opens t.me/<bot>?start=login_<token>
// (which opens the Telegram APP — phone and desktop alike), the user taps Start,
// the bot webhook confirms the token with their verified Telegram identity, and
// the browser (which is polling) receives a session cookie. No web OAuth popup.
const LOGIN_TTL_MS = 5 * 60 * 1000;
const pendingLogins = new Map(); // token -> { status, user, createdAt }
function pruneLogins() {
  const now = Date.now();
  for (const [t, v] of pendingLogins) if (now - v.createdAt > LOGIN_TTL_MS) pendingLogins.delete(t);
}

app.post('/api/auth/start', (req, res) => {
  if (!rateLimit(`auth-start:${clientIp(req)}`, 20, 60_000)) {
    return res.status(429).json({ error: 'rate_limited' });
  }
  if (!BOT_TOKEN) {
    res.status(503).json({ error: 'server_no_token' });
    return;
  }
  pruneLogins();
  const token = crypto.randomBytes(16).toString('hex');
  pendingLogins.set(token, { status: 'pending', user: null, createdAt: Date.now() });
  res.json({ token, ttl: LOGIN_TTL_MS });
});

app.get('/api/auth/poll', (req, res) => {
  if (!rateLimit(`auth-poll:${clientIp(req)}`, 90, 60_000)) {
    return res.status(429).json({ error: 'rate_limited' });
  }
  pruneLogins();
  const token = String(req.query.token || '');
  const entry = pendingLogins.get(token);
  if (!entry) {
    res.json({ status: 'expired' });
    return;
  }
  if (entry.status !== 'confirmed' || !entry.user) {
    res.json({ status: 'pending' });
    return;
  }
  pendingLogins.delete(token); // single use
  setSessionCookie(res, entry.user);
  res.json({
    status: 'ok',
    user: { id: entry.user.id, first_name: entry.user.first_name, username: entry.user.username },
  });
});

let reminders = {};
try {
  reminders = JSON.parse(fs.readFileSync(REMINDERS_FILE, 'utf8'));
} catch {
  reminders = {};
}
let remSaveTimer = null;
function saveReminders() {
  clearTimeout(remSaveTimer);
  remSaveTimer = setTimeout(() => {
    try {
      writeJsonAtomic(REMINDERS_FILE, reminders);
    } catch (e) {
      console.error('reminders save failed', e);
    }
  }, 500);
}

// Synchronous flush (skips the debounce) — used on shutdown so nothing is lost.
function flushRemindersNow() {
  clearTimeout(remSaveTimer);
  try {
    writeJsonAtomic(REMINDERS_FILE, reminders);
  } catch (e) {
    console.error('reminders flush failed', e);
  }
}

async function sendTelegram(chatId, text) {
  if (!BOT_TOKEN) return { ok: false, error: 'no_token' };
  try {
    const r = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        text,
        parse_mode: 'HTML',
        disable_web_page_preview: true,
      }),
    });
    const j = await r.json().catch(() => ({}));
    return { ok: !!j.ok, error: j.description };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

async function sendDocument(chatId, filePath, caption) {
  if (!BOT_TOKEN) return { ok: false, error: 'no_token' };
  try {
    const data = fs.readFileSync(filePath);
    const form = new FormData();
    form.append('chat_id', String(chatId));
    if (caption) form.append('caption', caption);
    form.append('document', new Blob([data]), path.basename(filePath));
    const r = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendDocument`, {
      method: 'POST',
      body: form,
    });
    const j = await r.json().catch(() => ({}));
    return { ok: !!j.ok, error: j.description };
  } catch (e) {
    return { ok: false, error: String(e?.message || e) };
  }
}

// ---- Backups: archive all data, keep a rotated copy, deliver to the admin ----
// Почему упал прошлый бэкап. Ежедневный запуск идёт по таймеру, никто его не
// видит, и без этой записи неудача остаётся незамеченной — ровно так копии и
// пропали на неделю. Отдаётся владельцу в /api/backup/status.
let lastBackupError = null;

/**
 * Достаёт ли сервер api.telegram.org. От этого зависит всё, что сервер шлёт
 * сам: напоминания, бэкапы, сообщения об ошибках. Ответ живёт минуту — чаще
 * проверять незачем, а на каждый чих ходить наружу дорого.
 */
let outboundCache = { at: 0, ok: false };
async function outboundWorks() {
  if (!BOT_TOKEN) return false;
  if (Date.now() - outboundCache.at < 60_000) return outboundCache.ok;
  let ok = false;
  try {
    const r = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/getMe`, {
      signal: AbortSignal.timeout(6000),
    });
    ok = !!(await r.json().catch(() => ({}))).ok;
  } catch {
    ok = false;
  }
  outboundCache = { at: Date.now(), ok };
  return ok;
}
function createBackupArchive() {
  return new Promise((resolve, reject) => {
    const ts = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
    const out = path.join(BACKUP_DIR, `coco-backup-${ts}.tar.gz`);
    const entries = ['store', 'uploads', 'reminders.json', 'admin.json', 'errors.log'].filter((e) =>
      fs.existsSync(path.join(DATA_ROOT, e)),
    );
    if (!entries.length) return reject(new Error('nothing-to-backup'));
    const tar = spawn('tar', ['-czf', out, '-C', DATA_ROOT, ...entries]);
    tar.on('error', reject);
    tar.on('close', (code) => {
      if (code !== 0) return reject(new Error(`tar-exit-${code}`));
      try {
        fs.copyFileSync(out, path.join(BACKUP_DIR, 'latest.tar.gz')); // stable name for fetching
      } catch {
        /* non-fatal */
      }
      resolve(out);
    });
  });
}

function pruneBackups(keep = 14) {
  try {
    const files = fs
      .readdirSync(BACKUP_DIR)
      .filter((f) => f.startsWith('coco-backup-') && f.endsWith('.tar.gz'))
      .sort();
    for (const f of files.slice(0, Math.max(0, files.length - keep))) {
      fs.unlinkSync(path.join(BACKUP_DIR, f));
    }
  } catch {
    /* non-fatal */
  }
}

async function runBackup(deliverTo) {
  let archive;
  try {
    archive = await createBackupArchive();
  } catch (e) {
    lastBackupError = {
      at: new Date().toISOString(),
      stage: 'archive',
      error: String(e?.message || e),
    };
    return { ok: false, error: String(e?.message || e) };
  }
  pruneBackups();
  const sizeMb = (fs.statSync(archive).size / 1048576).toFixed(2);
  if (!deliverTo) return { ok: true, archive, size: sizeMb, sent: false };
  const sent = await sendDocument(
    deliverTo,
    archive,
    `🗄 Резервная копия Coco · ${sizeMb} МБ · ${new Date().toLocaleString('ru-RU')}\n` +
      `Перенос на новый сервер: положи файл рядом и запусти deploy/restore.sh <файл>.`,
  );
  lastBackupError = sent.ok
    ? null
    : { at: new Date().toISOString(), stage: 'send', error: String(sent.error || 'unknown') };
  return { ok: true, archive, size: sizeMb, sent: sent.ok, deliverError: sent.error };
}

/** Ask GitHub Actions to run the delivery workflow now (throttled to once / 90s). */
async function triggerRelay() {
  if (!GH_TOKEN) {
    lastDispatchInfo = { ok: false, error: 'no_gh_token', at: new Date().toISOString() };
    return lastDispatchInfo;
  }
  const now = Date.now();
  if (now - lastDispatch < 90_000) return { ok: true, throttled: true };
  lastDispatch = now;
  try {
    const r = await fetch(
      `https://api.github.com/repos/${GH_REPO}/actions/workflows/reminders.yml/dispatches`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${GH_TOKEN}`,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          'Content-Type': 'application/json',
          'User-Agent': 'coco-reminders',
        },
        body: JSON.stringify({ ref: GH_REF }),
      },
    );
    let detail;
    if (r.status !== 204) {
      detail = (await r.text().catch(() => '')).slice(0, 200);
      lastDispatch = 0; // let it retry sooner on failure
    }
    lastDispatchInfo = {
      ok: r.status === 204,
      status: r.status,
      detail,
      at: new Date().toISOString(),
    };
    return lastDispatchInfo;
  } catch (e) {
    lastDispatch = 0;
    lastDispatchInfo = { ok: false, error: String(e).slice(0, 200), at: new Date().toISOString() };
    return lastDispatchInfo;
  }
}

// Ask GitHub Actions to make + deliver a backup now (the runner can reach
// Telegram even when the VPS can't). Throttled.
let lastBackupDispatch = 0;
async function triggerBackup() {
  if (!GH_TOKEN) return { ok: false, error: 'no_gh_token' };
  const now = Date.now();
  if (now - lastBackupDispatch < 30_000) return { ok: true, throttled: true };
  lastBackupDispatch = now;
  try {
    const r = await fetch(
      `https://api.github.com/repos/${GH_REPO}/actions/workflows/backup.yml/dispatches`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${GH_TOKEN}`,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          'Content-Type': 'application/json',
          'User-Agent': 'coco-backup',
        },
        body: JSON.stringify({ ref: GH_REF }),
      },
    );
    if (r.status !== 204) {
      lastBackupDispatch = 0;
      return {
        ok: false,
        status: r.status,
        detail: (await r.text().catch(() => '')).slice(0, 200),
      };
    }
    return { ok: true };
  } catch (e) {
    lastBackupDispatch = 0;
    return { ok: false, error: String(e).slice(0, 200) };
  }
}

// The app sends reminders as ABSOLUTE fire timestamps (computed on the device
// in its local/Moscow time), so the server needs no timezone math.
app.post('/api/reminders/sync', (req, res) => {
  const { reminders: items } = req.body ?? {};
  const user = authUser(req, res);
  if (!user) return;
  if (!rateLimit(`remsync:${user.id}`, 30, 60_000)) {
    return res.status(429).json({ error: 'rate_limited' });
  }
  const uid = String(user.id);
  const prev = reminders[uid] || {};
  reminders[uid] = {
    chatId: user.id,
    items: Array.isArray(items)
      ? items.slice(0, 300).map((p) => ({
          key: String(p.key),
          name: String(p.name || '').slice(0, 100),
          amount: Number(p.amount) || 0,
          dueDate: String(p.dueDate || ''),
          fireAt: Number(p.fireAt) || 0,
          // Ready plain text from the app (people reminders); escaped on send.
          ...(p.msg ? { msg: String(p.msg).slice(0, 300) } : {}),
        }))
      : [],
    testItems: prev.testItems || [], // preserved across syncs (used by the test button)
    sent: prev.sent || {},
    claimed: prev.claimed || {},
    updatedAt: Date.now(),
  };
  saveReminders();
  res.json({ ok: true });
});

app.post('/api/reminders/test', async (req, res) => {
  const user = authUser(req, res);
  if (!user) return;
  const text = '🔔 Тест: напоминания подключены. Так будет приходить уведомление о платеже.';
  // Try sending directly from the VPS first (instant if it can reach Telegram).
  const direct = await sendTelegram(user.id, text);
  if (direct.ok) {
    res.json({ ok: true });
    return;
  }
  // Otherwise queue it for the GitHub Actions relay (which can reach Telegram).
  const uid = String(user.id);
  const u = reminders[uid] || { chatId: user.id, items: [], testItems: [], sent: {}, claimed: {} };
  u.chatId = user.id;
  u.testItems = (u.testItems || []).slice(-4);
  u.testItems.push({ key: `test:${Date.now()}`, text, fireAt: Date.now() - 1000 });
  reminders[uid] = u;
  saveReminders();
  const relay = await triggerRelay(); // poke GitHub to deliver within ~1 min
  res.json({ ok: true, queued: true, dispatched: relay.ok, directError: direct.error });
});

// Diagnostics (no secrets): shows whether the bot token reached the server and
// how many users have synced reminders. Open in a browser to check.
app.get('/api/reminders/health', (req, res) => {
  res.json({
    ok: true,
    hasToken: !!BOT_TOKEN,
    hasWebhookSecret: !!WEBHOOK_SECRET,
    hasDispatchToken: !!GH_TOKEN,
    lastDispatch: lastDispatchInfo,
    users: Object.keys(reminders).length,
    serverTime: new Date().toISOString(),
  });
});

// Telegram webhook → greet on /start (and any message). Sending this reply also
// confirms the user is reachable, so scheduled reminders can be delivered.
// Раздачи архива по ссылке больше нет. Идея была такая: раз VPS не достаёт
// Telegram, пусть Telegram сам скачает файл с нашего домена. На деле он
// резолвит домен самостоятельно и упирается в ту же недоступность, что и
// вебхук, — проверено 19.09.2026, файл так и не пришёл ни разу. Доставку
// делает раннер GitHub (workflow backup.yml): он забирает архив по SSH и
// отправляет его в Telegram сам.

// Periodic sweep so the rate-limit buckets can't grow forever.
const RATE_SWEEP_WINDOW_MS = 10 * 60_000;
setInterval(() => {
  const now = Date.now();
  for (const [key, hits] of rateBuckets) {
    if (!hits.length || now - hits[hits.length - 1] > RATE_SWEEP_WINDOW_MS) rateBuckets.delete(key);
  }
}, RATE_SWEEP_WINDOW_MS).unref();

app.post('/api/bot/webhook', async (req, res) => {
  // Without a bot token there is no secret to verify — refuse instead of
  // accepting unauthenticated updates.
  if (!WEBHOOK_SECRET) return res.sendStatus(503);
  if (req.get('X-Telegram-Bot-Api-Secret-Token') !== WEBHOOK_SECRET) {
    return res.sendStatus(401);
  }
  const msg = req.body?.message;
  const chatId = msg?.chat?.id;
  const from = msg?.from;
  const text = String(msg?.text || '').trim();
  if (!chatId) return res.sendStatus(200);
  if (!rateLimit(`webhook:${chatId}`, 30, 60_000)) return res.sendStatus(200);

  // Reply by returning the method in the webhook response — works even when the
  // VPS can't open outbound connections to api.telegram.org.
  const reply = (t) =>
    res.json({
      method: 'sendMessage',
      chat_id: chatId,
      text: t,
      parse_mode: 'HTML',
      disable_web_page_preview: true,
    });

  // Website login: /start login_<token> confirms a pending browser login with
  // the sender's verified Telegram identity (see /api/auth/start + /poll).
  const loginMatch = text.match(/^\/start\s+login_([a-f0-9]{8,})$/);
  if (loginMatch && from?.id) {
    const entry = pendingLogins.get(loginMatch[1]);
    if (entry && entry.status === 'pending') {
      entry.status = 'confirmed';
      entry.user = { id: from.id, first_name: from.first_name, username: from.username };
      return reply('✅ Вход подтверждён. Вернись на вкладку с сайтом — Coco откроется сам.');
    }
    return reply('Ссылка для входа устарела. Открой сайт и нажми «Войти через Telegram» заново.');
  }

  if (/^\/id\b/.test(text)) {
    return reply(`Ваш chat id: <b>${chatId}</b>`);
  }

  if (/^\/backup\b/.test(text)) {
    let admin = getAdminChatId();
    if (!admin) {
      // Personal-bot bootstrap: the first /backup claims ownership — but only
      // when no owner is configured. Set ADMIN_CHAT_ID to disable claiming on a
      // bot that more than one person can message. The web app can never claim.
      setAdminChatId(chatId);
      admin = String(chatId);
    }
    if (String(admin) !== String(chatId)) {
      return reply('Бэкапы доступны только администратору бота.');
    }
    // Путей доставки два, и какой сработает — зависит от того, достаёт ли
    // сервер api.telegram.org. Поэтому сначала спрашиваем, а потом решаем.
    if (await outboundWorks()) {
      // Исходящие живы: отвечаем сразу, архив собираем после и грузим файл
      // multipart'ом. Раньше tar крутился ДО ответа на вебхук, и на больших
      // данных Telegram успевал отвалиться по таймауту — человек не получал
      // ничего вообще, даже сообщения об ошибке.
      res.json({
        method: 'sendMessage',
        chat_id: chatId,
        text: '🗄 Собираю резервную копию, это займёт несколько секунд…',
      });
      void (async () => {
        const r = await runBackup(chatId);
        if (r.ok && r.sent) return;
        const why = r.ok ? r.deliverError || 'не удалось отправить файл' : r.error;
        await sendTelegram(chatId, `Не удалось прислать копию: ${escapeHtml(String(why))}`);
      })();
      return;
    }
    // Исходящие закрыты. Просить Telegram скачать файл по ссылке с нашего
    // домена бесполезно: он резолвит имя сам и упирается в ту же стену.
    // Зато до GitHub сервер дотягивается, а раннер достаёт и нас, и Telegram —
    // поэтому перекладываем доставку на него (workflow backup.yml).
    const relay = await triggerBackup();
    if (relay.ok) {
      return reply(
        'Связи с Telegram у сервера сейчас нет, поэтому копию соберёт и пришлёт GitHub — ' +
          'обычно это занимает минуту-две.',
      );
    }
    lastBackupError = {
      at: new Date().toISOString(),
      stage: 'relay',
      error: String(relay.error || relay.detail || relay.status || 'unknown'),
    };
    return reply(
      'Сервер не достаёт Telegram, а запустить доставку через GitHub не вышло ' +
        `(${escapeHtml(String(relay.error || relay.status || 'неизвестно'))}). ` +
        'Копия на сервере собрана — посмотрите диагностику в настройках игр.',
    );
  }

  return reply(
    'Привет! 👋 Это <b>Coco</b>. Открой приложение кнопкой меню (слева от поля ввода) — ' +
      'и я буду напоминать тебе о платежах прямо здесь.\n\n' +
      'Команды: /backup — прислать резервную копию, /id — узнать свой chat id.',
  );
});

const escapeHtml = (s) =>
  String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const formatRuDate = (iso) => {
  try {
    return new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long' }).format(
      new Date(`${iso}T00:00:00Z`),
    );
  } catch {
    return iso;
  }
};
const whenLabel = (dueDate) => {
  if (!dueDate) return '';
  const days = Math.ceil((Date.parse(`${dueDate}T00:00:00Z`) - Date.now()) / 86400000);
  if (days <= 0) return ' сегодня';
  if (days === 1) return ' завтра';
  if (days >= 2 && days <= 4) return ` через ${days} дня`;
  return ` через ${days} дн.`;
};
const buildText = (p) => {
  if (p.msg) return `🔔 ${escapeHtml(p.msg)}`;
  const amount = new Intl.NumberFormat('ru-RU').format(Math.round(p.amount));
  const datePart = p.dueDate ? ` (${formatRuDate(p.dueDate)})` : '';
  return `🔔 Платёж${whenLabel(p.dueDate)}: <b>${escapeHtml(p.name)}</b> — ${amount} ₽${datePart}`;
};

/** Due, not-yet-sent reminders across all users. Skips items claimed in the last 10 min. */
function dueItemsFor(now, claim) {
  const out = [];
  for (const uid of Object.keys(reminders)) {
    const u = reminders[uid];
    if (!u) continue;
    u.sent = u.sent || {};
    u.claimed = u.claimed || {};
    const all = [...(u.items || []), ...(u.testItems || [])];
    for (const p of all) {
      if (!p.fireAt || p.fireAt > now || now - p.fireAt > 2 * 86400000) continue;
      if (u.sent[p.key]) continue;
      if (u.claimed[p.key] && now - u.claimed[p.key] < 10 * 60000) continue;
      if (claim) u.claimed[p.key] = now;
      out.push({ uid, chatId: u.chatId, key: p.key, text: p.text || buildText(p) });
    }
  }
  return out;
}

// GitHub Actions pulls due reminders and sends them from a non-RU runner
// (Russian servers often can't reach api.telegram.org directly).
app.post('/api/reminders/drain', (req, res) => {
  if (!RELAY_SECRET || req.get('X-Relay-Secret') !== RELAY_SECRET) {
    res.status(401).json({ error: 'unauthorized' });
    return;
  }
  const items = dueItemsFor(Date.now(), true).slice(0, 100);
  if (items.length) saveReminders();
  res.json({ items });
});

app.post('/api/reminders/ack', (req, res) => {
  if (!RELAY_SECRET || req.get('X-Relay-Secret') !== RELAY_SECRET) {
    res.status(401).json({ error: 'unauthorized' });
    return;
  }
  const keys = Array.isArray(req.body?.keys) ? req.body.keys : [];
  const now = Date.now();
  for (const uid of Object.keys(reminders)) {
    const u = reminders[uid];
    if (!u) continue;
    u.sent = u.sent || {};
    for (const k of keys) {
      if (u.claimed && u.claimed[k]) {
        u.sent[k] = now;
        delete u.claimed[k];
      }
    }
    for (const k of Object.keys(u.sent)) if (now - u.sent[k] > 7 * 86400000) delete u.sent[k];
  }
  saveReminders();
  res.json({ ok: true });
});

// Fallback: also try to send directly from the VPS (works if it can reach Telegram).
async function checkReminders() {
  const now = Date.now();
  const due = dueItemsFor(now, false);
  if (!due.length) return;
  // Preferred: have GitHub deliver (the VPS usually can't reach Telegram).
  if (GH_TOKEN) {
    await triggerRelay();
    return;
  }
  // Fallback: send directly (works only if the VPS can reach api.telegram.org).
  for (const item of due) {
    // eslint-disable-next-line no-await-in-loop
    const r = await sendTelegram(item.chatId, item.text);
    if (r.ok) {
      const u = reminders[item.uid];
      if (u) {
        u.sent = u.sent || {};
        u.sent[item.key] = now;
        saveReminders();
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Per-user key-value store — reliable persistence for the app's data. The Mini
// App writes here so nothing is lost when Telegram CloudStorage is unavailable
// or the webview wipes localStorage. Authenticated by Telegram initData; each
// user can only read/write their own folder.
// ---------------------------------------------------------------------------
function storeKeyName(key) {
  return String(key || '')
    .replace(/[^A-Za-z0-9_.-]/g, '_')
    .slice(0, 120);
}
function userStoreDir(userId) {
  const safe =
    String(userId)
      .replace(/[^0-9]/g, '')
      .slice(0, 32) || '0';
  return path.join(STORE_DIR, safe);
}

// Each key has a revision (rev) in a sidecar file `<key>.rev`, so a client can
// write conditionally (`baseRev`) and never silently overwrite a newer value
// from another device or from a stale offline cache. A value file without a
// sidecar (written before revs existed) is rev 0. The value file format is
// unchanged, so backups, restore and older code still read it as before.
function readRev(dir, name) {
  try {
    const n = parseInt(fs.readFileSync(path.join(dir, name + '.rev'), 'utf8'), 10);
    return Number.isFinite(n) && n > 0 ? n : 0;
  } catch {
    return 0;
  }
}
function readValue(dir, name) {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, name + '.json'), 'utf8'));
  } catch {
    return null;
  }
}

app.post('/api/store/get', (req, res) => {
  const { keys } = req.body ?? {};
  const user = authUser(req, res);
  if (!user) return;
  if (!rateLimit(`store:${user.id}`, 120, 60_000)) {
    return res.status(429).json({ error: 'rate_limited' });
  }
  const dir = userStoreDir(user.id);
  const values = {};
  const revs = {};
  if (Array.isArray(keys)) {
    for (const key of keys.slice(0, 64)) {
      const name = storeKeyName(key);
      values[key] = readValue(dir, name);
      revs[key] = readRev(dir, name);
    }
  }
  res.json({ ok: true, values, revs });
});

app.post('/api/store/set', (req, res) => {
  const { key, value, baseRev } = req.body ?? {};
  const user = authUser(req, res);
  if (!user) return;
  if (!rateLimit(`store:${user.id}`, 120, 60_000)) {
    return res.status(429).json({ error: 'rate_limited' });
  }
  if (!key) return res.status(400).json({ error: 'no_key' });
  const str = JSON.stringify(value ?? null);
  if (str.length > MAX_STORE_BYTES) return res.status(413).json({ error: 'too_large' });
  const dir = userStoreDir(user.id);
  const name = storeKeyName(key);
  const cur = readRev(dir, name);
  // Conditional write: the client says which rev its value was based on. If
  // someone wrote since, refuse and hand back the current value to merge.
  // A request without baseRev (an old cached bundle) keeps the old behaviour.
  if (baseRev !== undefined && baseRev !== null && Number(baseRev) !== cur) {
    return res.status(409).json({ error: 'conflict', rev: cur, value: readValue(dir, name) });
  }
  const rev = cur + 1;
  try {
    fs.mkdirSync(dir, { recursive: true });
    // Rev first: a crash in between leaves a higher rev over the old value,
    // which only costs one extra merge — never a silent overwrite.
    writeFileAtomic(path.join(dir, name + '.rev'), String(rev));
    writeFileAtomic(path.join(dir, name + '.json'), str);
  } catch {
    return res.status(500).json({ error: 'write_failed' });
  }
  res.json({ ok: true, rev });
});

app.post('/api/store/remove', (req, res) => {
  const { key } = req.body ?? {};
  const user = authUser(req, res);
  if (!user) return;
  if (!rateLimit(`store:${user.id}`, 120, 60_000)) {
    return res.status(429).json({ error: 'rate_limited' });
  }
  const dir = userStoreDir(user.id);
  const name = storeKeyName(key);
  // Removal is a change too: bump the rev so a stale writer gets a conflict.
  const rev = readRev(dir, name) + 1;
  try {
    fs.unlinkSync(path.join(dir, name + '.json'));
  } catch {
    /* already gone */
  }
  try {
    fs.mkdirSync(dir, { recursive: true });
    writeFileAtomic(path.join(dir, name + '.rev'), String(rev));
  } catch {
    /* rev is best-effort here */
  }
  res.json({ ok: true, rev });
});

// Localhost backup trigger (called by the systemd daily timer). Protected by a
// secret derived from BOT_TOKEN so it can't be hit through the public proxy.
app.post('/api/backup/run', async (req, res) => {
  if (!BACKUP_SECRET || req.get('X-Backup-Secret') !== BACKUP_SECRET) {
    return res.status(401).json({ error: 'unauthorized' });
  }
  // ЭТА РУЧКА ТОЛЬКО СОБИРАЕТ И РОТИРУЕТ АРХИВ. Она НИЧЕГО не отправляет и
  // НИЧЕГО не диспатчит — и это принципиально, потому что зовут её двое:
  // ночной systemd-таймер и первый шаг самого workflow `backup.yml`
  // (`deploy/backup.sh`). Пока отсюда вызывался `triggerBackup()`, получалась
  // петля: прогон → backup.sh → ручка → новый прогон → backup.sh → … Гасил её
  // только 30-секундный троттл диспатча, поэтому круг обрывался не сразу, и
  // владельцу приходило по пять копий в день вместо одной.
  //
  // Отправитель теперь ровно один — расписание `backup.yml`: раннер GitHub
  // единственный, кто достаёт и VPS, и Telegram. Получатель не передаётся
  // сознательно: сервер до `api.telegram.org` не дотягивается, и попытка
  // отправки каждую ночь писала бы в `lastBackupError` ложный сбой доставки,
  // из-за которого диагностика в «Кассе» всегда выглядела бы красной.
  const result = await runBackup(null);
  // А вот несобравшийся архив — настоящая беда, и о ней надо кричать: пропажа
  // копий на неделю началась именно с тихого сбоя. Диагностика в приложении
  // это и так покажет (`lastBackupError`), но ночной запуск никто не видит.
  const admin = getAdminChatId();
  if (!result.ok && admin && (await outboundWorks())) {
    await sendTelegram(
      admin,
      `⚠️ Ночная копия не собралась: ${escapeHtml(String(result.error || 'причина неизвестна'))}`,
    );
  }
  res.json(result);
});

// The app asks for a backup here (reliable: app → VPS always works). It records
// the requesting user as the backup recipient and kicks the GitHub runner, which
// makes the archive on the VPS and delivers it to that user in Telegram.
app.post('/api/backup/request', async (req, res) => {
  const user = authUser(req, res);
  if (!user) return;
  if (!rateLimit(`backup-req:${user.id}`, 6, 60_000)) {
    return res.status(429).json({ error: 'rate_limited' });
  }
  // A backup archive bundles EVERY user's data, so it may only ever be sent to
  // the configured owner. Previously this endpoint claimed ownership for the
  // caller unconditionally — any logged-in user could redirect the whole
  // archive to themselves. Ownership is now bootstrapped only via the bot
  // (send /backup once, or set ADMIN_CHAT_ID); the web app can never claim it.
  const admin = getAdminChatId();
  if (!admin) {
    return res.status(409).json({ error: 'owner_not_configured' });
  }
  if (String(admin) !== String(user.id)) {
    return res.status(403).json({ error: 'forbidden' });
  }
  const dispatched = await triggerBackup();
  res.json({ ok: true, dispatched: dispatched.ok, error: dispatched.error });
});

// Is this user the backup owner? (Used to show the backup control only to the
// owner.) Owner = the configured admin. When none is configured yet, nobody is
// the owner (bootstrap happens through the bot's /backup command).
app.post('/api/backup/status', async (req, res) => {
  const user = authUser(req, res);
  if (!user) return;
  if (!rateLimit(`backup-stat:${user.id}`, 30, 60_000)) {
    return res.status(429).json({ error: 'rate_limited' });
  }
  const admin = getAdminChatId();
  const owner = !!admin && String(admin) === String(user.id);
  if (!owner) return res.json({ owner, configured: !!admin });

  // Владельцу отдаём ещё и диагностику. Бэкап ломается снаружи приложения —
  // то интернет до Telegram, то место на диске, — и без этих цифр причину
  // приходится угадывать. Живая проверка стоит пары секунд.
  const diag = { outbound: null, freeMb: null, lastBackup: null, lastError: lastBackupError };
  try {
    const t0 = Date.now();
    const r = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/getMe`, {
      signal: AbortSignal.timeout(8000),
    });
    const j = await r.json().catch(() => ({}));
    diag.outbound = { ok: !!j.ok, ms: Date.now() - t0 };
  } catch (e) {
    diag.outbound = { ok: false, error: String(e?.message || e).slice(0, 120) };
  }
  try {
    const out = spawnSync('df', ['-Pm', DATA_ROOT], { encoding: 'utf8' });
    const line =
      String(out.stdout || '')
        .trim()
        .split('\n')
        .pop() || '';
    const free = Number(line.split(/\s+/)[3]);
    if (Number.isFinite(free)) diag.freeMb = free;
  } catch {
    /* df недоступен — не критично */
  }
  try {
    const files = fs
      .readdirSync(BACKUP_DIR)
      .filter((f) => f.startsWith('coco-backup-') && f.endsWith('.tar.gz'))
      .sort();
    const last = files[files.length - 1];
    if (last) {
      const st = fs.statSync(path.join(BACKUP_DIR, last));
      diag.lastBackup = { at: st.mtime.toISOString(), sizeMb: +(st.size / 1048576).toFixed(2) };
    }
  } catch {
    /* каталога может не быть */
  }
  res.json({ owner, configured: true, ...diag });
});

// Client error reports → rotating errors.log (ships in backups). Rate-limited.
app.post('/api/log', (req, res) => {
  const ip = req.ip || req.socket?.remoteAddress || 'unknown';
  if (!rateLimit(`log:${ip}`, 40, 60_000)) return res.sendStatus(429);
  const { message, stack, url, kind, initData } = req.body ?? {};
  let uid = '';
  if (initData && BOT_TOKEN) {
    try {
      validateInitDataSig(initData, BOT_TOKEN, { expiresIn: INITDATA_MAX_AGE_SEC });
      uid = String(JSON.parse(new URLSearchParams(initData).get('user') || 'null')?.id || '');
    } catch {
      /* unauthenticated report — still logged */
    }
  }
  appendLog(
    JSON.stringify({
      t: new Date().toISOString(),
      kind: String(kind || 'error').slice(0, 24),
      uid,
      url: String(url || '').slice(0, 200),
      msg: String(message || '').slice(0, 400),
      stack: String(stack || '').slice(0, 1200),
    }),
  );
  res.json({ ok: true });
});

// Telegram fetches a freshly-made backup here via a single-use, short-lived
// token (handed to it in the /backup webhook reply). Random token + 10-min TTL.
// Generic liveness probe (used by deploy verification).
app.get('/api/health', (req, res) => {
  res.json({ ok: true, uptime: process.uptime() });
});

// Serve the built Vite app (run `npm run build` first to produce dist/).
const distDir = path.join(__dirname, 'dist');
app.use(
  express.static(distDir, {
    setHeaders(res, filePath) {
      const rel = path.relative(distDir, filePath);
      if (rel.split(path.sep)[0] === 'assets') {
        // Everything in /assets/ is content-hashed by Vite → safe forever.
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      } else if (
        /(?:^|[\\/])(?:index\.html|sw\.js|registerSW\.js|manifest\.webmanifest)$/i.test(rel)
      ) {
        // The app shell + service worker must NEVER be served stale, or a cached
        // index.html keeps pointing at chunk hashes the last deploy deleted →
        // blank screen (iOS WKWebView ignores max-age=0, hence no-store).
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
        res.setHeader('Pragma', 'no-cache');
      }
    },
  }),
);

// SPA fallback: a navigation route returns index.html so client-side routing
// works. But a request for a hashed asset that no longer exists (a stale build
// asking for an old chunk) must NOT get index.html — returning text/html for a
// `.js` import yields "not a valid JavaScript MIME type" in the browser. 404 it
// so the client can recover (reload to the fresh shell).
app.get('*', (req, res) => {
  if (req.path.startsWith('/assets/') || /\.[a-z0-9]+$/i.test(req.path)) {
    return res.sendStatus(404);
  }
  // Never let the navigation shell be cached stale (see static handler above).
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.sendFile(path.join(distDir, 'index.html'));
});

const hasBotToken = !!BOT_TOKEN;

export { app, checkReminders, flushRemindersNow, hasBotToken };
