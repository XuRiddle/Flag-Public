-- 所有账号共用可空字段；升级不推测或补写个人身份和身体数据。
ALTER TABLE users
  ADD COLUMN dormitory VARCHAR(120),
  ADD COLUMN political_status VARCHAR(30) CHECK (political_status IN
    ('群众','共青团员','中共党员','中共预备党员','民革党员','民盟盟员','民建会员','民进会员',
     '农工党党员','致公党党员','九三学社社员','台盟盟员','无党派人士','其他')),
  ADD COLUMN ethnicity VARCHAR(30),
  ADD COLUMN shoulder_width_cm NUMERIC(4,1) CHECK (shoulder_width_cm BETWEEN 5 AND 100),
  ADD COLUMN sleeve_length_cm NUMERIC(4,1) CHECK (sleeve_length_cm BETWEEN 5 AND 120),
  ADD COLUMN chest_circumference_cm NUMERIC(4,1) CHECK (chest_circumference_cm BETWEEN 20 AND 250),
  ADD COLUMN waist_circumference_cm NUMERIC(4,1) CHECK (waist_circumference_cm BETWEEN 20 AND 250),
  ADD COLUMN hip_circumference_cm NUMERIC(4,1) CHECK (hip_circumference_cm BETWEEN 20 AND 250),
  ADD COLUMN trouser_length_cm NUMERIC(4,1) CHECK (trouser_length_cm BETWEEN 20 AND 160),
  ADD COLUMN calf_circumference_cm NUMERIC(4,1) CHECK (calf_circumference_cm BETWEEN 5 AND 100),
  ADD COLUMN foot_length_cm NUMERIC(4,1) CHECK (foot_length_cm BETWEEN 5 AND 50);
