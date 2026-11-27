-- 第8步：让借还单与库存流水显式记录所属学期，避免仅按自然日期推断造成漏导。
-- 字段保持可空以兼容无法可靠归属的极早期历史数据；所有新记录都会写入当前学期。

ALTER TABLE asset_loans
  ADD COLUMN IF NOT EXISTS semester_id UUID REFERENCES semesters(id);

UPDATE asset_loans loan
SET semester_id = COALESCE(
  (
    SELECT request.semester_id
    FROM asset_loan_requests request
    WHERE request.loan_id = loan.id
    ORDER BY request.created_at DESC
    LIMIT 1
  ),
  (
    SELECT semester.id
    FROM semesters semester
    WHERE loan.borrowed_at >= semester.starts_on::timestamp AT TIME ZONE 'Asia/Shanghai'
      AND loan.borrowed_at < (semester.ends_on + 1)::timestamp AT TIME ZONE 'Asia/Shanghai'
    ORDER BY semester.is_active DESC, semester.starts_on DESC
    LIMIT 1
  ),
  (SELECT id FROM semesters WHERE is_active = TRUE LIMIT 1)
)
WHERE loan.semester_id IS NULL;

CREATE INDEX IF NOT EXISTS asset_loans_semester_idx
  ON asset_loans(semester_id, borrowed_at DESC);

ALTER TABLE asset_stock_movements
  ADD COLUMN IF NOT EXISTS semester_id UUID REFERENCES semesters(id);

UPDATE asset_stock_movements movement
SET semester_id = COALESCE(
  CASE movement.source_type
    WHEN 'asset_loan' THEN (
      SELECT loan.semester_id FROM asset_loans loan WHERE loan.id = movement.source_id
    )
    WHEN 'asset_consumption' THEN (
      SELECT consumption.semester_id
      FROM asset_consumptions consumption
      WHERE consumption.id = movement.source_id
    )
    ELSE NULL
  END,
  (
    SELECT semester.id
    FROM semesters semester
    WHERE movement.created_at >= semester.starts_on::timestamp AT TIME ZONE 'Asia/Shanghai'
      AND movement.created_at < (semester.ends_on + 1)::timestamp AT TIME ZONE 'Asia/Shanghai'
    ORDER BY semester.is_active DESC, semester.starts_on DESC
    LIMIT 1
  ),
  (SELECT id FROM semesters WHERE is_active = TRUE LIMIT 1)
)
WHERE movement.semester_id IS NULL;

CREATE INDEX IF NOT EXISTS asset_stock_movements_semester_idx
  ON asset_stock_movements(semester_id, created_at DESC);

