-- ════════════════════════════════════════════════════════
-- sql/01_schema.sql
-- Chạy với postgres superuser:
--   sudo -u postgres psql -f 01_schema.sql
-- ════════════════════════════════════════════════════════

-- 1. Database
CREATE DATABASE ontaphe
  ENCODING   = 'UTF8'
  LC_COLLATE = 'C'
  LC_CTYPE   = 'C'
  TEMPLATE   = template0;

-- 2. User riêng (KHÔNG phải superuser)
-- ⚠️  Thay mật khẩu trước khi chạy!
CREATE USER ontaphe_app WITH
  PASSWORD   'THAY_BANG_MAT_KHAU_MANH'
  NOSUPERUSER NOCREATEDB NOCREATEROLE LOGIN;

\c ontaphe

-- ── Tables ───────────────────────────────────────────
CREATE TABLE students (
  id         UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  name       TEXT        NOT NULL CHECK (char_length(name) BETWEEN 1 AND 50),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_stu_name ON students (name);

CREATE TABLE results (
  id           UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id   UUID        NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  student_name TEXT        NOT NULL,
  topic        TEXT        NOT NULL CHECK (topic IN (
    'add10','sub10','add100','sub100','mixed',
    'seq_up','seq_down','missing','compare','puzzle'
  )),
  topic_name   TEXT        NOT NULL,
  lesson_idx   INT         NOT NULL DEFAULT 0 CHECK (lesson_idx >= 0),
  correct      INT         NOT NULL CHECK (correct BETWEEN 0 AND 10),
  total        INT         NOT NULL CHECK (total BETWEEN 1 AND 10),
  pct          INT         NOT NULL CHECK (pct BETWEEN 0 AND 100),
  stars        INT         NOT NULL CHECK (stars BETWEEN 0 AND 3),
  elapsed_sec  INT         NOT NULL CHECK (elapsed_sec >= 0),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_res_stu     ON results (student_id);
CREATE INDEX idx_res_created ON results (created_at DESC);
CREATE INDEX idx_res_topic   ON results (topic);

-- ── View: Bảng xếp hạng ──────────────────────────────
CREATE VIEW leaderboard AS
SELECT
  s.id                                                              AS student_id,
  s.name                                                            AS student_name,
  COUNT(r.id)                                                       AS lessons_done,
  COALESCE(SUM(r.correct), 0)                                       AS total_correct,
  COALESCE(SUM(r.total),   0)                                       AS total_questions,
  CASE WHEN SUM(r.total) > 0
    THEN ROUND(SUM(r.correct)::NUMERIC / SUM(r.total) * 100)
    ELSE 0
  END                                                               AS avg_pct,
  COALESCE(SUM(r.stars), 0)                                         AS total_stars,
  s.last_seen                                                       AS last_active
FROM students s
LEFT JOIN results r ON r.student_id = s.id
GROUP BY s.id, s.name, s.last_seen
HAVING COUNT(r.id) > 0
ORDER BY total_stars DESC, avg_pct DESC, lessons_done DESC;

-- ── Phân quyền — Principle of Least Privilege ────────
GRANT CONNECT  ON DATABASE ontaphe    TO ontaphe_app;
GRANT USAGE    ON SCHEMA public       TO ontaphe_app;

GRANT SELECT, INSERT           ON TABLE students TO ontaphe_app;
GRANT UPDATE (last_seen)       ON TABLE students TO ontaphe_app;

GRANT SELECT, INSERT           ON TABLE results  TO ontaphe_app;

GRANT SELECT                   ON leaderboard    TO ontaphe_app;

-- ── Row Level Security ────────────────────────────────
ALTER TABLE students ENABLE ROW LEVEL SECURITY;
ALTER TABLE results  ENABLE ROW LEVEL SECURITY;
CREATE POLICY pol_stu ON students FOR ALL TO ontaphe_app USING (true);
CREATE POLICY pol_res ON results  FOR ALL TO ontaphe_app USING (true);
