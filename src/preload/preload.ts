import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import {
  isChannel,
  isEvent,
  type Channel,
  type IpcEvent,
  type IpcEvents,
  type IpcArgs,
  type IpcResponse,
  type LcaBridge,
  TEST_MODE_ARG,
} from '../shared/ipc';

// Only channels from the shared contract pass; raw ipcRenderer never reaches the renderer.
function invoke<C extends Channel>(channel: C, ...args: IpcArgs<C>): Promise<IpcResponse<C>> {
  if (!isChannel(channel)) {
    return Promise.reject(new Error(`Unknown IPC channel: ${String(channel)}`));
  }
  return ipcRenderer.invoke(channel, ...args) as Promise<IpcResponse<C>>;
}

// Only declared events can be subscribed to; the Electron event object is never passed on.
function on<E extends IpcEvent>(event: E, listener: (payload: IpcEvents[E]) => void): () => void {
  if (!isEvent(event)) throw new Error(`Unknown IPC event: ${String(event)}`);
  const wrapped = (_e: IpcRendererEvent, payload: IpcEvents[E]): void => listener(payload);
  ipcRenderer.on(event, wrapped);
  return () => {
    ipcRenderer.removeListener(event, wrapped);
  };
}

const bridge: LcaBridge = { invoke, on, testMode: process.argv.includes(TEST_MODE_ARG) };

contextBridge.exposeInMainWorld('lca', bridge);
