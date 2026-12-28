import { ZipArchive } from 'archiver';
import assert from 'node:assert/strict';
import { createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { applyRestore, discardRestore, exportFullBackup, prepareRestore } from '../src/main/backup';
import { WorkbenchStore } from '../src/main/database';

const codec = {
  encrypt: (value: string) => Buffer.from(value, 'utf8').toString('base64'),
  decrypt: (value: string) => Buffer.from(value, 'base64').toString('utf8')
};
const assetId = 'a'.repeat(64) + '.txt';

function snapshot(title: string) {
  return {
    db: {
      meta: { today: '2026-12-28' },
      projects: [{ id: 'p1', name: '项目一' }],
      tasks: { must: [{ id: 't1', title, project: 'p1', done: false }], should: [], could: [] },
      inbox: [],
      documents: [{ id: 'd1', title: '附件一', assetId }],
      settings: { deepseekKey: 'sk-test' }
    },
    preferences: { 'jw-settings': '{"theme":"light"}' }
  };
}

function createStore(dataDir: string, title = '原始任务') {
  mkdirSync(join(dataDir, 'attachments'), { recursive: true });
  writeFileSync(join(dataDir, 'attachments', assetId), '附件原文');
  const store = new WorkbenchStore(join(dataDir, 'workbench.sqlite'), codec);
  store.save(snapshot(title));
  return store;
}

async function exportFrom(dataDir: string, store: WorkbenchStore, destination: string, appVersion = '0.2.24') {
  return exportFullBackup({
    dataDir, destination, appVersion,
    backupDatabase: path => store.backup(path)
  });
}

test('restore roundtrip returns database and attachments byte for byte', async () => {
  const root = mkdtempSync(join(tmpdir(), 'zhixu-restore-'));
  try {
    const dataDir = join(root, 'data');
    const store = createStore(dataDir);
    const destination = join(root, 'backup.zhixubak');
    await exportFrom(dataDir, store, destination);
    // 导出后改数据、改附件，恢复应回到导出时刻
    store.save(snapshot('改过的任务'));
    writeFileSync(join(dataDir, 'attachments', assetId), '被改掉的附件');
    writeFileSync(join(dataDir, 'attachments', 'extra.txt'), '多余文件');

    const prepared = await prepareRestore({ dataDir, source: destination, appVersion: '0.2.24' });
    assert.equal(prepared.summary.attachments, 1);
    assert.deepEqual(prepared.summary.warnings, []);
    const result = await applyRestore({
      dataDir,
      stagingDir: prepared.stagingDir,
      backupCurrent: async target => {
        await exportFullBackup({
          dataDir, destination: target, appVersion: '0.2.24',
          backupDatabase: path => store.backup(path), allowInsideDataDir: true
        });
      },
      closeStore: () => store.close()
    });
    assert.equal(existsSync(result.beforeRestoreBackup), true);
    assert.equal(existsSync(join(result.rollbackDir, 'workbench.sqlite')), true);
    assert.equal(readFileSync(join(dataDir, 'attachments', assetId), 'utf8'), '附件原文');
    assert.equal(existsSync(join(dataDir, 'attachments', 'extra.txt')), false);
    const restored = new WorkbenchStore(join(dataDir, 'workbench.sqlite'), codec);
    const loaded = restored.load();
    assert.equal((loaded?.db.tasks.must[0] as unknown as { title: string }).title, '原始任务');
    assert.equal((loaded?.db.settings as { deepseekKey: string }).deepseekKey, 'sk-test');
    restored.close();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

async function rebuildPackage(source: string, destination: string, mutate: (name: string, bytes: Buffer) => Buffer) {
  const unzipper = await import('unzipper');
  const archive = await unzipper.Open.file(source);
  await new Promise<void>((resolvePromise, reject) => {
    const output = createWriteStream(destination);
    const zip = new ZipArchive({ zlib: { level: 9 } });
    output.on('close', resolvePromise);
    output.on('error', reject);
    zip.on('error', reject);
    zip.pipe(output);
    void (async () => {
      for (const file of archive.files) {
        zip.append(mutate(file.path, await file.buffer()), { name: file.path });
      }
      await zip.finalize();
    })().catch(reject);
  });
}

test('tampered package is rejected and current data is untouched', async () => {
  const root = mkdtempSync(join(tmpdir(), 'zhixu-restore-'));
  try {
    const dataDir = join(root, 'data');
    const store = createStore(dataDir);
    const destination = join(root, 'backup.zhixubak');
    await exportFrom(dataDir, store, destination);
    store.close();
    const tampered = join(root, 'tampered.zhixubak');
    await rebuildPackage(destination, tampered, (name, bytes) => {
      if (name !== 'attachments/' + assetId) return bytes;
      const copy = Buffer.from(bytes);
      copy[0] ^= 0xff;
      return copy;
    });
    const before = readFileSync(join(dataDir, 'workbench.sqlite'));
    await assert.rejects(
      prepareRestore({ dataDir, source: tampered, appVersion: '0.2.24' }), /校验失败/);
    assert.deepEqual(readFileSync(join(dataDir, 'workbench.sqlite')), before);
    assert.equal(readFileSync(join(dataDir, 'attachments', assetId), 'utf8'), '附件原文');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('zip-slip entry is rejected', async () => {
  const root = mkdtempSync(join(tmpdir(), 'zhixu-restore-'));
  try {
    const dataDir = join(root, 'data');
    mkdirSync(dataDir, { recursive: true });
    const evil = join(root, 'evil.zhixubak');
    await new Promise<void>((resolvePromise, reject) => {
      const output = createWriteStream(evil);
      const zip = new ZipArchive();
      output.on('close', resolvePromise);
      output.on('error', reject);
      zip.on('error', reject);
      zip.pipe(output);
      zip.append('{}', { name: 'manifest.json' });
      zip.append('pwned', { name: '../evil.txt' });
      void zip.finalize().catch(reject);
    });
    await assert.rejects(
      prepareRestore({ dataDir, source: evil, appVersion: '0.2.24' }), /不安全|不应存在/);
    assert.equal(existsSync(join(root, 'evil.txt')), false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('missing attachment warns but restore can continue', async () => {
  const root = mkdtempSync(join(tmpdir(), 'zhixu-restore-'));
  try {
    const dataDir = join(root, 'data');
    const store = createStore(dataDir);
    rmSync(join(dataDir, 'attachments', assetId));
    const destination = join(root, 'backup.zhixubak');
    await exportFrom(dataDir, store, destination);
    const prepared = await prepareRestore({ dataDir, source: destination, appVersion: '0.2.24' });
    assert.deepEqual(prepared.summary.missingAttachments, [assetId]);
    assert.equal(prepared.summary.warnings.length, 1);
    await applyRestore({
      dataDir,
      stagingDir: prepared.stagingDir,
      backupCurrent: async target => {
        await exportFullBackup({
          dataDir, destination: target, appVersion: '0.2.24',
          backupDatabase: path => store.backup(path), allowInsideDataDir: true
        });
      },
      closeStore: () => store.close()
    });
    const restored = new WorkbenchStore(join(dataDir, 'workbench.sqlite'), codec);
    assert.equal((restored.load()?.db.tasks.must[0] as unknown as { title: string }).title, '原始任务');
    restored.close();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('backup from a newer major version is rejected with upgrade hint', async () => {
  const root = mkdtempSync(join(tmpdir(), 'zhixu-restore-'));
  try {
    const dataDir = join(root, 'data');
    const store = createStore(dataDir);
    const destination = join(root, 'future.zhixubak');
    await exportFrom(dataDir, store, destination, '99.0.0');
    store.close();
    await assert.rejects(
      prepareRestore({ dataDir, source: destination, appVersion: '0.2.24' }), /先升级知序/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('undecryptable settings fall back instead of breaking load', () => {
  const root = mkdtempSync(join(tmpdir(), 'zhixu-restore-'));
  try {
    const dataDir = join(root, 'data');
    const store = createStore(dataDir);
    store.close();
    const crossMachine = new WorkbenchStore(join(dataDir, 'workbench.sqlite'), {
      encrypt: codec.encrypt,
      decrypt: () => { throw new Error('DPAPI 解密失败'); }
    });
    const loaded = crossMachine.load();
    assert.equal(crossMachine.settingsDecryptFailed, true);
    assert.equal(loaded?.db.settings, undefined);
    assert.equal(loaded?.preferences['jw-settings'], undefined);
    assert.equal((loaded?.db.tasks.must[0] as unknown as { title: string }).title, '原始任务');
    crossMachine.close();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('discarding a prepared restore removes staging', async () => {
  const root = mkdtempSync(join(tmpdir(), 'zhixu-restore-'));
  try {
    const dataDir = join(root, 'data');
    const store = createStore(dataDir);
    const destination = join(root, 'backup.zhixubak');
    await exportFrom(dataDir, store, destination);
    store.close();
    const prepared = await prepareRestore({ dataDir, source: destination, appVersion: '0.2.24' });
    assert.equal(existsSync(prepared.stagingDir), true);
    await discardRestore(prepared.stagingDir);
    assert.equal(existsSync(prepared.stagingDir), false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
