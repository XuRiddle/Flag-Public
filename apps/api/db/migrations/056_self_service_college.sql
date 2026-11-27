-- 书院改为本人直接保存，保留历史申请；旧申请不自动覆盖当前书院。
WITH retired AS (
  UPDATE college_change_requests SET status='CANCELLED',
    review_note=COALESCE(NULLIF(review_note,''), '书院审批流程已取消，请在个人设置直接保存书院'),
    reviewed_at=NOW(), updated_at=NOW()
  WHERE status='PENDING' RETURNING id,user_id
)
INSERT INTO audit_logs(action,entity_type,entity_id,details)
SELECT 'college.approval_retired','college_change_request',id,
  jsonb_build_object('userId',user_id,'reason','书院改为本人直接维护') FROM retired;
