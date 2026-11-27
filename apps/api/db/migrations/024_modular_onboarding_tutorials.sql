-- 模块化新手教程进度。
-- 账号创建和 Excel 导入时不写入本表；只有真实用户完成或跳过教程后才落库。
-- 同一模块未来升级版本时，可以仅向相关用户再次展示新版内容。
CREATE TABLE user_tutorial_progress (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  module_code VARCHAR(80) NOT NULL,
  module_version INTEGER NOT NULL DEFAULT 1 CHECK (module_version > 0),
  status VARCHAR(20) NOT NULL CHECK (status IN ('COMPLETED', 'SKIPPED')),
  finished_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, module_code, module_version)
);

CREATE INDEX user_tutorial_progress_user_idx
  ON user_tutorial_progress(user_id, updated_at DESC);
