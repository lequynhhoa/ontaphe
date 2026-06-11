'use strict';
// ════════════════════════════════════════════════════
// backend/src/index.js  —  Ôn Tập Hè API Server
// ════════════════════════════════════════════════════

const express     = require('express');
const helmet      = require('helmet');
const cors        = require('cors');
const rateLimit   = require('express-rate-limit');
const { Pool }    = require('pg');
const jwt         = require('jsonwebtoken');
const { body, validationResult } = require('express-validator');
const winston     = require('winston');
const fs          = require('fs');
require('dotenv').config();

// ── Tạo thư mục logs ─────────────────────────────
if (!fs.existsSync('logs')) fs.mkdirSync('logs', { recursive: true });

// ── Logger ───────────────────────────────────────
const log = winston.createLogger({
  level: 'info',
  format: winston.format.combine(
    winston.format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss' }),
    winston.format.errors({ stack: true }),
    winston.format.json()
  ),
  transports: [
    new winston.transports.File({ filename: 'logs/error.log', level: 'error', maxsize: 5_242_880, maxFiles: 3 }),
    new winston.transports.File({ filename: 'logs/app.log',   maxsize: 10_485_760, maxFiles: 5 }),
    ...(process.env.NODE_ENV !== 'production'
      ? [new winston.transports.Console({ format: winston.format.combine(winston.format.colorize(), winston.format.simple()) })]
      : [])
  ],
});

// ── Kiểm tra env bắt buộc ────────────────────────
['DB_PASS', 'JWT_SECRET', 'ALLOWED_ORIGIN'].forEach(k => {
  if (!process.env[k]) { log.error(`Missing required env: ${k}`); process.exit(1); }
});

// ── PostgreSQL pool ───────────────────────────────
const db = new Pool({
  host:     process.env.DB_HOST || 'localhost',
  port:     parseInt(process.env.DB_PORT  || '5432'),
  database: process.env.DB_NAME || 'ontaphe',
  user:     process.env.DB_USER || 'ontaphe_app',
  password: process.env.DB_PASS,
  ssl:      false,        // localhost → không cần SSL
  max:      10,
  idleTimeoutMillis:       30_000,
  connectionTimeoutMillis:  5_000,
});
db.on('error', err => log.error('DB pool error', { msg: err.message }));

// Test kết nối khi khởi động
db.query('SELECT 1').then(() => log.info('✓ Database connected')).catch(e => {
  log.error('Database connection failed', { msg: e.message }); process.exit(1);
});

const JWT_SECRET   = process.env.JWT_SECRET;
const JWT_EXPIRES  = '30d';
const VALID_TOPICS = ['add10','sub10','add100','sub100','mixed','seq_up','seq_down','missing','compare','puzzle'];

// ════════════════════════════════════════════════════
// APP
// ════════════════════════════════════════════════════
const app = express();
app.set('trust proxy', 1); // Tin tưởng nginx (lấy IP thật)

// Helmet — security headers
app.use(helmet({
  crossOriginEmbedderPolicy: false,
  contentSecurityPolicy: false,
  hsts: { maxAge: 31_536_000, includeSubDomains: true },
}));

// CORS — chỉ cho phép domain đã cấu hình
const allowedOrigins = process.env.ALLOWED_ORIGIN.split(',').map(o => o.trim());
app.use(cors({
  origin: (origin, cb) => {
    if (!origin || allowedOrigins.includes(origin)) return cb(null, true);
    log.warn('CORS blocked', { origin });
    cb(new Error('CORS'));
  },
  methods: ['GET', 'POST'],
  allowedHeaders: ['Content-Type', 'Authorization'],
  maxAge: 86_400,
}));

// Body parser — giới hạn 10 KB
app.use(express.json({ limit: '10kb' }));

// Global rate limit: 60 req/phút mỗi IP
app.use('/api/', rateLimit({
  windowMs: 60_000, max: 60,
  standardHeaders: true, legacyHeaders: false,
  message: { error: 'Quá nhiều yêu cầu, thử lại sau.' },
  handler: (req, res, _n, opts) => { log.warn('Rate limit hit', { ip: req.ip, path: req.path }); res.status(429).json(opts.message); },
}));

// ── Helpers ──────────────────────────────────────
const wrap = fn => (req, res, next) => fn(req, res, next).catch(next);

function validate(req, res, next) {
  const e = validationResult(req);
  if (!e.isEmpty()) return res.status(400).json({ error: 'Dữ liệu không hợp lệ.', details: e.array().map(x => x.msg) });
  next();
}

function auth(req, res, next) {
  const h = req.headers.authorization || '';
  const t = h.startsWith('Bearer ') ? h.slice(7) : null;
  if (!t) return res.status(401).json({ error: 'Chưa xác thực.' });
  try   { req.student = jwt.verify(t, JWT_SECRET); next(); }
  catch { return res.status(401).json({ error: 'Token không hợp lệ hoặc hết hạn.' }); }
}

// ════════════════════════════════════════════════════
// ROUTES
// ════════════════════════════════════════════════════

// Health check
app.get('/api/health', wrap(async (_, res) => {
  await db.query('SELECT 1');
  res.json({ status: 'ok', time: new Date().toISOString() });
}));

// ── POST /api/students/register ─────────────────
app.post('/api/students/register',
  rateLimit({ windowMs: 60_000, max: 10, message: { error: 'Thử lại sau 1 phút.' } }),
  body('name').trim()
    .notEmpty().withMessage('Tên không được để trống.')
    .isLength({ min: 1, max: 50 }).withMessage('Tên tối đa 50 ký tự.')
    .matches(/^[\p{L}\p{N}\s'.()-]+$/u).withMessage('Tên chứa ký tự không hợp lệ.'),
  validate,
  wrap(async (req, res) => {
    const { name } = req.body;
    const { rows } = await db.query(
      `INSERT INTO students (name) VALUES ($1) RETURNING id, name, created_at`,
      [name]
    );
    const s = rows[0];
    const token = jwt.sign({ studentId: s.id, name: s.name }, JWT_SECRET, { expiresIn: JWT_EXPIRES });
    log.info('Registered', { id: s.id, name: s.name, ip: req.ip });
    res.status(201).json({ token, student: { id: s.id, name: s.name } });
  })
);

// ── POST /api/results ───────────────────────────
app.post('/api/results',
  auth,
  body('topic').isIn(VALID_TOPICS).withMessage('Topic không hợp lệ.'),
  body('topic_name').trim().notEmpty().isLength({ max: 100 }),
  body('lesson_idx').isInt({ min: 0, max: 9999 }),
  body('correct').isInt({ min: 0, max: 10 }),
  body('total').isInt({ min: 1, max: 10 }),
  body('pct').isInt({ min: 0, max: 100 }),
  body('stars').isInt({ min: 0, max: 3 }),
  body('elapsed_sec').isInt({ min: 0, max: 7200 }),
  validate,
  wrap(async (req, res) => {
    const { topic, topic_name, lesson_idx, correct, total, pct, stars, elapsed_sec } = req.body;
    const { studentId, name } = req.student;

    const chk = await db.query('SELECT id FROM students WHERE id = $1', [studentId]);
    if (!chk.rows.length) return res.status(404).json({ error: 'Học sinh không tồn tại.' });

    const { rows } = await db.query(
      `INSERT INTO results (student_id, student_name, topic, topic_name, lesson_idx, correct, total, pct, stars, elapsed_sec)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id, created_at`,
      [studentId, name, topic, topic_name, lesson_idx, correct, total, pct, stars, elapsed_sec]
    );
    await db.query('UPDATE students SET last_seen = now() WHERE id = $1', [studentId]);

    log.info('Result saved', { studentId, topic, pct, stars });
    res.status(201).json({ id: rows[0].id, created_at: rows[0].created_at });
  })
);

// ── GET /api/results/me ─────────────────────────
app.get('/api/results/me', auth, wrap(async (req, res) => {
  const { studentId } = req.student;
  const { rows } = await db.query(
    `SELECT topic, topic_name, lesson_idx, correct, total, pct, stars, elapsed_sec, created_at
     FROM results WHERE student_id = $1 ORDER BY created_at DESC LIMIT 100`,
    [studentId]
  );
  res.json({ results: rows });
}));

// ── GET /api/leaderboard ────────────────────────
app.get('/api/leaderboard',
  rateLimit({ windowMs: 30_000, max: 30 }),
  wrap(async (_, res) => {
    const { rows } = await db.query(
      `SELECT student_name, lessons_done, total_correct, total_questions, avg_pct, total_stars, last_active
       FROM leaderboard LIMIT 50`
    );
    res.json({ leaderboard: rows });
  })
);

// ── GET /api/stats/me ───────────────────────────
app.get('/api/stats/me', auth, wrap(async (req, res) => {
  const { studentId } = req.student;
  const { rows } = await db.query(
    `SELECT topic, COUNT(*) AS lessons, SUM(correct) AS total_correct, SUM(total) AS total_q,
            SUM(stars) AS stars, MAX(lesson_idx)+1 AS max_lesson,
            CASE WHEN SUM(total)>0 THEN ROUND(SUM(correct)::NUMERIC/SUM(total)*100) ELSE 0 END AS avg_pct
     FROM results WHERE student_id = $1 GROUP BY topic`,
    [studentId]
  );
  res.json({ stats: rows });
}));

// ════════════════════════════════════════════════════
// ERROR HANDLERS
// ════════════════════════════════════════════════════
app.use((_, res) => res.status(404).json({ error: 'Không tìm thấy.' }));

// Global error — KHÔNG bao giờ leak stack trace ra client
app.use((err, req, res, _next) => {
  log.error('Unhandled', { msg: err.message, stack: err.stack, path: req.path, ip: req.ip });
  if (err.code === '23505') return res.status(409).json({ error: 'Dữ liệu đã tồn tại.' });
  if (err.code === '23503') return res.status(400).json({ error: 'Tham chiếu không hợp lệ.' });
  if (err.message === 'CORS') return res.status(403).json({ error: 'Không được phép.' });
  res.status(500).json({ error: 'Lỗi hệ thống, vui lòng thử lại.' });
});

// ── Khởi động ────────────────────────────────────
const PORT   = parseInt(process.env.PORT || '3001');
const server = app.listen(PORT, '127.0.0.1', () => {
  log.info(`API running on 127.0.0.1:${PORT} [${process.env.NODE_ENV || 'dev'}]`);
});

// Graceful shutdown
function shutdown(sig) {
  log.info(`${sig} — shutting down`);
  server.close(async () => { await db.end(); log.info('Done'); process.exit(0); });
  setTimeout(() => process.exit(1), 10_000);
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT',  () => shutdown('SIGINT'));
