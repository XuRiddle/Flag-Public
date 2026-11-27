import { BadRequestException } from '@nestjs/common';
import type { PoolClient } from 'pg';

// Take this shared transaction lock before row locks whenever an operation can
// remove an administrator, including bulk changes during semester activation.
// Serializing these operations prevents concurrent requests both removing the last admin.
export async function lockAdministratorAvailability(client: PoolClient) {
  await client.query('SELECT pg_advisory_xact_lock(1179402567, 1)');
}

export async function assertAdministratorAvailable(client: PoolClient) {
  const result = await client.query<{ available: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM users WHERE role = 'admin' AND is_active = TRUE
         AND (account_permanent = TRUE OR left_on IS NULL
              OR left_on >= (NOW() AT TIME ZONE 'Asia/Shanghai')::date)
     ) AS available`,
  );
  if (!result.rows[0]?.available) {
    throw new BadRequestException('系统必须保留至少一个启用且未到期的主席团管理员，请先设置另一位有效管理员');
  }
}
