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

  // 撤销前冲突检测：当前值与 patch.after 不一致说明事后被手动改过/删了。
  function findConflicts(db, patch) {
    return patch.filter(entry => !equal(currentValue(db, entry), entry.after));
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

  async function undoEntry(entry) {
    const conflicts = findConflicts(DB, entry.patch);
    if (conflicts.length) {
      showToast('无法直接撤销：' + conflicts.length + ' 项内容已被后续修改，请在操作日志中处理');
      return false;
    }
    applyPatch(DB, entry.patch, 'undo');
    if (typeof saveProjectNotes === 'function') saveProjectNotes();
    render();
    try {
      await persistWorkbench({ kind: 'status', id: entry.id, status: 'undone' });
      showToast('已撤销：' + entry.summary);
      return true;
    } catch { return false; }
  }

  function showUndoToast(summary, entry) {
    if (!entry) { showToast(summary); return; }
    if (!entry.undoable) { showToast(summary + '（变更过大，已记录但不可撤销）'); return; }
    showToast(summary, { label: '撤销', duration: 8000, onClick: () => { void undoEntry(entry); } });
  }

  const api = { diffDb, applyPatch, findConflicts, makeEntry, clone, MAX_PATCH_BYTES,
    snapshotDb, buildEntry, undoEntry, showUndoToast };
  if (typeof globalThis !== 'undefined') globalThis.ZhixuActionUndo = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
