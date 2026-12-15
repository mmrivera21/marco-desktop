// Preload for the Marco Stream window only. Gives /stream a tiny, fixed set of calls (no Node, no file access).
"use strict";
const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("marcoNative", {
  speak: (text) => ipcRenderer.invoke("marco:speak", String(text || "").slice(0, 1200)),
  cancel: () => ipcRenderer.invoke("marco:cancel"),
  win: (action) => ipcRenderer.invoke("marco:win", String(action || "")),
});
