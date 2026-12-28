/* AI 操作撤销：实体级 diff 补丁引擎。
   执行前克隆 DB、执行后自动 diff 出 {collection,id,before,after} 补丁，
   撤销=冲突检测后把实体恢复为 before。纯函数部分可在 Node 测试中直接加载。 */
(function () {
  // 按 id 比较的实体数组集合（顶层键）
  const ENTITY_ARRAYS = [
    'projects', 'inbox', 'sourceItems', 'documents', 'waiting', 'overdue',
    'connectors', 'timeEntries', 'reportSnapshots', 'communicationDrafts',
    'experiments', 'inboxArchive', 'projectArchive', 'taskArchive',
    'recordArchive', 'documentArchive', 'integrationLogs', 'integrationReceipts'
  ];
  // 以键为 id、整存 before/after 的记录集合（嵌套无 id 结构以父实体为单位）
  const RECORDS = ['projectDetails', 'projectNotes'];
  // 明确排除：AI 动作不应改设置，改了也不入日志
  const EXCLUDED = new Set(['settings']);
  const MAX_PATCH_BYTES = 2_000_000;

  const clone = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
  const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);

  function diffEntityArray(collection, before, after, patch) {
    const beforeById = new Map((before || []).map((item, index) => [item.id, { item, index }]));
    const afterById = new Map((after || []).map((item, index) => [item.id, { item, index }]));
    for (const [id, entry] of beforeById) {
      const next = afterById.get(id);
      if (!next) {
        patch.push({ collection, id, before: clone(entry.item), after: null, beforeIndex: entry.index });
      } else if (!equal(entry.item, next.item) || entry.index !== next.index) {
        patch.push({ collection, id, before: clone(entry.item), after: clone(next.item),
          beforeIndex: entry.index, afterIndex: next.index });
      }
    }
    for (const [id, entry] of afterById) {
      if (!beforeById.has(id)) {
        patch.push({ collection, id, before: null, after: clone(entry.item), afterIndex: entry.index,
          ...(before === undefined ? { beforeAbsent: true } : {}) });
      }
    }
  }

  function diffRecord(collection, before, after, patch) {
    const keys = new Set([...Object.keys(before || {}), ...Object.keys(after || {})]);
    for (const id of keys) {
      const b = before ? before[id] : undefined;
      const a = after ? after[id] : undefined;
      if (!equal(b, a)) {
        patch.push({ collection, id, before: b === undefined ? null : clone(b),
          after: a === undefined ? null : clone(a) });
      }
    }
  }

  // 未知顶层键不静默忽略：整值记录，保证结构演进时变更仍可撤销（体积由补丁上限兜底）。
  function diffDb(before, after) {
    const patch = [];
    const keys = new Set([...Object.keys(before || {}), ...Object.keys(after || {})]);
    for (const key of keys) {
      if (EXCLUDED.has(key)) continue;
      const b = before ? before[key] : undefined;
      const a = after ? after[key] : undefined;
      if (key === 'tasks') {
        for (const bucket of ['must', 'should', 'could']) {
          diffEntityArray('tasks.' + bucket, b && b[bucket], a && a[bucket], patch);
        }
      } else if (key === 'taskCalendar') {
        const dates = new Set([...Object.keys(b || {}), ...Object.keys(a || {})]);
        for (const date of dates) {
          diffEntityArray('taskCalendar.' + date, b && b[date], a && a[date], patch);
        }
      } else if (ENTITY_ARRAYS.includes(key) &&
          (b === undefined || Array.isArray(b)) && (a === undefined || Array.isArray(a))) {
        diffEntityArray(key, b, a, patch);
      } else if (RECORDS.includes(key)) {
        diffRecord(key, b, a, patch);
      } else if (!equal(b, a)) {
        patch.push({ collection: key, id: '', before: b === undefined ? null : clone(b),
          after: a === undefined ? null : clone(a) });
      }
    }
    return patch;
  }

  function collectionArray(db, collection, create) {
    if (collection.startsWith('tasks.')) {
      db.tasks = db.tasks || { must: [], should: [], could: [] };
      const bucket = collection.slice('tasks.'.length);
      if (create && !Array.isArray(db.tasks[bucket])) db.tasks[bucket] = [];
      return db.tasks[bucket];
    }
    if (collection.startsWith('taskCalendar.')) {
      db.taskCalendar = db.taskCalendar || {};
      const date = collection.slice('taskCalendar.'.length);
      if (create && !Array.isArray(db.taskCalendar[date])) db.taskCalendar[date] = [];
      return db.taskCalendar[date];
    }
    if (create && !Array.isArray(db[collection])) db[collection] = [];
    return db[collection];
  }

  function currentValue(db, entry) {
    if (RECORDS.includes(entry.collection)) {
      const record = db[entry.collection];
      return record && Object.hasOwn(record, entry.id) ? record[entry.id] : null;
    }
    if (entry.id === '') {
      return Object.hasOwn(db, entry.collection) ? db[entry.collection] : null;
    }
    const array = collectionArray(db, entry.collection, false) || [];
    return array.find(item => item.id === entry.id) || null;
  }

  // 冲突检测：撤销时当前值应等于 patch.after，重做时应等于 patch.before；
  // 不一致说明事后被手动改过/删了，覆盖前必须让用户确认。
  function findConflicts(db, patch, direction = 'undo') {
    const expected = direction === 'redo' ? 'before' : 'after';
    return patch.filter(entry => !equal(currentValue(db, entry), entry[expected]));
  }

  const COLLECTION_LABELS = {
    projects: '项目', inbox: '收件箱', sourceItems: '原文记录', documents: '附件记录',
    projectDetails: '项目详情', projectNotes: '项目备注', waiting: '等待事项',
    overdue: '逾期事项', connectors: '连接器', timeEntries: '计时记录',
    reportSnapshots: '报告快照', communicationDrafts: '沟通草稿', experiments: '实验',
    inboxArchive: '收件箱归档', projectArchive: '项目归档', taskArchive: '任务归档',
    recordArchive: '记录归档', documentArchive: '附件归档',
    integrationLogs: '连接器日志', integrationReceipts: '连接器回执'
  };
  function collectionLabel(collection) {
    if (collection.startsWith('tasks.')) return '任务';
    if (collection.startsWith('taskCalendar.')) return '任务（' + collection.slice(13) + '）';
    return COLLECTION_LABELS[collection] || collection;
  }
  function entityTitle(value) {
    if (!value || typeof value !== 'object') return '';
    return String(value.title || value.name || value.text || '').slice(0, 40);
  }
  // 冲突实体的人话描述：集合 + 标题（取当前/补丁中能拿到的）+ 当前状态
  function describeConflict(db, entry) {
    const current = currentValue(db, entry);
    const title = entityTitle(current) || entityTitle(entry.after) || entityTitle(entry.before);
    const state = current === null ? '已被删除' : '已被后续修改';
    return collectionLabel(entry.collection) + (title ? '「' + title + '」' : '') + state;
  }

  const SOURCE_LABELS = { chat: '对话确认', 'chat-auto': '对话自动同步', capture: '快速捕获', inbox: '收件箱确认' };
  // 日志列表行模型（纯函数，Node 测试覆盖）：状态文案与可执行动作
  function logRowModel(entry) {
    const status = !entry.undoable
      ? { label: '不可撤销', reason: '变更过大，仅记录摘要' }
      : entry.status === 'undone'
        ? { label: '已撤销', reason: entry.undoneAt ? '撤销于 ' + entry.undoneAt : '' }
        : { label: '可撤销', reason: '' };
    return {
      id: entry.id,
      createdAt: entry.createdAt,
      summary: entry.summary,
      sourceLabel: SOURCE_LABELS[entry.source] || entry.source,
      statusLabel: status.label,
      statusReason: status.reason,
      canUndo: Boolean(entry.undoable && entry.status !== 'undone'),
      canRedo: Boolean(entry.undoable && entry.status === 'undone')
    };
  }

  // 把补丁应用到 db（就地修改）：direction='undo' 恢复 before，'redo' 恢复 after。
  function applyPatch(db, patch, direction) {
    const target = direction === 'redo' ? 'after' : 'before';
    const indexKey = direction === 'redo' ? 'afterIndex' : 'beforeIndex';
    const insertions = [];
    for (const entry of patch) {
      const value = entry[target];
      if (RECORDS.includes(entry.collection)) {
        db[entry.collection] = db[entry.collection] || {};
        if (value === null) delete db[entry.collection][entry.id];
        else db[entry.collection][entry.id] = clone(value);
      } else if (entry.id === '') {
        if (value === null) delete db[entry.collection];
        else db[entry.collection] = clone(value);
      } else {
        const array = collectionArray(db, entry.collection, true);
        const at = array.findIndex(item => item.id === entry.id);
        if (value === null) {
          if (at >= 0) array.splice(at, 1);
        } else if (at >= 0) {
          array[at] = clone(value);
          insertions.push({ array, id: entry.id, index: entry[indexKey] });
        } else {
          insertions.push({ array, id: entry.id, index: entry[indexKey], value: clone(value) });
        }
      }
    }
    // 恢复原始顺序：先取出需定位的实体，再按目标下标升序插入。
    const detached = [];
    for (const item of insertions) {
      const at = item.array.findIndex(entity => entity.id === item.id);
      const value = item.value || (at >= 0 ? item.array.splice(at, 1)[0] : null);
      if (value) detached.push({ array: item.array, index: item.index, value });
    }
    detached.sort((x, y) => (x.index ?? 0) - (y.index ?? 0));
    for (const item of detached) {
      const at = Math.min(item.index ?? item.array.length, item.array.length);
      item.array.splice(at, 0, item.value);
    }
    // 执行前不存在的集合，撤销后若已空则删除键，恢复原始结构。
    if (direction === 'undo') {
      for (const entry of patch) {
        if (!entry.beforeAbsent) continue;
        const array = collectionArray(db, entry.collection, false);
        if (array && !array.length) {
          if (entry.collection.startsWith('taskCalendar.')) {
            delete db.taskCalendar[entry.collection.slice('taskCalendar.'.length)];
          } else if (!entry.collection.startsWith('tasks.')) {
            delete db[entry.collection];
          }
        }
      }
    }
    return db;
  }

  function makeEntry({ id, source, summary, raw, before, after }) {
    const patch = diffDb(before, after);
    if (!patch.length) return null;
    const undoable = JSON.stringify(patch).length <= MAX_PATCH_BYTES;
    return {
      id,
      createdAt: new Date().toISOString(),
      source,
      summary: String(summary || '').slice(0, 300),
      raw: String(raw || '').slice(0, 500),
      patch: undoable ? patch : [],
      undoable
    };
  }

  // ---- 前端胶水（依赖全局 DB / persistWorkbench / showToast，Node 测试不调用）----
  function snapshotDb() { return clone(DB); }

  function buildEntry(before, meta) {
    return makeEntry({ id: newRecordId('actionlog'), before, after: DB, ...meta });
  }

  // 已加载的日志条目缓存（列表/卡片撤销共用同一机制）
  const logCache = new Map();
  let pendingConflict = null;

  function syncChatCards(entry, status) {
    if (typeof state === 'undefined' || !Array.isArray(state.chatMessages)) return;
    let changed = false;
    for (const message of state.chatMessages) {
      if (message.actionCard?.actionLogId === entry.id &&
          message.actionCard.status !== status) {
        message.actionCard.status = status;
        changed = true;
      }
    }
    if (changed && typeof saveChatHistory === 'function') saveChatHistory();
  }

  async function applyEntry(entry, direction, { force = false } = {}) {
    if (!entry?.undoable) { showToast('这条操作仅记录摘要，不可' + (direction === 'redo' ? '重做' : '撤销')); return false; }
    const conflicts = findConflicts(DB, entry.patch, direction);
    if (conflicts.length && !force) {
      showConflictModal(entry, direction, conflicts);
      return false;
    }
    applyPatch(DB, entry.patch, direction);
    if (typeof saveProjectNotes === 'function') saveProjectNotes();
    syncChatCards(entry, direction === 'redo' ? 'done' : 'undone');
    entry.status = direction === 'redo' ? 'done' : 'undone';
    render();
    try {
      await persistWorkbench({ kind: 'status', id: entry.id, status: entry.status });
    } catch { return false; }
    const verb = direction === 'redo' ? '已重做' : '已撤销';
    showToast(verb + '：' + entry.summary, {
      label: direction === 'redo' ? '撤销' : '重做', duration: 8000,
      onClick: () => { void applyEntry(entry, direction === 'redo' ? 'undo' : 'redo'); }
    });
    return true;
  }

  async function undoEntry(entry) { return applyEntry(entry, 'undo'); }
  async function redoEntry(entry) { return applyEntry(entry, 'redo'); }

  function showConflictModal(entry, direction, conflicts) {
    pendingConflict = { entry, direction };
    const verb = direction === 'redo' ? '重做' : '撤销';
    const items = conflicts.slice(0, 10).map(item =>
      `<li>${esc(describeConflict(DB, item))}</li>`).join('');
    const more = conflicts.length > 10 ? `<p class="small muted">另有 ${conflicts.length - 10} 项冲突未列出。</p>` : '';
    localModal(verb + '冲突', `
      <p class="small">「${esc(entry.summary)}」涉及的以下内容在执行后被改动过，直接${verb}会覆盖这些后续改动：</p>
      <ul class="small action-log-conflicts">${items}</ul>${more}
      <p class="small muted">选择「强制${verb}」将把这些内容恢复为${direction === 'redo' ? '该操作执行后' : '该操作执行前'}的状态，后续改动会丢失；选择取消则什么都不改。插件与连接器的外部副作用不在撤销范围内。</p>
    `, `<button class="btn" data-action="action-conflict-cancel">取消</button>
        <button class="btn btn-primary" data-action="action-conflict-force">强制${verb}，覆盖后续改动</button>`);
  }

  async function openActionLog() {
    if (!window.zhixuDesktop?.actionLogList) { showToast('操作日志请在安装版或网页版中查看'); return; }
    let entries;
    try { entries = await window.zhixuDesktop.actionLogList(); }
    catch { showToast('操作日志读取失败，请重试'); return; }
    logCache.clear();
    for (const entry of entries) logCache.set(entry.id, entry);
    const rows = entries.map(entry => {
      const row = logRowModel(entry);
      const time = new Date(row.createdAt).toLocaleString('zh-CN',
        { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
      const action = row.canUndo
        ? `<button class="btn btn-sm" data-action="action-log-undo" data-id="${esc(row.id)}">撤销</button>`
        : row.canRedo
          ? `<button class="btn btn-sm" data-action="action-log-redo" data-id="${esc(row.id)}">重做</button>`
          : '';
      return `<div class="action-log-row">
        <div class="action-log-main">
          <div class="action-log-summary">${esc(row.summary)}</div>
          <div class="small muted">${esc(time)} · ${esc(row.sourceLabel)}${entry.raw ? ' · 「' + esc(entry.raw.slice(0, 40)) + '」' : ''}</div>
        </div>
        <span class="chip ${row.canUndo ? 'green' : ''}" title="${esc(row.statusReason)}">${esc(row.statusLabel)}</span>
        ${action}
      </div>`;
    }).join('');
    localModal('AI 操作日志', entries.length ? `
      <p class="small muted">AI 动作（对话确认、自动同步、快速捕获、收件箱确认）的执行记录，保留最近 200 条 / 90 天。可撤销任意一条；若内容已被后续修改，会先弹窗确认。插件与连接器的外部副作用不在撤销范围内。</p>
      <div class="action-log-list">${rows}</div>`
      : '<p class="small muted">暂无记录。AI 动作执行后会出现在这里，可随时撤销。</p>',
    '<button class="btn" data-action="close-modal">关闭</button>', 'action-log-modal');
  }

  async function logEntryById(id) {
    if (logCache.has(id)) return logCache.get(id);
    if (!window.zhixuDesktop?.actionLogList) return null;
    try {
      const entries = await window.zhixuDesktop.actionLogList();
      for (const entry of entries) logCache.set(entry.id, entry);
      return logCache.get(id) || null;
    } catch { return null; }
  }

  // 返回 true 表示已处理该 data-action（features.js 分发）
  function handleAction(action, el) {
    if (action === 'action-log-open') { void openActionLog(); return true; }
    if (action === 'action-log-undo' || action === 'action-log-redo' || action === 'chat-undo' || action === 'chat-redo') {
      const direction = action.endsWith('redo') ? 'redo' : 'undo';
      void (async () => {
        const entry = await logEntryById(el.dataset.id);
        if (!entry) { showToast('这条操作记录已过期清理，不可' + (direction === 'redo' ? '重做' : '撤销')); return; }
        closeModal();
        await applyEntry(entry, direction);
      })();
      return true;
    }
    if (action === 'action-conflict-force') {
      const pending = pendingConflict;
      pendingConflict = null;
      closeModal();
      if (pending) void applyEntry(pending.entry, pending.direction, { force: true });
      return true;
    }
    if (action === 'action-conflict-cancel') {
      pendingConflict = null;
      closeModal();
      return true;
    }
    return false;
  }

  function showUndoToast(summary, entry) {
    if (!entry) { showToast(summary); return; }
    logCache.set(entry.id, { ...entry, status: 'done', undoneAt: null });
    if (!entry.undoable) { showToast(summary + '（变更过大，已记录但不可撤销）'); return; }
    showToast(summary, { label: '撤销', duration: 8000, onClick: () => { void undoEntry(logCache.get(entry.id)); } });
  }

  const api = { diffDb, applyPatch, findConflicts, makeEntry, clone, MAX_PATCH_BYTES,
    describeConflict, logRowModel, SOURCE_LABELS,
    snapshotDb, buildEntry, undoEntry, redoEntry, applyEntry, showUndoToast,
    openActionLog, handleAction };
  if (typeof globalThis !== 'undefined') globalThis.ZhixuActionUndo = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
