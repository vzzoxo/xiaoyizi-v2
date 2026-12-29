const crypto = require('crypto');
const logger = require('../services/logger');

function safeTokenEqual(a, b) {
  const aa = Buffer.from(String(a || ''));
  const bb = Buffer.from(String(b || ''));
  if (aa.length === 0 || bb.length === 0) return false;
  // 统一哈希到固定长度，避免长度比较泄露信息
  const ha = crypto.createHash('sha256').update(aa).digest();
  const hb = crypto.createHash('sha256').update(bb).digest();
  return crypto.timingSafeEqual(ha, hb) && aa.length === bb.length;
}

function isValidOAuthState(expectedState, incomingState) {
  if (!expectedState || !incomingState) return false;
  return safeTokenEqual(incomingState, expectedState);
}

/**
 * 吊销指定用户的历史会话（如修改密码/重置密码后）
 * 兼容 better-sqlite3-session-store 表结构: sessions(sid, sess, expire)
 */
function revokeUserSessions(rawDb, userId, exceptSid = null) {
  if (!rawDb || !userId) return 0;
  try {
    const uid = Number(userId);
    const hasTable = rawDb.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='sessions'").get();
    if (!hasTable) return 0;
    const rows = rawDb.prepare('SELECT sid, sess FROM sessions').all();
    const delStmt = rawDb.prepare('DELETE FROM sessions WHERE sid = ?');
    let removed = 0;
    for (const r of rows) {
      if (exceptSid && r.sid === exceptSid) continue;
      try {
        const parsed = typeof r.sess === 'string' ? JSON.parse(r.sess) : r.sess;
        if (parsed && Number(parsed.userId) === uid) {
          removed += delStmt.run(r.sid).changes;
        }
      } catch (_) {}
    }
    return removed;
  } catch (err) {
    logger.warn({ err, userId }, '吊销历史会话失败');
    return 0;
  }
}

module.exports = {
  safeTokenEqual,
  isValidOAuthState,
  revokeUserSessions,
};
