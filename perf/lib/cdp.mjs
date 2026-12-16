// 轻量 Chrome DevTools Protocol 客户端：只用 Node 22 内置的 WebSocket/fetch，
// 不引入 playwright/puppeteer，保证性能基线与业务依赖完全解耦。

const DEFAULT_TIMEOUT = 30_000;

export class CdpError extends Error {
  constructor(method, payload) {
    super(`${method} 失败: ${JSON.stringify(payload)}`);
    this.name = "CdpError";
    this.method = method;
    this.payload = payload;
  }
}

export class Cdp {
  #ws;
  #nextId = 0;
  #pending = new Map();
  #listeners = new Map();
  #closed = false;

  constructor(ws) {
    this.#ws = ws;
    ws.addEventListener("message", (event) => this.#onMessage(event));
    ws.addEventListener("close", () => {
      this.#closed = true;
      for (const { reject, timer } of this.#pending.values()) {
        clearTimeout(timer);
        reject(new Error("CDP 连接已关闭"));
      }
      this.#pending.clear();
    });
  }

  static async connect(url, timeout = 15_000) {
    const ws = new WebSocket(url);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        ws.close();
        reject(new Error(`连接 CDP 超时: ${url}`));
      }, timeout);
      ws.addEventListener("open", () => {
        clearTimeout(timer);
        resolve();
      });
      ws.addEventListener("error", () => {
        clearTimeout(timer);
        reject(new Error(`连接 CDP 失败: ${url}`));
      });
    });
    return new Cdp(ws);
  }

  #onMessage(event) {
    let msg;
    try {
      msg = JSON.parse(String(event.data));
    } catch {
      return;
    }
    if (msg.id != null) {
      const slot = this.#pending.get(msg.id);
      if (!slot) return;
      this.#pending.delete(msg.id);
      clearTimeout(slot.timer);
      if (msg.error) slot.reject(new CdpError(slot.method, msg.error));
      else slot.resolve(msg.result);
      return;
    }
    if (!msg.method) return;
    for (const listener of this.#listeners.get(msg.method) || []) {
      try {
        listener(msg.params || {}, msg.sessionId);
      } catch {
        /* 监听器异常不影响协议循环 */
      }
    }
  }

  send(method, params = {}, sessionId, timeout = DEFAULT_TIMEOUT) {
    if (this.#closed) return Promise.reject(new Error("CDP 连接已关闭"));
    const id = ++this.#nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new Error(`${method} 超时 (${timeout}ms)`));
      }, timeout);
      this.#pending.set(id, { resolve, reject, timer, method });
      const payload = { id, method, params };
      if (sessionId) payload.sessionId = sessionId;
      this.#ws.send(JSON.stringify(payload));
    });
  }

  on(method, listener) {
    const set = this.#listeners.get(method) || new Set();
    set.add(listener);
    this.#listeners.set(method, set);
    return () => set.delete(listener);
  }

  waitEvent(method, { sessionId, timeout = DEFAULT_TIMEOUT, predicate } = {}) {
    return new Promise((resolve, reject) => {
      const off = this.on(method, (params, sid) => {
        if (sessionId && sid !== sessionId) return;
        if (predicate && !predicate(params)) return;
        cleanup();
        resolve(params);
      });
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error(`等待事件 ${method} 超时 (${timeout}ms)`));
      }, timeout);
      const cleanup = () => {
        clearTimeout(timer);
        off();
      };
    });
  }

  close() {
    if (this.#closed) return;
    this.#closed = true;
    try {
      this.#ws.close();
    } catch {
      /* 忽略 */
    }
  }
}

export async function fetchJson(url, timeout = 5_000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) throw new Error(`${url} HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}
