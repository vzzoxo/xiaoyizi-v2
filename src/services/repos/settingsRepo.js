let _getDb;

const SYSTEM_SOURCE_IPS = ['system', 'agent', 'tg_bind', 'tg_checkin', 'web_fortune'];

function init(deps) {
  _getDb = deps.getDb;
}

function hasAuditUaColumn(d) {
  try {
    const cols = d.prepare('PRAGMA table_info(audit_log)').all();
    return cols.some((c) => c.name === 'ua');
  } catch (_) {
    return false;
  }
}

function hasAuditAdminHiddenColumn(d) {
  try {
    const cols = d.prepare('PRAGMA table_info(audit_log)').all();
    return cols.some((c) => c.name === 'admin_hidden');
  } catch (_) {
    return false;
  }
}

function ensureAuditAdminHiddenColumn(d) {
  if (hasAuditAdminHiddenColumn(d)) return true;
  try {
    d.exec('ALTER TABLE audit_log ADD COLUMN admin_hidden INTEGER NOT NULL DEFAULT 0');
    return true;
  } catch (_) {
    return hasAuditAdminHiddenColumn(d);
  }
}

function addAuditLog(userId, action, detail, ip, ua = '') {
  const d = _getDb();
  const safeUa = String(ua || '').trim().slice(0, 256);
  if (hasAuditUaColumn(d)) {
    d.prepare("INSERT INTO audit_log (user_id, action, detail, ip, ua, created_at) VALUES (?, ?, ?, ?, ?, datetime('now'))").run(userId, action, detail, ip, safeUa);
    return;
  }
  d.prepare("INSERT INTO audit_log (user_id, action, detail, ip, created_at) VALUES (?, ?, ?, ?, datetime('now'))").run(userId, action, detail, ip);
}

const USER_SECURITY_ACTIONS = [
  'login_email',
  'login_nodeloc',
  'temp_login',
  'password_change',
  'password_set',
  'password_reset',
  'email_bind',
  'tg_bind',
  'tg_unbind',
  'sub_self_reset',
  'profile_update',
];

function getUserSecurityLogs(userId, limit = 10, offset = 0) {
  const d = _getDb();
  const safeLimit = Math.max(1, Math.min(50, parseInt(limit, 10) || 10));
  const safeOffset = Math.max(0, parseInt(offset, 10) || 0);
  const placeholders = USER_SECURITY_ACTIONS.map(() => '?').join(', ');
  const uaSelect = hasAuditUaColumn(d) ? "COALESCE(ua, '') AS ua" : "'' AS ua";
  return d.prepare(`
    SELECT id, action, detail, COALESCE(ip, '') AS ip, ${uaSelect}, created_at
    FROM audit_log
    WHERE user_id = ?
      AND action IN (${placeholders})
    ORDER BY id DESC
    LIMIT ? OFFSET ?
  `).all(userId, ...USER_SECURITY_ACTIONS, safeLimit, safeOffset);
}

function countUserSecurityLogs(userId) {
  const d = _getDb();
  const placeholders = USER_SECURITY_ACTIONS.map(() => '?').join(', ');
  const row = d.prepare(`
    SELECT COUNT(*) AS c
    FROM audit_log
    WHERE user_id = ?
      AND action IN (${placeholders})
  `).get(userId, ...USER_SECURITY_ACTIONS);
  return Number(row?.c || 0);
}

function escapeLikePattern(s) {
  return String(s == null ? '' : s).replace(/[\\%_]/g, '\\$&');
}

function getAuditLogs(limit = 50, offset = 0, type = 'all', options = {}) {
  const d = _getDb();
  const safeLimit = Math.max(1, Math.min(200, parseInt(limit, 10) || 50));
  const safeOffset = Math.max(0, parseInt(offset, 10) || 0);
  const sysPlaceholders = SYSTEM_SOURCE_IPS.map(() => '?').join(', ');
  const conditions = ["COALESCE(a.action, '') != 'user_multi_node_observe'"];
  if (hasAuditAdminHiddenColumn(d)) {
    conditions.push('COALESCE(a.admin_hidden, 0) = 0');
  }
  const params = [];

  if (type === 'system') {
    conditions.push(`COALESCE(a.ip, '') IN (${sysPlaceholders})`);
    params.push(...SYSTEM_SOURCE_IPS);
  } else if (type === 'user') {
    conditions.push(`COALESCE(a.ip, '') NOT IN (${sysPlaceholders})`);
    params.push(...SYSTEM_SOURCE_IPS);
  }

  const rawSearch = String(options?.search || '').trim();
  if (rawSearch) {
    const likeVal = '%' + escapeLikePattern(rawSearch) + '%';
    conditions.push(`(
      a.action LIKE ? ESCAPE '\\'
      OR COALESCE(a.detail, '') LIKE ? ESCAPE '\\'
      OR COALESCE(a.ip, '') LIKE ? ESCAPE '\\'
      OR COALESCE(u.username, '') LIKE ? ESCAPE '\\'
    )`);
    params.push(likeVal, likeVal, likeVal, likeVal);
  }

  const where = conditions.length ? ('WHERE ' + conditions.join(' AND ')) : '';
  const rows = d.prepare(`
    SELECT a.*, u.username FROM audit_log a
    LEFT JOIN users u ON a.user_id = u.id
    ${where}
    ORDER BY a.created_at DESC, a.id DESC LIMIT ? OFFSET ?
  `).all(...params, safeLimit, safeOffset);

  const total = d.prepare(`
    SELECT COUNT(*) as c FROM audit_log a
    LEFT JOIN users u ON a.user_id = u.id
    ${where}
  `).get(...params).c;

  return { rows, total };
}

function clearAuditLogs(type = 'all') {
  const d = _getDb();
  const hasHiddenCol = ensureAuditAdminHiddenColumn(d);
  const sysPlaceholders = SYSTEM_SOURCE_IPS.map(() => '?').join(', ');
  const secPlaceholders = USER_SECURITY_ACTIONS.map(() => '?').join(', ');

  let scopeSql = '';
  let scopeParams = [];
  if (type === 'system') {
    scopeSql = ` AND COALESCE(ip, '') IN (${sysPlaceholders})`;
    scopeParams = [...SYSTEM_SOURCE_IPS];
  } else if (type === 'user') {
    scopeSql = ` AND COALESCE(ip, '') NOT IN (${sysPlaceholders})`;
    scopeParams = [...SYSTEM_SOURCE_IPS];
  }

  return d.transaction(() => {
    let hidden = 0;
    if (hasHiddenCol) {
      // 用户端「账号安全记录」依赖 USER_SECURITY_ACTIONS，后台清空时仅对后台隐藏，不销毁用户记录
      const hRes = d.prepare(
        `UPDATE audit_log SET admin_hidden = 1 WHERE action IN (${secPlaceholders}) AND COALESCE(admin_hidden, 0) = 0${scopeSql}`
      ).run(...USER_SECURITY_ACTIONS, ...scopeParams);
      hidden = Number(hRes?.changes || 0);
      const dRes = d.prepare(
        `DELETE FROM audit_log WHERE action NOT IN (${secPlaceholders})${scopeSql}`
      ).run(...USER_SECURITY_ACTIONS, ...scopeParams);
      const deleted = Number(dRes?.changes || 0);
      return { changes: hidden + deleted, hidden, deleted };
    }
    if (type === 'system') {
      return d.prepare(`DELETE FROM audit_log WHERE COALESCE(ip, '') IN (${sysPlaceholders})`).run(...SYSTEM_SOURCE_IPS);
    }
    if (type === 'user') {
      return d.prepare(`DELETE FROM audit_log WHERE COALESCE(ip, '') NOT IN (${sysPlaceholders})`).run(...SYSTEM_SOURCE_IPS);
    }
    return d.prepare('DELETE FROM audit_log').run();
  })();
}

function getSetting(key) {
  const row = _getDb().prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : null;
}

function setSetting(key, value) {
  _getDb().prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(key, value);
}

module.exports = {
  init,
  addAuditLog, getAuditLogs, getUserSecurityLogs, countUserSecurityLogs, clearAuditLogs,
  getSetting, setSetting,
};
