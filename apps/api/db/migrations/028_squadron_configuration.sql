-- 中队配置增加共享备注；队员归属仍通过 squadron_memberships 保留完整历史。

ALTER TABLE squadrons
  ADD COLUMN IF NOT EXISTS notes VARCHAR(500);
