-- Only retire the verbatim 075 migration label. Keep custom names, historical
-- appointment snapshots, role codes, grants and system access levels intact.
WITH renamed AS (
  UPDATE organization_positions p
     SET name='队务管理员', description='长期队务管理职务，权限按当前职务授权生效。', updated_at=NOW()
   WHERE p.code='TEAM_ADMIN' AND p.is_builtin AND p.updated_by IS NULL
     AND p.name='队务管理员（原管理员）'
     AND p.description='旧管理员账号迁入的全队队务授权，可编辑、停用或结束任职'
     AND NOT EXISTS (
       SELECT 1 FROM organization_positions other
        WHERE other.department_id=p.department_id AND other.name='队务管理员'
     )
   RETURNING code
)
UPDATE organization_schema_state SET revision=revision+1, updated_at=NOW(), updated_by=NULL
 WHERE id AND EXISTS (SELECT 1 FROM renamed);
