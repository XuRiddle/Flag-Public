import type { PoolClient } from 'pg';
import { MEASUREMENT_COLUMNS } from './personal-info.dto';

// This is an explicit export allowlist. The schema coverage test asks for a
// decision on every new table. Never discover exportable tables at runtime.
const domains = {
  membership: [
    'semesters', 'semester_memberships', 'approval_relations', 'member_departures', 'college_change_requests',
    'registration_settings', 'user_tutorial_progress',
  ],
  organization: [
    'capability_catalog', 'role_capabilities', 'user_capability_overrides', 'organization_departments',
    'organization_positions', 'organization_position_grants', 'organization_schema_state',
    'member_position_assignments', 'member_department_memberships', 'squadrons', 'squadron_memberships',
    'training_squads', 'training_squad_captains', 'training_squad_memberships',
    'training_squad_join_requests', 'training_squad_exit_requests', 'competition_groups', 'competition_group_members',
  ],
  attendance: [
    'attendance_automation_rules', 'training_sessions', 'training_session_participants', 'attendance_records',
    'leave_requests', 'leave_request_approvers', 'leave_cancellation_requests',
    'leave_cancellation_request_approvers', 'attendance_leave_basis',
  ],
  scoring: [
    'policy_versions', 'semester_scoring_policies', 'score_events', 'semester_final_results',
    'semester_result_versions', 'scoring_revaluations',
  ],
  inventory: [
    'asset_categories', 'asset_variants', 'asset_variant_reclassifications', 'asset_display_settings',
    'asset_borrow_policies', 'asset_borrow_policy_exceptions', 'asset_borrow_special_access',
    'asset_loans', 'asset_loan_items', 'asset_return_events', 'asset_loan_due_changes', 'asset_loan_reminders',
    'asset_loan_requests', 'asset_loan_request_items', 'asset_loan_request_approvers',
    'asset_loan_return_requests', 'asset_loan_return_request_items',
    'asset_category_proposals', 'asset_consumptions', 'asset_consumption_items',
    'asset_variant_notes', 'asset_stock_movements',
  ],
  communications: [
    'team_notifications', 'team_notification_recipients', 'notification_email_attempts', 'notification_image_settings',
  ],
  platform: ['schema_migrations', 'christmas_decor_settings', 'seasonal_effect_settings', 'login_appearance_settings'],
  developer: ['audit_logs', 'developer_monitor_settings'],
};

// Keep credentials, throttling state and personal drafts/preferences out of operational archives.
export function snapshotExclusions(developer: boolean) {
  return [
    'password_hash', 'registration_rate_limits', 'notification_templates', 'notification_reads',
    'asset_display_preferences', ...(developer ? [] : domains.developer),
  ];
}

export async function readBusinessSnapshot(client: PoolClient, excludes: string[]) {
  // Membership, attendance and the corresponding score version must reflect the same instant.
  await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
  const exportedAt = (await client.query('SELECT transaction_timestamp() AS instant')).rows[0].instant;
  const data: Record<string, unknown[]> = {};
  data.users = (await client.query(
    `SELECT id, username, display_name, student_no, role, member_type, grade_label,
            org_unit, college, college_revision, phone, email, joined_on, left_on, account_permanent, notes, is_active,
            ${Object.values(MEASUREMENT_COLUMNS).join(',')},
            must_change_password, auth_version, ui_theme, ui_color_mode, ui_font_size, last_login_at, created_at, updated_at
     FROM users ORDER BY created_at`,
  )).rows;
  data.registration_applications = (await client.query(
    `SELECT to_jsonb(r) - 'password_hash' - 'failed_login_attempts' - 'last_failed_login_at' - 'locked_until' AS data
     FROM registration_applications r ORDER BY created_at`,
  )).rows.map(row => row.data);
  for (const name of Object.values(domains).flat()) {
    if (!excludes.includes(name)) data[name] = (await client.query(`SELECT * FROM ${name}`)).rows;
  }
  data.notification_images = (await client.query(
    `SELECT notification_id,position,filename,content_type,replace(encode(content,'base64'),chr(10),'') AS content_base64
     FROM notification_images`,
  )).rows;
  return { format: 'flag-guard-business-snapshot', version: 1, exportedAt, excludes, data };
}
