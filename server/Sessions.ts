import {createHash,randomBytes} from 'node:crypto';
import type {CloudDatabase} from './CloudDatabase';

/** 一个账号同时最多允许在 2 台设备上保持登录。 */
export const MAX_DEVICES = 2;
export const SESSION_TTL_MS = 30 * 86400000;

const hash = (token: string) => createHash('sha256').update(token).digest('hex');

/**
 * 建立会话并执行设备数限制：超过上限时踢掉最早登录的那台设备。
 * deviceId 缺失的旧客户端按“同一台未知设备”处理，不参与踢人。
 */
export function createSession(db: CloudDatabase, userId: string, deviceId: string | undefined, now: number = Date.now()) {
  const token = randomBytes(32).toString('base64url');
  const expires = now + SESSION_TTL_MS;
  // 不在这里开启事务：调用方（登录）已经在事务内，嵌套 BEGIN 会失败。
  {
    db.raw.prepare('DELETE FROM sessions WHERE expires_at<=?').run(now);
    if (deviceId) {
      db.raw.prepare('DELETE FROM sessions WHERE user_id=? AND device_id=?').run(userId, deviceId);
      const others = db.raw
        .prepare(
          `SELECT device_id, MAX(created_at) AS latest FROM sessions
           WHERE user_id=? AND device_id IS NOT NULL AND device_id<>?
           GROUP BY device_id ORDER BY latest ASC`,
        )
        .all(userId, deviceId) as { device_id: string; latest: number }[];
      for (let i = 0; i <= others.length - MAX_DEVICES; i += 1) {
        db.raw.prepare('DELETE FROM sessions WHERE user_id=? AND device_id=?').run(userId, others[i].device_id);
      }
    }
    db.raw
      .prepare('INSERT INTO sessions(token_hash,user_id,expires_at,device_id,created_at) VALUES(?,?,?,?,?)')
      .run(hash(token), userId, expires, deviceId ?? null, now);
  }
  return { token, expiresAt: new Date(expires).toISOString() };
}
