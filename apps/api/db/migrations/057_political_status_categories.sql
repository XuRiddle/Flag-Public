-- 收敛当前账号分类；空值和注册申请原文保留，旧申请由接口兼容读取和审批。
ALTER TABLE users DROP CONSTRAINT users_political_status_check;

UPDATE users
SET political_status = CASE political_status
  WHEN '中共党员' THEN '党员'
  WHEN '中共预备党员' THEN '预备党员'
  ELSE '其他'
END
WHERE political_status IN ('中共党员','中共预备党员','民革党员','民盟盟员','民建会员','民进会员',
  '农工党党员','致公党党员','九三学社社员','台盟盟员','无党派人士');

ALTER TABLE users ADD CONSTRAINT users_political_status_check
  CHECK (political_status IN ('群众','共青团员','党员','预备党员','其他'));
