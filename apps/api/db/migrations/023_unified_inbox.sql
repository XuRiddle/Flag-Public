-- 第11步：统一消息与待办中心。
-- 业务消息由当前业务表实时聚合，本表只保存每个用户的已读游标，
-- 因此审批状态变化会立即反映，同时不会复制或割裂业务数据。
CREATE TABLE notification_reads (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  item_key VARCHAR(220) NOT NULL,
  read_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, item_key)
);

CREATE INDEX notification_reads_user_idx
  ON notification_reads(user_id, read_at DESC);
