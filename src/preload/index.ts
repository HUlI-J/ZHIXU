import { contextBridge, ipcRenderer } from 'electron';
import type { DesktopAPI } from '../shared/contracts';

const api: DesktopAPI = {
  load: () => ipcRenderer.invoke('workbench:load'),
  save: (snapshot, actionLog) => ipcRenderer.invoke('workbench:save', snapshot, actionLog),
  revision: () => ipcRenderer.invoke('workbench:revision'),
  reload: () => ipcRenderer.invoke('workbench:reload'),
  updates: payload => ipcRenderer.invoke('workbench:updates', payload),
  onUpdate: listener => {
    const handler = (_event: Electron.IpcRendererEvent, status: Parameters<typeof listener>[0]) => listener(status);
    ipcRenderer.on('workbench:update-status', handler);
    return () => ipcRenderer.removeListener('workbench:update-status', handler);
  },
  remoteAccess: payload => ipcRenderer.invoke('workbench:remote-access', payload),
  dataLocation: payload => ipcRenderer.invoke('workbench:data-location', payload),
  openExternal: url => ipcRenderer.invoke('workbench:open-external', url),
  polish: payload => ipcRenderer.invoke('workbench:polish', payload),
  captureTask: payload => ipcRenderer.invoke('workbench:capture-task', payload),
  chat: (payload, requestId) => ipcRenderer.invoke('workbench:chat', payload, requestId),
  summarizeChat: (payload, requestId) => ipcRenderer.invoke('workbench:chat-summary', payload, requestId),
  cancelChat: requestId => ipcRenderer.invoke('workbench:chat-cancel', requestId),
  providerModels: payload => ipcRenderer.invoke('workbench:provider-models', payload),
  providerDiagnose: payload => ipcRenderer.invoke('workbench:provider-diagnose', payload),
  integration: payload => ipcRenderer.invoke('workbench:integration', payload),
  exportFile: payload => ipcRenderer.invoke('workbench:export', payload),
  backup: () => ipcRenderer.invoke('workbench:backup'),
  actionLogList: () => ipcRenderer.invoke('workbench:action-log-list'),
  restoreInspect: () => ipcRenderer.invoke('workbench:restore-inspect'),
  restoreApply: () => ipcRenderer.invoke('workbench:restore-apply'),
  restoreCancel: () => ipcRenderer.invoke('workbench:restore-cancel'),
  importDocument: payload => ipcRenderer.invoke('workbench:document-import', payload),
  reparseDocument: payload => ipcRenderer.invoke('workbench:document-reparse', payload),
  analyzeDocument: payload => ipcRenderer.invoke('workbench:document-analyze', payload),
  exportOriginal: payload => ipcRenderer.invoke('workbench:document-original', payload),
  workspace: payload => ipcRenderer.invoke('workbench:workspace', payload),
  plugins: payload => ipcRenderer.invoke('workbench:plugins', payload),
  onWorkspaceEvent: listener => {
    const handler = (_event: Electron.IpcRendererEvent, event: Parameters<typeof listener>[0]) => listener(event);
    ipcRenderer.on('workbench:workspace-event', handler);
    return () => ipcRenderer.removeListener('workbench:workspace-event', handler);
  }
};

contextBridge.exposeInMainWorld('zhixuDesktop', api);
// Legacy integrations may still use the original bridge name.
contextBridge.exposeInMainWorld('xiaoyuDesktop', api);
