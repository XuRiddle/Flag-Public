INSERT INTO capability_catalog(code, name, description) VALUES
  ('attendance.records.manage.squad', '登记所带分队考勤', '按有效分队任命查看场次，并登记本分队队员的训练和任务考勤')
ON CONFLICT (code) DO NOTHING;

INSERT INTO organization_position_grants(position_code, capability_code, scope_type)
VALUES ('SQUAD_CAPTAIN', 'attendance.records.manage.squad', 'ASSIGNED_SQUADS')
ON CONFLICT (position_code, capability_code) DO NOTHING;

CREATE VIEW current_squad_attendance_members AS
SELECT DISTINCT captain.user_id AS captain_id, term.id AS semester_id, roster.user_id
FROM eligible_training_squad_captains captain
JOIN training_squads squad ON squad.id=captain.squad_id AND squad.status='ACTIVE'
JOIN semesters term ON term.id=squad.semester_id AND term.is_active
JOIN training_squad_memberships roster ON roster.squad_id=squad.id AND roster.semester_id=term.id AND roster.ended_at IS NULL
JOIN semester_memberships membership ON membership.user_id=roster.user_id AND membership.semester_id=term.id AND membership.is_active
JOIN users member ON member.id=roster.user_id AND member.is_active AND member.role<>'observer'
WHERE captain.assigned_at<=NOW() AND captain.ended_at IS NULL
  AND roster.joined_at<=NOW() AND membership.member_type<>'retired'
  AND (member.account_permanent OR member.left_on IS NULL OR member.left_on>=(NOW() AT TIME ZONE 'Asia/Shanghai')::date)
  AND organization_position_allows(captain.user_id, 'attendance.records.manage.squad', roster.user_id, term.id);

UPDATE organization_schema_state SET revision=revision+1, updated_at=NOW(), updated_by=NULL WHERE id;
