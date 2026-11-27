ALTER TABLE asset_categories
  ADD COLUMN IF NOT EXISTS overview_group VARCHAR(80),
  ADD COLUMN IF NOT EXISTS overview_order INTEGER NOT NULL DEFAULT 100;

-- 礼服概览由多个可独立借还的物资类别汇总而成；底层类别和规格保持不变。
UPDATE asset_categories
SET overview_group = '礼服', overview_order = 20
WHERE name IN ('马靴', '礼服外套', '礼服衬衫', '礼服长裤', '帽子', '礼帽', '腰带');

UPDATE asset_categories SET overview_order = 10 WHERE name = '作战靴';
UPDATE asset_categories SET overview_order = 30 WHERE name = '指挥刀';
