#!/usr/bin/env node
/**
 * Figma Change Logger — MCP Server
 *
 * Runs two things in one process:
 *   1. WebSocket server (port 9501) — the Figma plugin connects here and pushes changelogs
 *   2. MCP server (stdio) — Claude Code connects here and calls tools to read changelogs
 */

import { createServer } from 'http';
import { WebSocketServer, WebSocket } from 'ws';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';

const WS_PORT = 9501;

// ─── Shared state ─────────────────────────────────────────────────────────────

interface ChangelogState {
  timestamp: string | null;
  source_frame: string | null;
  changes: unknown[];
  screenshots: {
    before?: string;
    after?: string;
    frame_dimensions?: { width: number; height: number };
  };
  raw: unknown;
  receivedAt: number | null;
}

const state: ChangelogState = {
  timestamp: null,
  source_frame: null,
  changes: [],
  screenshots: {},
  raw: null,
  receivedAt: null,
};

let pluginConnected = false;
let activeSocket: WebSocket | null = null;

// ─── WebSocket server — receives data FROM the Figma plugin ───────────────────

const httpServer = createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: 'running', pluginConnected, changes: state.changes.length }));
    return;
  }
  res.writeHead(404);
  res.end();
});

const wss = new WebSocketServer({ server: httpServer });

wss.on('connection', (ws) => {
  pluginConnected = true;
  activeSocket = ws;
  log(`Plugin connected`);

  ws.on('message', (data) => {
    try {
      const msg = JSON.parse(data.toString());

      if (msg.type === 'changelog') {
        const payload = msg.payload;
        state.timestamp = payload.timestamp ?? new Date().toISOString();
        state.source_frame = payload.source_frame ?? 'Unknown';
        state.changes = payload.changes ?? [];
        state.screenshots = payload.screenshots ?? {};
        state.raw = payload;
        state.receivedAt = Date.now();
        log(`Received changelog: ${state.changes.length} changes from "${state.source_frame}"`);
      }

      if (msg.type === 'ping') {
        ws.send(JSON.stringify({ type: 'pong' }));
      }
    } catch (err) {
      log(`Failed to parse message: ${err}`);
    }
  });

  ws.on('close', () => {
    pluginConnected = false;
    activeSocket = null;
    log('Plugin disconnected');
  });

  ws.on('error', (err) => {
    log(`WebSocket error: ${err}`);
  });

  // Acknowledge connection
  ws.send(JSON.stringify({ type: 'connected', message: 'MCP server ready' }));
});

httpServer.listen(WS_PORT, () => {
  log(`WebSocket server listening on ws://localhost:${WS_PORT}`);
});

// ─── MCP server — exposes tools TO Claude Code ────────────────────────────────

const mcp = new Server(
  { name: 'figma-change-logger', version: '1.0.0' },
  { capabilities: { tools: {} } }
);

mcp.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: 'get_figma_changes',
      description:
        'Get the latest design changes from Figma. Returns a structured changelog with before/after property values and screenshots. Call this whenever you need to know what the designer changed in Figma since the last snapshot.',
      inputSchema: {
        type: 'object',
        properties: {
          include_screenshots: {
            type: 'boolean',
            description: 'Whether to include base64 screenshots in the response. Default true. Set false to get a lighter text-only response.',
            default: true,
          },
        },
      },
    },
    {
      name: 'get_figma_status',
      description: 'Check whether the Figma plugin is connected and how many changes are pending.',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'clear_figma_changes',
      description: 'Clear the current changelog on the MCP server. Use after you have processed the changes and want a clean slate for the next round of edits.',
      inputSchema: { type: 'object', properties: {} },
    },
  ],
}));

mcp.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;

  if (name === 'get_figma_status') {
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            plugin_connected: pluginConnected,
            has_changes: state.changes.length > 0,
            change_count: state.changes.length,
            source_frame: state.source_frame,
            last_received: state.receivedAt
              ? new Date(state.receivedAt).toISOString()
              : null,
          }, null, 2),
        },
      ],
    };
  }

  if (name === 'get_figma_changes') {
    if (state.changes.length === 0) {
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              status: 'no_changes',
              plugin_connected: pluginConnected,
              message: pluginConnected
                ? 'Plugin is connected but no changes have been sent yet. Make edits in Figma and click "Send to Claude" in the plugin.'
                : 'Figma plugin is not connected. Open the plugin in Figma and click Start Tracking.',
            }, null, 2),
          },
        ],
      };
    }

    const includeScreenshots = (args as Record<string, unknown>)?.include_screenshots !== false;

    const response: Record<string, unknown> = {
      timestamp: state.timestamp,
      source_frame: state.source_frame,
      change_count: state.changes.length,
      changes: state.changes,
    };

    if (includeScreenshots && state.screenshots) {
      response.screenshots = state.screenshots;
    }

    // Build a plain-text summary too
    const summary = buildTextSummary();

    return {
      content: [
        {
          type: 'text',
          text: summary + '\n\n---\n\n' + JSON.stringify(response, null, 2),
        },
      ],
    };
  }

  if (name === 'clear_figma_changes') {
    state.changes = [];
    state.timestamp = null;
    state.source_frame = null;
    state.screenshots = {};
    state.raw = null;
    state.receivedAt = null;

    // Also tell the plugin to reset if connected
    if (activeSocket && activeSocket.readyState === WebSocket.OPEN) {
      activeSocket.send(JSON.stringify({ type: 'cleared' }));
    }

    return {
      content: [{ type: 'text', text: 'Changelog cleared.' }],
    };
  }

  throw new Error(`Unknown tool: ${name}`);
});

function buildTextSummary(): string {
  const lines = [`CHANGES (${state.source_frame}):`];
  for (const c of state.changes as Array<Record<string, unknown>>) {
    if (c.action === 'MODIFY' && c.properties) {
      const props = Object.entries(c.properties as Record<string, unknown>)
        .map(([k, v]) => {
          if (v && typeof v === 'object' && 'from' in v) {
            return `${k} ${(v as Record<string,unknown>).from}→${(v as Record<string,unknown>).to}`;
          }
          return `${k}=${JSON.stringify(v)}`;
        })
        .join(', ');
      lines.push(`• MODIFY "${c.node_name}" (${c.node_id}): ${props}`);
    } else if (c.action === 'DELETE') {
      lines.push(`• DELETE "${c.node_name}" (${c.node_id})`);
    } else if (c.action === 'CREATE') {
      lines.push(`• CREATE "${c.node_name}" (${c.node_type})`);
    }
  }
  return lines.join('\n');
}

// ─── Start MCP on stdio ───────────────────────────────────────────────────────

async function main() {
  const transport = new StdioServerTransport();
  await mcp.connect(transport);
  log('MCP server running on stdio');
}

main().catch((err) => {
  log(`Fatal: ${err}`);
  process.exit(1);
});

// ─── Logging (stderr so it doesn't interfere with MCP stdio) ─────────────────

function log(msg: string) {
  process.stderr.write(`[figma-mcp] ${msg}\n`);
}
