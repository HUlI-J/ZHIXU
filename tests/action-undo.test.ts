import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import '../prototype/action-undo.js';
import { WorkbenchStore, type SettingsCodec } from '../src/main/database';
import type { ActionLogEntry, WorkbenchSnapshot } from '../src/shared/contracts';

declare const ZhixuActionUndo: {
  diffDb(before: any, after: any): any[];
  applyPatch(db: any, patch: any[], direction: 'undo' | 'redo'): any;
  findConflicts(db: any, patch: any[]): any[];
  makeEntry(input: any): any;
  clone(value: any): any;
};

const codec: SettingsCodec = {
  encrypt: value => Buffer.from(value).toString('base64'),
  decrypt: value => Buffer.from(value, 'base64').toString()
};

function fixtureDb(): any {
  return {
    meta: { today: '2026-12-28' },
    settings: { assistantName: '知序', deepseekKey: 'secret' },
    projects: [{ id: 'p1', name: '星火项目', progress: 40, risks: 1 }],
    tasks: {
      must: [{ id: 't1', title: '整理联调问题', project: 'p1', done: false, priority: 'P1' }],
      should: [{ id: 't2', title: '写周报', project: null, done: false, priority: 'P2' }],
      could: []
    },
    taskCalendar: { '2026-12-29': [{ id: 't3', title: '明日任务', project: 'p1', done: false }] },
    inbox: [{ id: 'i1', title: '待确认', raw: '原文' }],
    sourceItems: [],
    projectDetails: { p1: { milestones: [{ id: 'm1', status: 'open' }],
      risks: [{ id: 'r1', title: '测试库延迟', level: '中', status: 'open' }], activity: [] } },
    projectNotes: { p1: [{ id: 'n1', text: '旧备注' }] }
  };
}

function roundTrip(mutate: (db: any) => void) {
  const before = fixtureDb();
  const db = ZhixuActionUndo.clone(before);
  mutate(db);
  const patch = ZhixuActionUndo.diffDb(before, db);
  assert.ok(patch.length > 0, '应产生补丁');
  assert.deepEqual(ZhixuActionUndo.findConflicts(db, patch), []);
  ZhixuActionUndo.applyPatch(db, patch, 'undo');
  assert.deepEqual(db, before);
  ZhixuActionUndo.applyPatch(db, patch, 'redo');
  assert.deepEqual(ZhixuActionUndo.findConflicts(db, patch), []);
  return patch;
}

test('diff/apply 往返：新建、修改、删除、嵌套整存、顺序恢复', () => {
  roundTrip(db => { db.inbox.unshift({ id: 'i2', title: '新收件' }); });
  roundTrip(db => { db.projects[0].progress = 80; });
  roundTrip(db => { db.inbox = []; });
  roundTrip(db => { db.projectDetails.p1.risks.push({ id: 'r2', title: '新风险' }); });
  roundTrip(db => { db.tasks.must.reverse(); db.tasks.should.push(db.tasks.must.pop()); });
  assert.deepEqual(ZhixuActionUndo.diffDb(fixtureDb(), fixtureDb()), []);
});

test('settings 变更不入补丁，未知顶层键整值记录', () => {
  const before = fixtureDb();
  const db = ZhixuActionUndo.clone(before);
  db.settings.deepseekKey = 'changed';
  assert.deepEqual(ZhixuActionUndo.diffDb(before, db), []);
  db.futureField = { nested: [1, 2] };
  const patch = ZhixuActionUndo.diffDb(before, db);
  assert.equal(patch.length, 1);
  ZhixuActionUndo.applyPatch(db, patch, 'undo');
  assert.equal('futureField' in db, false);
});

test('六类聊天动作模拟执行后撤销复原（含附带写入）', () => {
  // task：建任务 + sourceItems 原文 + 项目备注
  roundTrip(db => {
    db.sourceItems.push({ id: 's1', raw: '建个任务' });
    db.tasks.must.push({ id: 't9', title: '新任务', project: 'p1', sourceId: 's1' });
    db.projectNotes.p1.unshift({ id: 'n2', text: '自动备注' });
  });
  // progress：改项目进度
  roundTrip(db => { db.projects[0].progress = 62; });
  // risk：登记风险 + 项目风险计数
  roundTrip(db => {
    db.projectDetails.p1.risks.push({ id: 'r9', title: '新风险', level: '高', status: 'open' });
    db.projects[0].risks = 2;
  });
  // capture：进收件箱
  roundTrip(db => { db.inbox.unshift({ id: 'i9', title: '捕获', raw: '原文' }); });
  // project：建项目
  roundTrip(db => { db.projects.push({ id: 'p9', name: '新项目', progress: 0 }); });
  // work_update：任务状态+备注、里程碑、进度联动、activity
  roundTrip(db => {
    db.tasks.must[0].done = true;
    db.tasks.must[0].notes = [{ text: '已完成' }];
    db.projectDetails.p1.milestones[0].status = 'done';
    db.projectDetails.p1.activity.unshift({ text: '同步' });
    db.projects[0].progress = 55;
    db.projectNotes.p1.unshift({ id: 'n3', text: '同步备注' });
  });
});

test('快速捕获与收件箱确认模拟撤销复原', () => {
  roundTrip(db => {
    db.sourceItems.push({ id: 's2', raw: '快速记录' });
    db.taskCalendar['2026-12-30'] = [{ id: 't10', title: '捕获任务', sourceId: 's2' }];
  });
  roundTrip(db => {
    db.sourceItems.push({ id: 's3', raw: '原文' });
    db.tasks.should.push({ id: 't11', title: '收件箱任务', sourceId: 's3' });
    db.inboxArchive = [{ id: 'i1', title: '待确认', confirmedTask: 't11' }];
    db.inbox = [];
  });
});

test('冲突检测：事后手动修改同一实体被拦，无关修改不拦', () => {
  const before = fixtureDb();
  const db = ZhixuActionUndo.clone(before);
  db.projects[0].progress = 80;
  const patch = ZhixuActionUndo.diffDb(before, db);
  db.tasks.should[0].title = '手动改的周报';
  assert.deepEqual(ZhixuActionUndo.findConflicts(db, patch), []);
  db.projects[0].progress = 90;
  assert.equal(ZhixuActionUndo.findConflicts(db, patch).length, 1);
  delete db.projects[0].progress;
  assert.equal(ZhixuActionUndo.findConflicts(db, patch).length, 1);
});

function snapshot(): WorkbenchSnapshot {
  return {
    db: { meta: { today: '2026-12-28' }, projects: [{ id: 'p1', name: '星火' }],
      tasks: { must: [], should: [], could: [] }, inbox: [] },
    preferences: {}
  };
}

function entry(id: string, createdAt = new Date().toISOString()): ActionLogEntry {
  return { id, createdAt, source: 'chat', summary: '测试动作', raw: '原文',
    patch: [{ collection: 'projects', id: 'p1', before: null, after: { id: 'p1' } }],
    undoable: true };
}

function withStore(run: (store: WorkbenchStore) => void) {
  const directory = mkdtempSync(join(tmpdir(), 'zhixu-action-log-test-'));
  const store = new WorkbenchStore(join(directory, 'test.sqlite'), codec);
  try { run(store); }
  finally { store.close(); rmSync(directory, { recursive: true, force: true }); }
}

test('操作日志与快照同事务：写入、状态更新、失败整单回滚', () => {
  withStore(store => {
    store.save(snapshot(), { kind: 'append', entry: entry('log-1') });
    assert.equal(store.listActionLog().length, 1);
    assert.equal(store.listActionLog()[0].status, 'done');
    store.save(snapshot(), { kind: 'status', id: 'log-1', status: 'undone' });
    assert.equal(store.listActionLog()[0].status, 'undone');
    assert.ok(store.listActionLog()[0].undone_at);
    // 重复 id 触发主键冲突：快照与日志一起回滚，旧数据保留
    const changed = snapshot();
    changed.db.projects = [{ id: 'p2', name: '不应落盘' }];
    assert.throws(() => store.save(changed, { kind: 'append', entry: entry('log-1') }));
    assert.deepEqual(store.load()!.db.projects, [{ id: 'p1', name: '星火' }]);
    assert.equal(store.listActionLog().length, 1);
  });
});

test('保留清理：超过 90 天删除，总量上限 200 条', () => {
  withStore(store => {
    const old = new Date(Date.now() - 100 * 24 * 3600 * 1000).toISOString();
    store.save(snapshot(), { kind: 'append', entry: entry('log-old', old) });
    store.save(snapshot(), { kind: 'append', entry: entry('log-new') });
    assert.deepEqual(store.listActionLog().map(row => row.id), ['log-new']);
    for (let i = 0; i < 205; i++) {
      store.save(snapshot(), { kind: 'append', entry: entry('log-' + i) });
    }
    assert.equal(store.listActionLog(300).length, 200);
  });
});
