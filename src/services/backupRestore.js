const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');
const logger = require('./logger');

async function restoreDatabaseFromBackup({
  dbModule,
  backupPath,
  backupName,
  dataDir,
  dbPath,
  allowedBackupDirs = null,
  performBackup,
  requesterIp,
  fsPromises = fs.promises,
  DatabaseCtor = Database,
}) {
  // 路径穿越与符号链接防护：确保 backupPath 严格位于预期备份目录内且为普通文件
  const resolvedBackup = path.resolve(backupPath);
  if (Array.isArray(allowedBackupDirs) && allowedBackupDirs.length > 0) {
    const safeAllowedDirs = allowedBackupDirs.map((dir) => path.resolve(dir));
    const inAllowedDir = safeAllowedDirs.some((dir) => resolvedBackup.startsWith(dir + path.sep));
    if (!inAllowedDir) {
      return { ok: false, error: '备份路径非法：不在允许的目录内' };
    }
    try {
      const lstat = await fsPromises.lstat(resolvedBackup);
      if (lstat.isSymbolicLink() || !lstat.isFile()) {
        return { ok: false, error: '备份路径非法：不允许符号链接或非普通文件' };
      }
      const realBackup = await fsPromises.realpath(resolvedBackup);
      let realInAllowed = false;
      for (const dir of safeAllowedDirs) {
        try {
          const realDir = await fsPromises.realpath(dir);
          if (realBackup.startsWith(realDir + path.sep)) {
            realInAllowed = true;
            break;
          }
        } catch (_) { /* 目录不存在则跳过 */ }
      }
      if (!realInAllowed) {
        return { ok: false, error: '备份路径非法：实际路径不在允许的目录内' };
      }
    } catch (err) {
      return { ok: false, error: `备份文件不可访问: ${err.message}` };
    }
  }

  const stagedPath = path.join(dataDir, `panel.restore.${Date.now()}.db`);

  try {
    await fsPromises.mkdir(dataDir, { recursive: true });
    await fsPromises.copyFile(backupPath, stagedPath);

    // 先校验暂存副本完整性，避免 performBackup() 在校验前触发旧备份清理删掉目标备份
    let stagedDb = null;
    let integrity;
    try {
      stagedDb = new DatabaseCtor(stagedPath, { readonly: true });
      integrity = stagedDb.pragma('integrity_check', { simple: true });
    } finally {
      if (stagedDb) {
        try { stagedDb.close(); } catch (_) {}
      }
    }
    if (String(integrity).toLowerCase() !== 'ok') {
      await fsPromises.unlink(stagedPath).catch((err) => {
        logger.debug({ err, stagedPath }, '删除无效恢复暂存文件失败，已忽略');
      });
      return { ok: false, error: `备份完整性校验失败: ${integrity}` };
    }

    const preBackup = await performBackup(dbModule.getDb(), { skipCleanup: true });
    if (!preBackup.ok) {
      await fsPromises.unlink(stagedPath).catch(() => {});
      return { ok: false, error: '创建恢复前备份失败: ' + (preBackup.error || '') };
    }

    try {
      const live = dbModule.getDb();
      live.pragma('wal_checkpoint(TRUNCATE)');
    } catch (err) {
      logger.debug({ err }, '恢复前执行 WAL checkpoint 失败，已忽略');
    }
    dbModule.closeDb();

    await fsPromises.rename(stagedPath, dbPath);
    await fsPromises.unlink(`${dbPath}-wal`).catch((err) => {
      logger.debug({ err, path: `${dbPath}-wal` }, '删除 WAL 文件失败，已忽略');
    });
    await fsPromises.unlink(`${dbPath}-shm`).catch((err) => {
      logger.debug({ err, path: `${dbPath}-shm` }, '删除 SHM 文件失败，已忽略');
    });

    const reopened = dbModule.reopenDb();
    const liveIntegrity = reopened.pragma('integrity_check', { simple: true });
    if (String(liveIntegrity).toLowerCase() !== 'ok') {
      // 自动回滚到恢复前备份，避免线上保留损坏库
      try {
        dbModule.closeDb();
        await fsPromises.copyFile(preBackup.backupPath, dbPath);
        await fsPromises.unlink(`${dbPath}-wal`).catch(() => {});
        await fsPromises.unlink(`${dbPath}-shm`).catch(() => {});
        dbModule.reopenDb();
      } catch (rbErr) {
        logger.error({ err: rbErr, preBackup: preBackup.backupPath }, '恢复失败后回滚也失败');
      }
      return { ok: false, error: `恢复后数据库完整性异常（已尝试回滚）: ${liveIntegrity}` };
    }

    dbModule.addAuditLog(null, 'backup_restore', `从备份恢复: ${backupName}`, requesterIp);
    return { ok: true, message: '恢复成功，已自动重载数据库连接（建议重启进程以确保会话连接同步）' };
  } catch (err) {
    try { dbModule.reopenDb(); } catch (reopenErr) {
      logger.debug({ err: reopenErr }, '恢复失败后重连数据库失败，已忽略');
    }
    await fsPromises.unlink(stagedPath).catch((unlinkErr) => {
      logger.debug({ err: unlinkErr, stagedPath }, '恢复失败后清理暂存文件失败，已忽略');
    });
    return { ok: false, error: err.message };
  }
}

module.exports = {
  restoreDatabaseFromBackup,
};
