/// <reference lib="dom" />
import { ChangeEntry, ChangelogPayload, PluginToUIMessage, UIToPluginMessage } from './types';

// ─── Mini JSX ─────────────────────────────────────────────────────────────────

type VNode = HTMLElement | Text;
type Props = Record<string, unknown>;

function h(tag: string, props: Props | null, ...children: (VNode | string | null | undefined)[]): HTMLElement {
  const el = document.createElement(tag);
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (k === 'className') el.className = v as string;
      else if (k === 'style') Object.assign(el.style, v);
      else if (k.startsWith('on') && typeof v === 'function') {
        el.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
      } else if (v !== false && v != null) {
        el.setAttribute(k, String(v));
      }
    }
  }
  for (const child of children.flat()) {
    if (child == null) continue;
    el.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  return el;
}

// ─── Logger ───────────────────────────────────────────────────────────────────

interface LogEntry {
  level: 'info' | 'warn' | 'error';
  msg: string;
  ts: number;
}

const logs: LogEntry[] = [];
let logsVisible = false;

function log(level: LogEntry['level'], msg: string) {
  logs.unshift({ level, msg, ts: Date.now() });
  if (logs.length > 50) logs.pop();
  if (logsVisible) renderLogPanel();
}

function renderLogPanel() {
  const panel = document.getElementById('log-panel');
  if (!panel) return;
  panel.innerHTML = '';
  for (const e of logs) {
    const color = e.level === 'error' ? '#EF4444' : e.level === 'warn' ? '#F59E0B' : '#9CA3AF';
    const time = new Date(e.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    const row = document.createElement('div');
    row.style.cssText = `color:${color};font-size:10px;padding:2px 0;border-bottom:1px solid #1F2937;word-break:break-all;`;
    row.textContent = `[${time}] ${e.msg}`;
    panel.appendChild(row);
  }
}

// ─── State ────────────────────────────────────────────────────────────────────

interface AppState {
  tracking: boolean;
  frameName: string;
  startTime: number | null;
  changes: Map<string, ChangeEntry>;
  beforeScreenshot: string | null;
  afterScreenshot: string | null;
  screenshotDimensions: { width: number; height: number } | null;
  mcpStatus: 'disconnected' | 'connected' | 'error';
  mcpUrl: string;
}

const state: AppState = {
  tracking: false,
  frameName: '',
  startTime: null,
  changes: new Map(),
  beforeScreenshot: null,
  afterScreenshot: null,
  screenshotDimensions: null,
  mcpStatus: 'disconnected',
  mcpUrl: 'ws://localhost:9501',
};

// ─── Communication helpers ────────────────────────────────────────────────────

function sendToPlugin(msg: UIToPluginMessage) {
  parent.postMessage({ pluginMessage: msg }, '*');
}

// ─── WebSocket connection to MCP server ───────────────────────────────────────

let ws: WebSocket | null = null;
let wsReconnectTimer: ReturnType<typeof setTimeout> | null = null;

function connectWebSocket() {
  if (ws && (ws.readyState === WebSocket.CONNECTING || ws.readyState === WebSocket.OPEN)) return;

  log('info', `Connecting to MCP server at ${state.mcpUrl}`);
  try {
    ws = new WebSocket(state.mcpUrl);
  } catch (err) {
    log('error', `WebSocket constructor threw: ${err}`);
    scheduleReconnect();
    return;
  }

  ws.onopen = () => {
    log('info', 'MCP server connected');
    state.mcpStatus = 'connected';
    if (wsReconnectTimer) { clearTimeout(wsReconnectTimer); wsReconnectTimer = null; }
    render();
  };

  ws.onmessage = (event) => {
    try {
      const msg = JSON.parse(event.data);
      if (msg.type === 'cleared') {
        state.changes.clear();
        state.beforeScreenshot = null;
        state.afterScreenshot = null;
        log('info', 'MCP server cleared the changelog');
        render();
      }
    } catch { /* ignore */ }
  };

  ws.onclose = () => {
    log('warn', 'MCP server disconnected');
    state.mcpStatus = 'disconnected';
    ws = null;
    render();
    scheduleReconnect();
  };

  ws.onerror = () => {
    state.mcpStatus = 'error';
    // onclose will fire after onerror, reconnect handled there
  };
}

function scheduleReconnect() {
  if (wsReconnectTimer) return;
  wsReconnectTimer = setTimeout(() => {
    wsReconnectTimer = null;
    connectWebSocket();
  }, 4000);
}

function sendToMcp(payload: unknown) {
  if (!ws || ws.readyState !== WebSocket.OPEN) {
    log('error', 'Cannot send — MCP server not connected');
    return false;
  }
  ws.send(JSON.stringify({ type: 'changelog', payload }));
  return true;
}

// Connect on load
connectWebSocket();

// ─── Formatters ───────────────────────────────────────────────────────────────

function formatTimeSince(ts: number): string {
  const d = new Date(ts);
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function formatPropValue(val: unknown): string {
  if (val === null || val === undefined) return 'none';
  if (typeof val === 'number') return val % 1 === 0 ? String(val) : val.toFixed(2);
  if (typeof val === 'string') return val.length > 30 ? val.slice(0, 28) + '…' : val;
  return JSON.stringify(val);
}

function buildJsonChangelog(): ChangelogPayload {
  const changes = Array.from(state.changes.values()).map(c => {
    const base = {
      action: c.action,
      node_id: c.nodeId,
      node_name: c.nodeName,
      node_type: c.nodeType,
      path: c.path,
    };
    if (c.action === 'MODIFY' && c.properties) {
      return { ...base, properties: c.properties };
    }
    if (c.action === 'CREATE' && c.properties) {
      return { ...base, properties: c.properties };
    }
    return base;
  });

  const payload: ChangelogPayload = {
    timestamp: new Date().toISOString(),
    source_frame: state.frameName,
    screenshots: {
      frame_dimensions: state.screenshotDimensions ?? undefined,
    },
    changes,
  };

  if (state.beforeScreenshot) {
    payload.screenshots.before = `data:image/png;base64,${state.beforeScreenshot}`;
  }
  if (state.afterScreenshot) {
    payload.screenshots.after = `data:image/png;base64,${state.afterScreenshot}`;
  }

  return payload;
}

function buildTextChangelog(): string {
  const lines = [`CHANGES (${state.frameName}):`];
  for (const c of state.changes.values()) {
    if (c.action === 'MODIFY' && c.properties) {
      const props = Object.entries(c.properties)
        .map(([k, v]) => {
          if (v && typeof v === 'object' && 'from' in v) {
            return `${k} ${formatPropValue((v as {from:unknown}).from)}→${formatPropValue((v as {to:unknown}).to)}`;
          }
          return `${k} ${formatPropValue(v)}`;
        })
        .join(', ');
      lines.push(`• MODIFY "${c.nodeName}" (${c.nodeId}): ${props}`);
    } else if (c.action === 'DELETE') {
      lines.push(`• DELETE "${c.nodeName}" (${c.nodeId})`);
    } else if (c.action === 'CREATE' && c.properties) {
      const props = Object.entries(c.properties)
        .map(([k, v]) => `${k}=${formatPropValue(v)}`)
        .join(', ');
      lines.push(`• CREATE "${c.nodeName}" (${c.nodeType}): ${props}`);
    }
  }
  return lines.join('\n');
}

function copyToClipboard(text: string, btn: HTMLButtonElement) {
  log('info', `copyToClipboard: ${text.length} chars`);
  // navigator.clipboard is unavailable in Figma plugin iframes (non-secure context)
  // Use execCommand fallback instead
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  textarea.style.top = '0';
  textarea.style.left = '0';
  document.body.appendChild(textarea);
  textarea.focus();
  textarea.select();
  let success = false;
  try {
    success = document.execCommand('copy');
    log('info', `execCommand copy result: ${success}`);
  } catch (err) {
    log('error', `execCommand copy threw: ${err}`);
  }
  document.body.removeChild(textarea);

  const original = btn.textContent;
  btn.textContent = success ? 'Copied!' : 'Failed!';
  btn.disabled = true;
  setTimeout(() => {
    btn.textContent = original;
    btn.disabled = false;
  }, 1500);
}

function waitForAfterScreenshot(timeoutMs = 8000): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Screenshot timeout')), timeoutMs);
    const prevHandler = window.onmessage;
    window.onmessage = (event: MessageEvent) => {
      // Still process normal messages
      if (prevHandler) (prevHandler as (e: MessageEvent) => void)(event);
      const msg = event.data?.pluginMessage as PluginToUIMessage | undefined;
      if (msg?.type === 'screenshot-captured' && msg.which === 'after') {
        clearTimeout(timer);
        window.onmessage = prevHandler;
        resolve();
      }
    };
  });
}

async function sendToClaudeCode(btn: HTMLButtonElement) {
  log('info', 'Capturing after screenshot before sending...');
  btn.disabled = true;
  btn.textContent = 'Capturing…';

  const screenshotPromise = waitForAfterScreenshot();
  sendToPlugin({ type: 'capture-after-screenshot' });
  try {
    await screenshotPromise;
    log('info', 'Screenshot ready');
  } catch (err) {
    log('warn', `Screenshot timed out (${err}), sending without after screenshot`);
  }

  const payload = buildJsonChangelog();
  log('info', `Sending to MCP: ${payload.changes.length} changes`);
  const ok = sendToMcp(payload);

  btn.textContent = ok ? 'Sent!' : 'Failed!';
  setTimeout(() => {
    btn.textContent = 'Send to Claude';
    btn.disabled = false;
  }, 1500);
}

// ─── Action icon map ──────────────────────────────────────────────────────────
const ACTION_ICON: Record<string, string> = {
  MODIFY: '↕',
  CREATE: '✚',
  DELETE: '✕',
};
const ACTION_COLOR: Record<string, string> = {
  MODIFY: '#F59E0B',
  CREATE: '#10B981',
  DELETE: '#EF4444',
};

// ─── Render ───────────────────────────────────────────────────────────────────

function render() {
  const root = document.getElementById('app')!;
  root.innerHTML = '';
  root.appendChild(buildUI());
}

function buildUI(): HTMLElement {
  const changeCount = state.changes.size;

  // Header
  const logToggleBtn = h('button', {
    className: 'btn btn-secondary',
    style: { fontSize: '10px', padding: '2px 7px' },
    onClick: () => {
      logsVisible = !logsVisible;
      render();
    },
  }, logsVisible ? 'Hide Log' : 'Log') as HTMLButtonElement;

  const header = h('div', { className: 'header' },
    h('span', { className: 'header-title' }, 'Change Logger for AI'),
    logToggleBtn,
  );

  // Status bar
  const statusDot = h('span', {
    className: 'dot',
    style: { background: state.tracking ? '#10B981' : '#6B7280' },
  });
  const statusText = state.tracking
    ? `Active (${changeCount} change${changeCount !== 1 ? 's' : ''})`
    : 'Idle';
  const statusLine = h('div', { className: 'status-bar' },
    statusDot,
    h('span', { className: 'status-text' }, statusText),
    state.tracking && state.frameName
      ? h('span', { className: 'frame-name' }, state.frameName)
      : null,
  );

  if (state.tracking && state.startTime) {
    statusLine.appendChild(h('span', { className: 'since-time' }, `Since ${formatTimeSince(state.startTime)}`));
  }

  // Buttons
  const startBtn = h('button', {
    className: 'btn btn-primary',
    onClick: () => { sendToPlugin({ type: 'start-tracking' }); },
  }, state.tracking ? 'Restart Tracking' : 'Start Tracking') as HTMLButtonElement;

  const resetBtn = h('button', {
    className: 'btn btn-secondary',
    onClick: () => { sendToPlugin({ type: 'reset' }); },
  }, 'Reset') as HTMLButtonElement;

  const controls = h('div', { className: 'controls' }, startBtn, resetBtn);

  // Screenshots section
  const screenshotSection = buildScreenshotSection();

  // Changes list
  const changesSection = buildChangesSection();

  // Bottom actions
  const copyJsonBtn = h('button', {
    className: 'btn btn-action',
    onClick: async function(this: HTMLButtonElement) {
      const btn = this as HTMLButtonElement;
      btn.disabled = true;
      btn.textContent = 'Capturing…';
      const screenshotPromise = waitForAfterScreenshot();
      sendToPlugin({ type: 'capture-after-screenshot' });
      try { await screenshotPromise; } catch { /* proceed without */ }
      const json = JSON.stringify(buildJsonChangelog(), null, 2);
      copyToClipboard(json, btn);
    },
  }, 'Copy JSON for AI') as HTMLButtonElement;

  const copyTextBtn = h('button', {
    className: 'btn btn-action',
    onClick: function(this: HTMLButtonElement) {
      copyToClipboard(buildTextChangelog(), this as HTMLButtonElement);
    },
  }, 'Copy Text') as HTMLButtonElement;

  const isConnected = state.mcpStatus === 'connected';

  const mcpDot = h('span', {
    className: 'dot',
    style: {
      background: isConnected ? '#10B981'
                : state.mcpStatus === 'error' ? '#EF4444'
                : '#6B7280',
    },
  });

  const mcpLabel = h('span', { className: 'bridge-label' },
    isConnected ? 'Claude Code connected'
    : state.mcpStatus === 'error' ? 'MCP error'
    : 'Waiting for Claude Code…'
  );

  const sendBtn = h('button', {
    className: 'btn btn-primary',
    style: { opacity: isConnected ? '1' : '0.4', flex: '1' },
    onClick: async function(this: HTMLButtonElement) {
      if (isConnected) await sendToClaudeCode(this as HTMLButtonElement);
    },
  }, 'Send to Claude') as HTMLButtonElement;

  const mcpRow = h('div', { className: 'bridge-row' }, mcpDot, mcpLabel);

  const LAUNCH_CMD = `cd "PLUGIN_DIR_PLACEHOLDER" && npm run mcp`;
  const launchHint = !isConnected
    ? h('div', { className: 'bridge-hint' },
        h('span', { className: 'bridge-hint-label' }, 'Run this in a terminal to start the MCP server:'),
        h('div', { className: 'bridge-cmd-row' },
          h('code', { className: 'bridge-cmd' }, LAUNCH_CMD),
          h('button', {
            className: 'btn btn-secondary',
            style: { fontSize: '10px', padding: '2px 8px', flexShrink: '0' },
            onClick: function(this: HTMLButtonElement) {
              copyToClipboard(LAUNCH_CMD, this as HTMLButtonElement);
            },
          }, 'Copy'),
        ),
      )
    : null;

  const bottomSection = h('div', { className: 'bottom-section' },
    mcpRow,
    launchHint,
    h('div', { className: 'copy-row', style: { marginTop: '8px' } }, sendBtn, copyTextBtn),
  );

  const logPanel = logsVisible
    ? h('div', {
        id: 'log-panel',
        style: {
          background: '#0D1117', padding: '8px 12px', maxHeight: '160px',
          overflowY: 'auto', borderBottom: '1px solid #374151',
        },
      })
    : null;

  // Populate log panel after it's in the DOM
  if (logPanel) setTimeout(() => renderLogPanel(), 0);

  return h('div', { className: 'container' },
    header,
    logPanel,
    h('div', { className: 'section' }, statusLine, controls),
    screenshotSection,
    changesSection,
    bottomSection,
  );
}

function buildScreenshotSection(): HTMLElement {
  const recaptureBtn = h('button', {
    className: 'btn btn-secondary',
    style: { fontSize: '11px', padding: '4px 8px' },
    onClick: () => sendToPlugin({ type: 'capture-after-screenshot' }),
  }, 'Recapture After') as HTMLButtonElement;

  const thumbStyle = {
    width: '120px', height: '72px', objectFit: 'cover',
    borderRadius: '4px', border: '1px solid #374151', background: '#1F2937',
  };

  const beforeThumb = state.beforeScreenshot
    ? h('img', { src: `data:image/png;base64,${state.beforeScreenshot}`, style: { ...thumbStyle, display: 'block' }, alt: 'Before' })
    : h('div', { className: 'thumb-placeholder' }, 'Before');

  const afterThumb = state.afterScreenshot
    ? h('img', { src: `data:image/png;base64,${state.afterScreenshot}`, style: { ...thumbStyle, display: 'block' }, alt: 'After' })
    : h('div', { className: 'thumb-placeholder' }, 'After');

  return h('div', { className: 'section screenshot-section' },
    h('div', { className: 'section-title' }, 'Screenshots'),
    h('div', { className: 'thumb-row' },
      h('div', { className: 'thumb-col' },
        h('div', { className: 'thumb-label' }, 'Before'),
        beforeThumb,
      ),
      h('div', { className: 'thumb-col' },
        h('div', { className: 'thumb-label' }, 'After'),
        afterThumb,
      ),
    ),
    recaptureBtn,
  );
}

function buildChangesSection(): HTMLElement {
  const items: HTMLElement[] = [];

  if (state.changes.size === 0) {
    items.push(h('div', { className: 'empty-state' },
      state.tracking ? 'No changes yet. Edit something in Figma.' : 'Click "Start Tracking" to begin.',
    ));
  } else {
    for (const change of state.changes.values()) {
      const icon = ACTION_ICON[change.action] ?? '?';
      const color = ACTION_COLOR[change.action] ?? '#9CA3AF';

      const propLines: HTMLElement[] = [];
      if (change.action === 'MODIFY' && change.properties) {
        for (const [key, val] of Object.entries(change.properties)) {
          let text = '';
          if (val && typeof val === 'object' && 'from' in val) {
            text = `${key}: ${formatPropValue((val as {from:unknown}).from)} → ${formatPropValue((val as {to:unknown}).to)}`;
          } else {
            text = `${key}: ${formatPropValue(val)}`;
          }
          propLines.push(h('div', { className: 'prop-line' }, text));
        }
      } else if (change.action === 'CREATE' && change.properties) {
        for (const [key, val] of Object.entries(change.properties)) {
          propLines.push(h('div', { className: 'prop-line' }, `${key}: ${formatPropValue(val)}`));
        }
      } else if (change.action === 'DELETE') {
        propLines.push(h('div', { className: 'prop-line', style: { color: '#EF4444' } }, 'deleted'));
      }

      items.push(h('div', { className: 'change-item' },
        h('div', { className: 'change-header' },
          h('span', { className: 'action-icon', style: { color } }, icon),
          h('span', { className: 'node-name' }, change.nodeName),
          h('span', { className: 'node-id' }, change.nodeId),
        ),
        ...propLines,
      ));
    }
  }

  return h('div', { className: 'section changes-section' },
    h('div', { className: 'section-title' }, `Changes (${state.changes.size})`),
    h('div', { className: 'changes-list' }, ...items),
  );
}

// ─── Message handler ──────────────────────────────────────────────────────────

window.onmessage = (event: MessageEvent) => {
  const msg = event.data?.pluginMessage as PluginToUIMessage | undefined;
  if (!msg) return;

  log('info', `plugin→ui: ${msg.type}`);

  if (msg.type === 'tracking-started') {
    state.tracking = true;
    state.frameName = msg.frameName;
    state.startTime = msg.timestamp;
    state.changes.clear();
    state.afterScreenshot = null;
    log('info', `tracking started on "${msg.frameName}"`);
    render();
  } else if (msg.type === 'change-added') {
    state.changes.set(msg.change.nodeId, msg.change);
    render();
  } else if (msg.type === 'changes-cleared') {
    state.changes.clear();
    state.beforeScreenshot = null;
    state.afterScreenshot = null;
    render();
  } else if (msg.type === 'screenshot-captured') {
    if (msg.which === 'before') state.beforeScreenshot = msg.base64;
    else state.afterScreenshot = msg.base64;
    if (msg.width && msg.height) {
      state.screenshotDimensions = { width: msg.width, height: msg.height };
    }
    log('info', `screenshot(${msg.which}): ${msg.base64.length} chars base64, ${msg.width}×${msg.height}`);
    render();
  } else if (msg.type === 'error') {
    log('error', `plugin error: ${msg.message}`);
  }
};

// ─── Init ─────────────────────────────────────────────────────────────────────

// Inject styles
const style = document.createElement('style');
style.textContent = `
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: -apple-system, BlinkMacSystemFont, 'Inter', sans-serif; background: #111827; color: #F9FAFB; font-size: 12px; }
  .container { display: flex; flex-direction: column; height: 100vh; overflow: hidden; }

  .header { display: flex; align-items: center; justify-content: space-between; padding: 10px 12px; background: #1F2937; border-bottom: 1px solid #374151; }
  .header-title { font-weight: 600; font-size: 13px; color: #F9FAFB; }

  .section { padding: 10px 12px; border-bottom: 1px solid #374151; }
  .section-title { font-size: 10px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.08em; color: #9CA3AF; margin-bottom: 8px; }

  .status-bar { display: flex; align-items: center; gap: 6px; margin-bottom: 8px; flex-wrap: wrap; }
  .dot { width: 8px; height: 8px; border-radius: 50%; display: inline-block; flex-shrink: 0; }
  .status-text { font-weight: 500; color: #E5E7EB; }
  .frame-name { color: #60A5FA; font-style: italic; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 140px; }
  .since-time { color: #9CA3AF; margin-left: auto; }

  .controls { display: flex; gap: 6px; }
  .btn { border: none; border-radius: 4px; padding: 6px 12px; cursor: pointer; font-size: 12px; font-weight: 500; transition: opacity 0.15s; }
  .btn:disabled { opacity: 0.5; cursor: default; }
  .btn:hover:not(:disabled) { opacity: 0.85; }
  .btn-primary { background: #3B82F6; color: #fff; flex: 1; }
  .btn-secondary { background: #374151; color: #D1D5DB; }
  .btn-action { background: #1F2937; color: #D1D5DB; border: 1px solid #374151; }

  .screenshot-section {}
  .thumb-row { display: flex; gap: 10px; margin-bottom: 8px; }
  .thumb-col { display: flex; flex-direction: column; gap: 4px; }
  .thumb-label { font-size: 10px; color: #9CA3AF; }
  .thumb-placeholder { width: 120px; height: 72px; border-radius: 4px; border: 1px dashed #374151; background: #1F2937; display: flex; align-items: center; justify-content: center; color: #4B5563; font-size: 11px; }

  .changes-section { flex: 1; overflow: hidden; display: flex; flex-direction: column; }
  .changes-list { overflow-y: auto; flex: 1; }
  .change-item { padding: 6px 0; border-bottom: 1px solid #1F2937; }
  .change-item:last-child { border-bottom: none; }
  .change-header { display: flex; align-items: center; gap: 5px; margin-bottom: 2px; }
  .action-icon { font-size: 12px; font-weight: bold; flex-shrink: 0; }
  .node-name { font-weight: 500; color: #E5E7EB; }
  .node-id { color: #6B7280; font-size: 10px; margin-left: auto; }
  .prop-line { color: #9CA3AF; padding-left: 18px; margin-top: 1px; font-size: 11px; }
  .empty-state { color: #6B7280; text-align: center; padding: 20px 0; font-style: italic; }

  .bottom-section { padding: 10px 12px; background: #111827; border-top: 1px solid #374151; }
  .copy-row { display: flex; gap: 6px; margin-bottom: 8px; }
  .copy-row .btn-action { flex: 1; }
  .bridge-row { display: flex; align-items: center; gap: 6px; }
  .bridge-label { color: #9CA3AF; flex: 1; }
  .bridge-hint { margin-top: 8px; padding: 8px; background: #1F2937; border-radius: 4px; border: 1px solid #374151; }
  .bridge-hint-label { display: block; font-size: 10px; color: #6B7280; margin-bottom: 5px; }
  .bridge-cmd-row { display: flex; align-items: center; gap: 6px; }
  .bridge-cmd { font-family: monospace; font-size: 11px; color: #60A5FA; background: #111827; padding: 3px 6px; border-radius: 3px; flex: 1; user-select: all; }
`;
document.head.appendChild(style);

render();
