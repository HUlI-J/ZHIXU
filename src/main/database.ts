import { DatabaseSync, backup } from 'node:sqlite';
import { snapshotSchema, type ActionLogListItem, type ActionLogOp, type WorkbenchSnapshot } from '../shared/contracts';

export interface ActionLogRow {
  id: string;
  created_at: string;
  source: string;
  summary: string;
  raw: string;
  patch_json: string;
  undoable: number;
  status: string;
  undone_at: string | null;
}

export interface SettingsCodec {
  encrypt(value: string): string;
  decrypt(value: string): string;
}

export class WorkbenchStore {
  private readonly db: DatabaseSync;
  /** 加密设置未能解密（多为跨机恢复）：设置已回退默认，等待界面一次性提示 */
  settingsDecryptFailed = false;

  constructor(path: string, private readonly codec: SettingsCodec) {
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS migrations (
        version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS workbench (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        payload TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, payload TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS tasks (
        task_key TEXT PRIMARY KEY, id TEXT NOT NULL, project_id TEXT,
        scheduled_date TEXT NOT NULL, bucket TEXT NOT NULL,
        title TEXT NOT NULL, done INTEGER NOT NULL, payload TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS action_log (
        id TEXT PRIMARY KEY, created_at TEXT NOT NULL, source TEXT NOT NULL,
        summary TEXT NOT NULL, raw TEXT NOT NULL, patch_json TEXT NOT NULL,
        undoable INTEGER NOT NULL DEFAULT 1,
        status TEXT NOT NULL DEFAULT 'done', undone_at TEXT
      );
      CREATE INDEX IF NOT EXISTS action_log_by_created ON action_log(created_at);
      CREATE INDEX IF NOT EXISTS tasks_by_date ON tasks(scheduled_date, done);
      CREATE INDEX IF NOT EXISTS tasks_by_project ON tasks(project_id);
      CREATE TABLE IF NOT EXISTS inbox (
        id TEXT PRIMARY KEY, title TEXT NOT NULL, payload TEXT NOT NULL
      );
      INSERT OR IGNORE INTO migrations VALUES (1, datetime('now'));
    `);
  }

  load(): WorkbenchSnapshot | null {
    const row = this.db.prepare('SELECT payload FROM workbench WHERE id = 1').get();
    if (!row) return null;
    const saved = JSON.parse(row.payload as string);
    // 设置经系统安全存储加密、与本机绑定；跨机恢复后解不开时回退默认，
    // 不能让整个工作台加载失败，其余数据照常可用。
    if (saved.encryptedSettings) {
      try { saved.db.settings = JSON.parse(this.codec.decrypt(saved.encryptedSettings)); }
      catch { this.settingsDecryptFailed = true; delete saved.db.settings; }
      delete saved.encryptedSettings;
    }
    if (saved.encryptedPreferences) {
      try { saved.preferences['jw-settings'] = this.codec.decrypt(saved.encryptedPreferences); }
      catch { this.settingsDecryptFailed = true; delete saved.preferences['jw-settings']; }
      delete saved.encryptedPreferences;
    }
    return snapshotSchema.parse(saved);
  }

  save(input: unknown, actionLog?: ActionLogOp): void {
    const snapshot = snapshotSchema.parse(input);
    const stored = structuredClone(snapshot) as WorkbenchSnapshot & {
      encryptedSettings?: string;
      encryptedPreferences?: string;
    };
    if (stored.db.settings) {
      stored.encryptedSettings = this.codec.encrypt(JSON.stringify(stored.db.settings));
      delete stored.db.settings;
    }
    if (stored.preferences['jw-settings']) {
      stored.encryptedPreferences = this.codec.encrypt(stored.preferences['jw-settings']);
      delete stored.preferences['jw-settings'];
    }
    const payload = JSON.stringify(stored);
    if (Buffer.byteLength(payload) > 64_000_000) throw new Error('工作数据超过 64 MB，保存已取消；请先导出整理附件记录');

    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare(`
        INSERT INTO workbench VALUES (1, ?, ?)
        ON CONFLICT(id) DO UPDATE SET payload = excluded.payload, updated_at = excluded.updated_at
      `).run(payload, new Date().toISOString());
      this.db.exec('DELETE FROM projects; DELETE FROM tasks; DELETE FROM inbox;');
      const project = this.db.prepare('INSERT INTO projects VALUES (?, ?, ?)');
      for (const p of snapshot.db.projects) {
        project.run(p.id, String(p.name || ''), JSON.stringify(p));
      }
      const task = this.db.prepare('INSERT INTO tasks VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
      const addTask = (t: { id: string; [key: string]: unknown }, date: string, bucket: string) => {
        task.run(
          `${date}:${bucket}:${t.id}`, t.id, typeof t.project === 'string' ? t.project : null,
          date, bucket, String(t.title || ''), t.done ? 1 : 0, JSON.stringify(t)
        );
      };
      for (const bucket of ['must', 'should', 'could'] as const) {
        for (const t of snapshot.db.tasks[bucket]) addTask(t, snapshot.db.meta.today, bucket);
      }
      for (const [date, tasks] of Object.entries(snapshot.db.taskCalendar || {})) {
        if (date !== snapshot.db.meta.today) {
          for (const t of tasks) addTask(t, date, 'calendar');
        }
      }
      const inbox = this.db.prepare('INSERT INTO inbox VALUES (?, ?, ?)');
      for (const item of snapshot.db.inbox) {
        inbox.run(item.id, String(item.title || ''), JSON.stringify(item));
      }
      // 操作日志与快照同事务：保存失败则日志不落，日志失败则整次保存回滚。
      if (actionLog?.kind === 'append') {
        const entry = actionLog.entry;
        this.db.prepare(`INSERT INTO action_log
          (id, created_at, source, summary, raw, patch_json, undoable, status)
          VALUES (?, ?, ?, ?, ?, ?, ?, 'done')`)
          .run(entry.id, entry.createdAt, entry.source, entry.summary, entry.raw,
            JSON.stringify(entry.patch), entry.undoable ? 1 : 0);
        this.pruneActionLog();
      } else if (actionLog?.kind === 'status') {
        this.db.prepare('UPDATE action_log SET status = ?, undone_at = ? WHERE id = ?')
          .run(actionLog.status,
            actionLog.status === 'undone' ? new Date().toISOString() : null, actionLog.id);
      }
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  /** 保留最近 200 条且不超过 90 天；超出时已撤销的优先删。须在事务内调用。 */
  private pruneActionLog(now = new Date()): void {
    const cutoff = new Date(now.getTime() - 90 * 24 * 3600 * 1000).toISOString();
    this.db.prepare('DELETE FROM action_log WHERE created_at < ?').run(cutoff);
    this.db.prepare(`DELETE FROM action_log WHERE id IN (
      SELECT id FROM action_log ORDER BY (status = 'undone') DESC, created_at ASC
      LIMIT MAX(0, (SELECT COUNT(*) FROM action_log) - 200))`).run();
  }

  listActionLog(limit = 200): ActionLogRow[] {
    return this.db.prepare(
      'SELECT * FROM action_log ORDER BY created_at DESC LIMIT ?').all(limit) as unknown as ActionLogRow[];
  }

  /** 操作日志列表（倒序）：补丁一并返回，前端据此撤销任意一条/重做 */
  listActionLogEntries(limit = 200): ActionLogListItem[] {
    return this.listActionLog(limit).map(row => ({
      id: row.id,
      createdAt: row.created_at,
      source: row.source as ActionLogListItem['source'],
      summary: row.summary,
      raw: row.raw,
      patch: JSON.parse(row.patch_json),
      undoable: row.undoable !== 0,
      status: row.status === 'undone' ? 'undone' : 'done',
      undoneAt: row.undone_at
    }));
  }

  close(): void {
    this.db.close();
  }

  async backup(path: string): Promise<void> {
    await backup(this.db, path);
  }
}
