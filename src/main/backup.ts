import { ZipArchive } from 'archiver';
import { createHash, randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, rename, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

// 完整备份包（.zhixubak，内部为标准 ZIP）：
//   manifest.json       格式版本、应用版本、文件清单与 sha256
//   workbench.sqlite    node:sqlite backup() 的一致性副本
//   attachments/…       附件原文件
// 不包含 plugins/、remote/、backups/、updates.json（见备份/恢复设计）。
// 设置中的密钥经系统安全存储（safeStorage）加密，与本机绑定，
// 换电脑恢复后需重新填写；manifest 以 settingsEncryptedWith 标明。

export const BACKUP_BUSY_MESSAGE = '正在导出完整备份，暂时不能保存或处理附件，请稍候重试';

export interface FullBackupResult {
  attachments: number;
  /** 备份包文件本身的大小（字节） */
  totalBytes: number;
}

export interface BackupFileEntry {
  path: string;
  size: number;
  sha256: string;
}

export interface BackupManifest {
  format: 'zhixu-backup';
  formatVersion: 1;
  appVersion: string;
  createdAt: string;
  platform: string;
  includes: string[];
  settingsEncryptedWith: 'os-safe-storage';
  files: BackupFileEntry[];
  counts: { attachments: number; totalBytes: number };
}

function inside(parent: string, child: string): boolean {
  const value = relative(resolve(parent), resolve(child));
  return value === '' || (!isAbsolute(value) && value !== '..' && !value.startsWith('..' + sep));
}

/** 备份包不能写进数据目录：避免递归打包、覆盖正在使用的数据库或附件。 */
export function assertBackupDestination(dataDir: string, destination: string): string {
  const target = resolve(destination);
  if (inside(dataDir, target)) {
    throw new Error('完整备份须保存到数据文件夹之外，请选择其他位置');
  }
  return target;
}

async function hashFile(path: string): Promise<{ size: number; sha256: string }> {
  const hash = createHash('sha256');
  let size = 0;
  for await (const chunk of createReadStream(path)) {
    size += (chunk as Buffer).length;
    hash.update(chunk as Buffer);
  }
  return { size, sha256: hash.digest('hex') };
}

async function listAttachments(directory: string, prefix = ''): Promise<{ source: string; entry: string }[]> {
  if (!existsSync(directory)) return [];
  const found: { source: string; entry: string }[] = [];
  const entries = await readdir(directory, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const source = join(directory, entry.name);
    const name = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) found.push(...await listAttachments(source, name));
    // 只打包普通文件；符号链接等非常规条目跳过，避免把数据目录外的内容带进备份。
    else if (entry.isFile()) found.push({ source, entry: `attachments/${name}` });
  }
  return found;
}

export async function exportFullBackup(options: {
  dataDir: string;
  destination: string;
  appVersion: string;
  /** 把当前数据库一致性备份到指定路径（WorkbenchStore.backup） */
  backupDatabase: (path: string) => Promise<void>;
  now?: Date;
  /** 恢复留底等内部用途：允许写到数据目录 backups/ 内（仍只打包数据库+附件，不递归） */
  allowInsideDataDir?: boolean;
}): Promise<FullBackupResult> {
  const destination = options.allowInsideDataDir
    ? resolve(options.destination)
    : assertBackupDestination(options.dataDir, options.destination);
  await mkdir(dirname(destination), { recursive: true });
  const staging = await mkdtemp(join(tmpdir(), 'zhixu-backup-'));
  // 先写目标同目录的临时文件，全部成功后 rename，避免半成品冒充备份。
  const temporary = join(dirname(destination),
    `.zhixu-backup-${randomBytes(8).toString('hex')}.tmp`);
  try {
    const databaseCopy = join(staging, 'workbench.sqlite');
    await options.backupDatabase(databaseCopy);
    const attachments = await listAttachments(join(options.dataDir, 'attachments'));
    const files: BackupFileEntry[] = [];
    const databaseInfo = await hashFile(databaseCopy);
    files.push({ path: 'workbench.sqlite', ...databaseInfo });
    for (const attachment of attachments) {
      files.push({ path: attachment.entry, ...await hashFile(attachment.source) });
    }
    const manifest: BackupManifest = {
      format: 'zhixu-backup',
      formatVersion: 1,
      appVersion: options.appVersion,
      createdAt: (options.now ?? new Date()).toISOString(),
      platform: process.platform,
      includes: ['database', 'attachments'],
      settingsEncryptedWith: 'os-safe-storage',
      files,
      counts: {
        attachments: attachments.length,
        totalBytes: files.reduce((sum, file) => sum + file.size, 0)
      }
    };
    await new Promise<void>((resolvePromise, reject) => {
      const output = createWriteStream(temporary, { flags: 'wx' });
      const archive = new ZipArchive({ zlib: { level: 9 } });
      output.on('close', resolvePromise);
      output.on('error', reject);
      archive.on('error', reject);
      archive.pipe(output);
      archive.append(JSON.stringify(manifest, null, 2), { name: 'manifest.json' });
      archive.file(databaseCopy, { name: 'workbench.sqlite' });
      for (const attachment of attachments) archive.file(attachment.source, { name: attachment.entry });
      void archive.finalize().catch(reject);
    });
    await rename(temporary, destination);
    return { attachments: attachments.length, totalBytes: (await stat(destination)).size };
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => {});
    throw error;
  } finally {
    await rm(staging, { recursive: true, force: true }).catch(() => {});
  }
}

// ---- 从完整备份恢复 ----
// 两阶段：prepareRestore 解包到暂存目录并全校验（现有数据不动），
// 用户确认后 applyRestore 留底、切换、由调用方重启；失败自动回滚。

import { DatabaseSync } from 'node:sqlite';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import * as unzipper from 'unzipper';
import { z } from 'zod';
import { snapshotSchema } from '../shared/contracts';

export const RESTORE_BUSY_MESSAGE = '正在恢复完整备份，暂时不能保存或处理附件，请稍候重试';

const MAX_RESTORE_BYTES = 4 * 1024 * 1024 * 1024;
const MAX_MANIFEST_BYTES = 10 * 1024 * 1024;

export interface RestoreSummary {
  createdAt: string;
  appVersion: string;
  attachments: number;
  /** 备份包内文件未压缩总大小（manifest counts.totalBytes） */
  totalBytes: number;
  /** 缺失的附件文件名（警告后可继续恢复） */
  missingAttachments: string[];
  warnings: string[];
}

export interface PreparedRestore {
  stagingDir: string;
  summary: RestoreSummary;
}

const manifestSchema = z.object({
  format: z.literal('zhixu-backup'),
  formatVersion: z.number().int(),
  appVersion: z.string().min(1).max(40),
  createdAt: z.string().min(1).max(60),
  platform: z.string().max(40).optional(),
  includes: z.array(z.string().max(40)).max(20),
  settingsEncryptedWith: z.string().max(60).optional(),
  files: z.array(z.object({
    path: z.string().min(1).max(500),
    size: z.number().int().min(0),
    sha256: z.string().regex(/^[a-f0-9]{64}$/)
  })).min(1).max(100_000),
  counts: z.object({
    attachments: z.number().int().min(0),
    totalBytes: z.number().int().min(0)
  })
});

/** 校验包内路径：只允许 manifest.json、workbench.sqlite、attachments/ 下的普通相对路径。 */
function assertSafeEntryPath(path: string): string {
  const normalized = path.replace(/\\/g, '/');
  if (!normalized || normalized.startsWith('/') || /^[a-zA-Z]:/.test(normalized) ||
      normalized.split('/').some(part => part === '..' || part === '' || part === '.')) {
    throw new Error(`备份包包含不安全的路径：${path}`);
  }
  if (normalized !== 'manifest.json' && normalized !== 'workbench.sqlite' &&
      !normalized.startsWith('attachments/')) {
    throw new Error(`备份包包含不应存在的文件：${path}`);
  }
  return normalized;
}

function majorVersion(version: string): number {
  const major = Number.parseInt(version.split('.')[0], 10);
  return Number.isFinite(major) ? major : 0;
}

async function extractEntry(entry: unzipper.File, destination: string, budget: { remaining: number }) {
  await mkdir(dirname(destination), { recursive: true });
  let written = 0;
  const counter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      written += chunk.length;
      if (written > budget.remaining) {
        callback(new Error('备份包解压后超过大小上限，已拒绝恢复'));
        return;
      }
      callback(null, chunk);
    }
  });
  await pipeline(entry.stream(), counter, createWriteStream(destination, { flags: 'wx' }));
  budget.remaining -= written;
  return written;
}

/** 校验暂存数据库：workbench 表恰好 1 行且快照可解析；返回快照引用的附件 assetId。 */
function verifyStagedDatabase(path: string): string[] {
  let database: DatabaseSync | undefined;
  try {
    database = new DatabaseSync(path, { readOnly: true });
    const rows = database.prepare('SELECT payload FROM workbench').all() as { payload: string }[];
    if (rows.length !== 1) throw new Error('备份包中的数据库内容不完整');
    const saved = JSON.parse(rows[0].payload);
    // 加密设置在试加载时剔除：跨机解不开不影响数据本身的校验。
    delete saved.encryptedSettings;
    delete saved.encryptedPreferences;
    const snapshot = snapshotSchema.parse(saved);
    const documents = (snapshot.db as { documents?: unknown }).documents;
    if (!Array.isArray(documents)) return [];
    return documents
      .map(doc => (doc as { assetId?: unknown })?.assetId)
      .filter((id): id is string => typeof id === 'string' && id.length > 0);
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('备份包')) throw error;
    throw new Error('备份包中的数据库无法读取或内容不合法，已拒绝恢复');
  } finally { database?.close(); }
}

export async function prepareRestore(options: {
  dataDir: string;
  source: string;
  appVersion: string;
}): Promise<PreparedRestore> {
  const source = resolve(options.source);
  if (!existsSync(source)) throw new Error('找不到所选备份文件');
  // 暂存目录放在数据目录旁（同盘），切换时 rename 原子完成。
  const stagingDir = join(dirname(resolve(options.dataDir)),
    `restore-staging-${randomBytes(8).toString('hex')}`);
  try {
    const archive = await unzipper.Open.file(source).catch(() => {
      throw new Error('所选文件不是有效的知序完整备份包');
    });
    const entries = new Map<string, unzipper.File>();
    for (const entry of archive.files) {
      const path = assertSafeEntryPath(entry.path.replace(/\/$/, ''));
      // 符号链接等非常规条目一律拒绝，避免解包写到暂存目录之外。
      const mode = (entry.externalFileAttributes >>> 16) & 0o170000;
      if (mode === 0o120000) throw new Error(`备份包包含符号链接，已拒绝恢复：${entry.path}`);
      if (entry.type === 'Directory') continue;
      if (entries.has(path)) throw new Error(`备份包包含重复文件：${path}`);
      entries.set(path, entry);
    }
    const manifestEntry = entries.get('manifest.json');
    if (!manifestEntry) throw new Error('备份包缺少校验清单（manifest.json），不是完整备份');
    if (manifestEntry.uncompressedSize > MAX_MANIFEST_BYTES) {
      throw new Error('备份包校验清单异常过大，已拒绝恢复');
    }
    let manifest: z.infer<typeof manifestSchema>;
    try {
      manifest = manifestSchema.parse(JSON.parse((await manifestEntry.buffer()).toString('utf8')));
    } catch {
      throw new Error('备份包校验清单无法解析或格式不符，已拒绝恢复');
    }
    if (manifest.formatVersion !== 1) {
      throw new Error(`不支持的备份格式版本（${manifest.formatVersion}），请升级知序后再恢复`);
    }
    if (majorVersion(manifest.appVersion) > majorVersion(options.appVersion)) {
      throw new Error(`此备份来自更新版本的知序（${manifest.appVersion}），请先升级知序再恢复`);
    }
    if (!manifest.includes.includes('database')) {
      throw new Error('备份包未包含数据库，不是完整备份');
    }
    const declared = new Map(manifest.files.map(file => [file.path, file]));
    for (const path of declared.keys()) assertSafeEntryPath(path);
    if (!declared.has('workbench.sqlite')) throw new Error('备份包清单未包含数据库，已拒绝恢复');
    for (const path of entries.keys()) {
      if (path !== 'manifest.json' && !declared.has(path)) {
        throw new Error(`备份包包含清单之外的文件：${path}`);
      }
    }
    const declaredTotal = manifest.files.reduce((sum, file) => sum + file.size, 0);
    if (declaredTotal > MAX_RESTORE_BYTES) {
      throw new Error('备份包内容超过大小上限（4 GB），已拒绝恢复');
    }

    await mkdir(join(stagingDir, 'attachments'), { recursive: true });
    // 解压预算以清单声明为准并留少量余量，防 zip 炸弹。
    const budget = { remaining: Math.min(MAX_RESTORE_BYTES, Math.ceil(declaredTotal * 1.1) + 1024 * 1024) };
    const missingAttachments: string[] = [];
    let extractedAttachments = 0;
    for (const file of manifest.files) {
      const entry = entries.get(file.path);
      if (!entry) {
        // 附件缺失警告后可继续（决策 5）；数据库缺失则硬拒绝。
        if (file.path.startsWith('attachments/')) { missingAttachments.push(file.path.slice('attachments/'.length)); continue; }
        throw new Error(`备份包缺少文件：${file.path}`);
      }
      const destination = join(stagingDir, ...file.path.split('/'));
      if (!inside(stagingDir, destination)) throw new Error(`备份包包含不安全的路径：${file.path}`);
      await extractEntry(entry, destination, budget);
      const actual = await hashFile(destination);
      if (actual.size !== file.size || actual.sha256 !== file.sha256) {
        throw new Error(`备份包文件校验失败（可能已损坏）：${file.path}`);
      }
      if (file.path.startsWith('attachments/')) extractedAttachments += 1;
    }

    const referenced = verifyStagedDatabase(join(stagingDir, 'workbench.sqlite'));
    const present = new Set([...declared.keys()]
      .filter(path => path.startsWith('attachments/'))
      .map(path => path.slice('attachments/'.length)));
    for (const assetId of referenced) {
      if (!present.has(assetId) && !missingAttachments.includes(assetId)) missingAttachments.push(assetId);
    }
    const warnings: string[] = [];
    if (missingAttachments.length) {
      warnings.push(`有 ${missingAttachments.length} 个附件原文件不在备份包中，恢复后这些附件将无法打开原文件，其余数据完整。`);
    }
    return {
      stagingDir,
      summary: {
        createdAt: manifest.createdAt,
        appVersion: manifest.appVersion,
        attachments: extractedAttachments,
        totalBytes: manifest.counts.totalBytes,
        missingAttachments,
        warnings
      }
    };
  } catch (error) {
    await rm(stagingDir, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}

export async function discardRestore(stagingDir: string): Promise<void> {
  await rm(stagingDir, { recursive: true, force: true }).catch(() => {});
}

function timestampName(now: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}` +
    `-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
}

/**
 * 执行切换：先留底当前数据，再把暂存内容移入数据目录。
 * 调用方负责在此之前暂停写入、停止远程/插件，并在成功后重启应用；
 * 任一步失败自动把原数据移回并抛错说明已回滚。
 */
export async function applyRestore(options: {
  dataDir: string;
  stagingDir: string;
  /** 把当前数据完整备份到指定路径（before-restore 留底） */
  backupCurrent: (destination: string) => Promise<void>;
  /** 关闭当前数据库连接，释放文件句柄后再移动文件 */
  closeStore: () => void;
  now?: Date;
}): Promise<{ beforeRestoreBackup: string; rollbackDir: string }> {
  const dataDir = resolve(options.dataDir);
  const stamp = timestampName(options.now ?? new Date());
  const backupsDir = join(dataDir, 'backups');
  await mkdir(backupsDir, { recursive: true });
  const beforeRestoreBackup = join(backupsDir, `before-restore-${stamp}.zhixubak`);
  await options.backupCurrent(beforeRestoreBackup);

  const rollbackDir = join(backupsDir, `rollback-${stamp}`);
  await mkdir(rollbackDir, { recursive: true });
  options.closeStore();
  const movedOut: string[] = [];
  let movedInDatabase = false;
  let movedInAttachments = false;
  try {
    for (const name of ['workbench.sqlite', 'workbench.sqlite-wal', 'workbench.sqlite-shm', 'attachments']) {
      const from = join(dataDir, name);
      if (!existsSync(from)) continue;
      await rename(from, join(rollbackDir, name));
      movedOut.push(name);
    }
    await rename(join(options.stagingDir, 'workbench.sqlite'), join(dataDir, 'workbench.sqlite'));
    movedInDatabase = true;
    const stagedAttachments = join(options.stagingDir, 'attachments');
    if (existsSync(stagedAttachments)) {
      await rename(stagedAttachments, join(dataDir, 'attachments'));
    } else {
      await mkdir(join(dataDir, 'attachments'), { recursive: true });
    }
    movedInAttachments = true;
    // 旧 WAL/SHM 已随原库移入 rollback；再清一次残留，避免新库误读旧日志。
    await rm(join(dataDir, 'workbench.sqlite-wal'), { force: true });
    await rm(join(dataDir, 'workbench.sqlite-shm'), { force: true });
  } catch (error) {
    // 回滚：移走已移入的新数据，把原数据移回。
    try {
      if (movedInDatabase) await rm(join(dataDir, 'workbench.sqlite'), { force: true });
      if (movedInAttachments) await rm(join(dataDir, 'attachments'), { recursive: true, force: true });
      for (const name of movedOut.reverse()) {
        await rename(join(rollbackDir, name), join(dataDir, name));
      }
    } catch {
      throw new Error(`恢复失败且自动回滚未完成，原数据保留在 ${rollbackDir}，请勿删除并联系支持。原始错误：${String(error)}`);
    }
    throw new Error(`恢复失败，已回滚到恢复前的数据。原始错误：${error instanceof Error ? error.message : String(error)}`);
  } finally {
    await discardRestore(options.stagingDir);
  }
  return { beforeRestoreBackup, rollbackDir };
}
