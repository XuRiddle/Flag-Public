INSERT INTO capability_catalog(code, name, description) VALUES
  ('score.workspace.read', '查看志愿计分工作区', '查看职责范围内的计分明细和全队训练与任务统计')
ON CONFLICT (code) DO NOTHING;
