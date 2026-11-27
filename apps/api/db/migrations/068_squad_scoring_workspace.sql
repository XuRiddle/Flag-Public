INSERT INTO capability_catalog(code, name, description) VALUES
  ('score.workspace.read.squad', '查看所带分队的志愿计分', '按当前学期的有效分队任命查看所属成员的计分、考勤和任务统计')
ON CONFLICT (code) DO NOTHING;
