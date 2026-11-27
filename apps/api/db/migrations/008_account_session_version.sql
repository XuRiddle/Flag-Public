-- 密码被修改或由管理员重置后递增版本，使之前签发的登录令牌立即失效。
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS auth_version INTEGER NOT NULL DEFAULT 1;

ALTER TABLE users
  ADD CONSTRAINT users_auth_version_positive CHECK (auth_version > 0);
