import { contextBridge, ipcRenderer } from 'electron'

// 暴露安全的API给渲染进程
contextBridge.exposeInMainWorld('electronAPI', {
  // 平台信息
  platform: process.platform,

  // 后端API地址
  apiBaseUrl: 'http://localhost:7860',

  // 文件对话框
  openFile: () => ipcRenderer.invoke('dialog:openFile'),

  // 系统信息
  getAppVersion: () => ipcRenderer.invoke('app:version'),
})

// 类型声明
declare global {
  interface Window {
    electronAPI: {
      platform: string
      apiBaseUrl: string
      openFile: () => Promise<string | null>
      getAppVersion: () => Promise<string>
    }
  }
}
