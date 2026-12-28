import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync, backup } from 'node:sqlite';
import assert from 'node:assert/strict';
import test from 'node:test';
import * as unzipper from 'unzipper';
import { assertBackupDestination, BACKUP_BUSY_MESSAGE, exportFullBackup, type BackupManifest } from '../src/main/backup';
import { SharedWorkbench } from '../src/main/remote-state';

function createDataDir(root: string) {
  const dataDir = join(root, 'data');
  mkdirSync(join(dataDir, 'attachments'), { recursive: true });
  const database = new DatabaseSync(join(dataDir, 'workbench.sqlite'));
  database.exec('CREATE TABLE workbench (id INTEGER PRIMARY KEY, payload TEXT NOT NULL)');
  database.prepare('INSERT INTO workbench VALUES (1, ?)').run('{"hello":"知序"}');
  database.close();
  writeFileSync(join(dataDir, 'attachments', 'a'.repeat(64) + '.txt'), '附件一');
  writeFileSync(join(dataDir, 'attachments', 'b'.repeat(64) + '.pdf'), Buffer.from([0x25, 0x50, 0x44, 0x46, 0, 1, 2]));
  // 不应进入备份包的内容
  mkdirSync(join(dataDir, 'backups'), { recursive: true });
  writeFileSync(join(dataDir, 'backups', 'old.sqlite'), 'old');
  writeFileSync(join(dataDir, 'updates.json'), '{}');
  return dataDir;
}

async function backupDatabaseFrom(dataDir: string) {
  return async (path: string) => {
    const database = new DatabaseSync(join(dataDir, 'workbench.sqlite'), { readOnly: true });
    try { await backup(database, path); } finally { database.close(); }
  };
}

test('full backup exports database, attachments and a verifiable manifest', async () => {
  const root = mkdtempSync(join(tmpdir(), 'zhixu-backup-'));
  try {
    const dataDir = createDataDir(root);
    const destination = join(root, '知序完整备份-2026-12-28.zhixubak');
    const result = await exportFullBackup({
      dataDir, destination, appVersion: '0.2.24',
      backupDatabase: await backupDatabaseFrom(dataDir),
      now: new Date('2026-12-28T11:40:00+08:00')
    });
    assert.equal(result.attachments, 2);
    assert.ok(result.totalBytes > 0);
    assert.equal(existsSync(destination), true);

    const archive = await unzipper.Open.file(destination);
    const names = archive.files.map(file => file.path).sort();
    assert.deepEqual(names, [
      'attachments/' + 'a'.repeat(64) + '.txt',
      'attachments/' + 'b'.repeat(64) + '.pdf',
      'manifest.json',
      'workbench.sqlite'
    ]);
    const manifest = JSON.parse(
      (await archive.files.find(file => file.path === 'manifest.json')!.buffer()).toString('utf8')
    ) as BackupManifest;
    assert.equal(manifest.format, 'zhixu-backup');
    assert.equal(manifest.formatVersion, 1);
    assert.equal(manifest.appVersion, '0.2.24');
    assert.equal(manifest.createdAt, '2026-12-28T03:40:00.000Z');
    assert.deepEqual(manifest.includes, ['database', 'attachments']);
    assert.equal(manifest.settingsEncryptedWith, 'os-safe-storage');
    assert.equal(manifest.counts.attachments, 2);
    assert.equal(manifest.files.length, 3);
    assert.equal(manifest.counts.totalBytes,
      manifest.files.reduce((sum, file) => sum + file.size, 0));
    for (const entry of manifest.files) {
      const bytes = await archive.files.find(file => file.path === entry.path)!.buffer();
      assert.equal(bytes.length, entry.size, entry.path);
      assert.equal(createHash('sha256').update(bytes).digest('hex'), entry.sha256, entry.path);
    }
    const databaseBytes = await archive.files.find(file => file.path === 'workbench.sqlite')!.buffer();
    const extracted = join(root, 'extracted.sqlite');
    writeFileSync(extracted, databaseBytes);
    const database = new DatabaseSync(extracted, { readOnly: true });
    const row = database.prepare('SELECT COUNT(*) AS count FROM workbench').get() as { count: number };
    assert.equal(Number(row.count), 1);
    database.close();
    // 临时文件不残留
    assert.equal(readFileSync(destination).length, result.totalBytes);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('full backup works without an attachments folder', async () => {
  const root = mkdtempSync(join(tmpdir(), 'zhixu-backup-'));
  try {
    const dataDir = join(root, 'data');
    mkdirSync(dataDir, { recursive: true });
    const database = new DatabaseSync(join(dataDir, 'workbench.sqlite'));
    database.exec('CREATE TABLE workbench (id INTEGER PRIMARY KEY, payload TEXT NOT NULL)');
    database.prepare('INSERT INTO workbench VALUES (1, ?)').run('{}');
    database.close();
    const destination = join(root, 'backup.zhixubak');
    const result = await exportFullBackup({
      dataDir, destination, appVersion: '0.2.24',
      backupDatabase: await backupDatabaseFrom(dataDir)
    });
    assert.equal(result.attachments, 0);
    const archive = await unzipper.Open.file(destination);
    assert.deepEqual(archive.files.map(file => file.path).sort(), ['manifest.json', 'workbench.sqlite']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('full backup refuses a destination inside the data directory', async () => {
  const root = mkdtempSync(join(tmpdir(), 'zhixu-backup-'));
  try {
    const dataDir = createDataDir(root);
    assert.throws(() => assertBackupDestination(dataDir, join(dataDir, 'x.zhixubak')), /数据文件夹之外/);
    assert.throws(() => assertBackupDestination(dataDir, join(dataDir, 'attachments', 'x.zhixubak')), /数据文件夹之外/);
    assert.doesNotThrow(() => assertBackupDestination(dataDir, join(root, 'x.zhixubak')));
    await assert.rejects(exportFullBackup({
      dataDir, destination: join(dataDir, 'x.zhixubak'), appVersion: '0.2.24',
      backupDatabase: await backupDatabaseFrom(dataDir)
    }), /数据文件夹之外/);
    assert.equal(existsSync(join(dataDir, 'x.zhixubak')), false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('saving is rejected while a full backup is being exported', () => {
  let backingUp = true;
  const shared = new SharedWorkbench(
    { load: () => null, save: () => { throw new Error('不应被调用'); } },
    () => { if (backingUp) throw new Error(BACKUP_BUSY_MESSAGE); }
  );
  assert.throws(() => shared.save({}, shared.revision), /正在导出完整备份/);
  backingUp = false;
  // 闸门放开后进入正常校验（快照不合法而报错，而不是备份占用错误）
  assert.throws(() => shared.save({}, shared.revision), error =>
    !(error instanceof Error) || !error.message.includes('正在导出完整备份'));
});
