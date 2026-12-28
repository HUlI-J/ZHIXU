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
}): Promise<FullBackupResult> {
  const destination = assertBackupDestination(options.dataDir, options.destination);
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
