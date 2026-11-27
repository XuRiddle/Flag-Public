-- Rename only the old demo label; preserve personal names and all account data.
UPDATE users SET display_name = '参观者001'
WHERE username = 'visitor001' AND role = 'observer' AND display_name = '参观者（监督者）001';
