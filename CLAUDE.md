# Task: Build a Figma Plugin — "Change Logger for AI"

## What You're Building

A Figma plugin that tracks design changes in real-time and outputs a compact, structured changelog optimized for AI consumption (specifically Claude Code). This replaces the expensive `get_context` / `get_metadata` calls from Figma MCP, which dump the entire node tree (~30K tokens) even for tiny edits.

## The Problem This Solves

Current workflow (broken):
1. Designer runs a localhost dev server
2. Claude Code pushes a screen to Figma via Figma MCP
3. Designer edits in Figma (changes button height, recolors elements, adds/removes blocks)
4. Claude Code calls Figma MCP's `get_context` or `get_metadata` to read changes back
5. **Problem:** Figma MCP returns the ENTIRE file context (~30K tokens) even if only a button height changed
6. This wastes tokens, is slow, and makes the round-trip expensive

New workflow (what this plugin enables):
1. Designer runs localhost dev server
2. Claude Code pushes a screen to Figma via Figma MCP
3. Designer edits in Figma
4. **Plugin tracks all changes in real-time** using `figma.on('documentchange')`
5. Plugin displays a compact changelog in its UI panel
6. Designer copies the changelog (or it's written to a local file via a companion server)
7. Claude Code reads the compact changelog (~200-500 tokens) instead of the full context
8. **Token savings: ~98%**

## Architecture

The plugin has two parts:

### Part 1: Figma Plugin (Required — build this)

A standard Figma plugin with a UI panel that:

1. **Captures a baseline snapshot** when the user clicks "Start Tracking"
   - Records the current state of all nodes on the current page (or selected frame)
   - Stores: node ID, name, type, x, y, width, height, fills, strokes, opacity, cornerRadius, characters (for text nodes), parent ID, children order
   - **Also takes a "before" screenshot** of the tracked frame using `node.exportAsync()` — this is the visual baseline
   - This snapshot is stored in plugin memory (not persisted)

2. **Listens to document changes** via `figma.on('documentchange', callback)`
   - The `documentchange` event provides an array of `DocumentChange` objects
   - Each change has: `type` (CREATE, DELETE, PROPERTY_CHANGE), `node`, `property` (for property changes), `origin` (LOCAL, REMOTE)
   - The plugin accumulates these into a structured changelog

3. **Displays a human-readable changelog** in the plugin UI panel
   - Shows each change as a line item
   - Groups changes by node for readability
   - Has a "Copy for AI" button that copies the AI-optimized format to clipboard

4. **Generates an AI-optimized changelog** (the key output)
   - Compact, structured format designed to minimize tokens
   - Includes only what changed, with before→after values
   - Uses node IDs so Claude Code can map changes back to code

5. **Captures before/after screenshots** for visual context
   - Uses `node.exportAsync()` to take PNG screenshots of affected areas
   - Screenshots are critical because raw property diffs don't convey spatial/layout intent
   - Example: deleting a small card might mean the adjacent card should expand to fill the space — the JSON says "DELETE node X" but the screenshot shows the visual gap that needs filling
   - Screenshots are taken at two moments: baseline (when tracking starts) and on-demand (when user clicks "Capture Changes" or before sending to bridge)
   - Screenshots are sent as base64-encoded PNGs alongside the JSON changelog

### Part 2: Local File Bridge (Optional — nice to have, build if time allows)

A tiny HTTP server (Node.js) that runs locally and receives the changelog from the Figma plugin via `fetch()` from the plugin UI, then writes it to a local file that Claude Code can read directly.

- Endpoint: `POST http://localhost:9500/changelog`
- Writes to: `./figma-changes.json` in the current working directory
- This eliminates the need to manually copy-paste

**Note:** Figma plugin sandbox allows `fetch()` from the UI iframe but not from the main plugin code. The UI layer can POST to localhost.

---

## Figma Plugin Structure

```
figma-change-logger/
├── manifest.json
├── package.json
├── tsconfig.json
├── src/
│   ├── plugin.ts          # Main plugin code (runs in Figma sandbox)
│   ├── ui.tsx             # Plugin UI (runs in iframe)
│   ├── types.ts           # Shared type definitions
│   ├── snapshot.ts        # Baseline snapshot logic (data + screenshot)
│   ├── changelog.ts       # Change accumulation and formatting
│   ├── formatter.ts       # AI-optimized output formatting
│   └── screenshots.ts     # Screenshot capture and base64 encoding
├── bridge/
│   └── server.ts          # Optional local file bridge server (saves screenshots as PNG files)
└── README.md
```

### manifest.json

```json
{
  "name": "Change Logger for AI",
  "id": "change-logger-for-ai",
  "api": "1.0.0",
  "main": "dist/plugin.js",
  "ui": "dist/ui.html",
  "capabilities": [],
  "enableProposedApi": false,
  "editorType": ["figma"],
  "networkAccess": {
    "allowedDomains": ["localhost"],
    "reasoning": "To send changelog to local development server for Claude Code consumption"
  }
}
```

### Key Figma Plugin API Methods to Use

```typescript
// Listen for ALL document changes
figma.on('documentchange', (event: DocumentChangeEvent) => {
  for (const change of event.documentChanges) {
    // change.type: 'CREATE' | 'DELETE' | 'PROPERTY_CHANGE' | 'STYLE_CREATE' | 'STYLE_DELETE' | 'STYLE_PROPERTY_CHANGE'
    // change.node: SceneNode (for node changes)
    // change.properties: string[] (for PROPERTY_CHANGE — list of property names that changed)
    // change.origin: 'LOCAL' | 'REMOTE'
  }
});

// Traverse all nodes for snapshot
function traverseNodes(node: BaseNode): NodeSnapshot {
  // For frames, groups, components: recurse into children
  // Capture relevant properties based on node type
}

// Read node properties for snapshot
function captureNodeState(node: SceneNode): NodeState {
  return {
    id: node.id,
    name: node.name,
    type: node.type,
    x: 'x' in node ? node.x : undefined,
    y: 'y' in node ? node.y : undefined,
    width: 'width' in node ? node.width : undefined,
    height: 'height' in node ? node.height : undefined,
    fills: 'fills' in node ? JSON.stringify(node.fills) : undefined,
    strokes: 'strokes' in node ? JSON.stringify(node.strokes) : undefined,
    opacity: 'opacity' in node ? node.opacity : undefined,
    cornerRadius: 'cornerRadius' in node ? node.cornerRadius : undefined,
    characters: node.type === 'TEXT' ? (node as TextNode).characters : undefined,
    visible: node.visible,
    // ... other relevant properties
  };
}

// Screenshot capture — uses Figma's exportAsync API
// This is CRITICAL for giving Claude Code visual context about layout changes
async function captureScreenshot(node: SceneNode, scale: number = 1): Promise<Uint8Array> {
  return await node.exportAsync({
    format: 'PNG',
    constraint: { type: 'SCALE', value: scale }
  });
}

// Take screenshot of the tracked frame/page
// Call this at baseline (when tracking starts) and when generating the changelog
async function captureFrameScreenshot(frameNode: SceneNode): Promise<string> {
  const bytes = await captureScreenshot(frameNode, 1); // 1x scale for reasonable file size
  // Convert Uint8Array to base64 in plugin code, then send to UI via postMessage
  const base64 = figma.base64Encode(bytes);
  return base64;
}
```

### Screenshot Capture Strategy

Screenshots serve a specific purpose: they give Claude Code the **visual layout context** that raw property diffs cannot convey. Without them, Claude Code has no way of knowing that deleting a sidebar means the main content should expand, or that increasing a header's height pushed everything below it down.

**When to capture screenshots:**

1. **Baseline screenshot** — taken when the user clicks "Start Tracking". This is the "before" state. Captured once for the entire tracked frame.

2. **Current state screenshot** — taken when the user clicks "Capture Changes" or "Send to Bridge". This is the "after" state. Captured for the entire tracked frame.

3. **Both are sent together** with the changelog so Claude Code can visually diff them.

**What to screenshot:**

- The **parent frame** being tracked (the full screen/component) — always captured at both before/after
- Keep scale at 1x to balance quality vs file size
- Max dimension should be ~1200px on the longest side (use scale to achieve this)

**Size optimization:**

- Use PNG format (Figma's exportAsync supports it natively)
- Scale down large frames: if frame is 1440px wide, use scale 0.8 to get ~1150px
- Target: each screenshot should be under 200KB
- The base64 encoding adds ~33% overhead, so a 150KB PNG becomes ~200KB base64
- Both screenshots together: ~400KB, which is roughly 500-800 tokens for Claude Code's vision (far less than 30K tokens from get_context)

**How screenshots flow through the system:**

```
Plugin sandbox                    Plugin UI (iframe)                Bridge server
─────────────                    ──────────────────                ─────────────
captureFrameScreenshot()  ──►  receives base64 via    ──►    POST /changelog
                               figma.ui.postMessage()          with screenshots
                                                               in JSON payload
                               Also displays as <img>          
                               thumbnails in the UI            Saves screenshots
                               for the designer to see         as separate .png files
```
```

### Important: `documentchange` Behavior

The `documentchange` event's `PROPERTY_CHANGE` type tells you WHICH properties changed (via the `properties` array) but does NOT give you the old/new values directly. To get before/after values:

1. Store the baseline snapshot (before values)
2. When a `PROPERTY_CHANGE` fires, read the current value from the node (after value)
3. Compare with snapshot to build the diff

For `CREATE` and `DELETE`:
- `CREATE`: The node is new — capture its full state as "added"
- `DELETE`: The node is gone — use the snapshot to report what was removed (the node reference may be invalid after deletion, so you need the snapshot)

---

## AI-Optimized Output Format

This is the critical part. The output must be:
- Compact (minimize tokens)
- Unambiguous (Claude Code should know exactly what to change in code)
- Structured (easy to parse programmatically)

### Format: Structured Change Descriptor

```json
{
  "timestamp": "2026-03-17T14:30:00Z",
  "source_frame": "Screen — Homepage",
  "screenshots": {
    "before": "data:image/png;base64,iVBORw0KGgo...",
    "after": "data:image/png;base64,iVBORw0KGgo...",
    "frame_dimensions": { "width": 1440, "height": 900 }
  },
  "changes": [
    {
      "action": "MODIFY",
      "node_id": "42:15",
      "node_name": "Submit Button",
      "node_type": "RECTANGLE",
      "path": "Homepage > Hero Section > CTA Group > Submit Button",
      "properties": {
        "height": { "from": 40, "to": 48 },
        "fills": { "from": "#3B82F6", "to": "#EF4444" }
      }
    },
    {
      "action": "DELETE",
      "node_id": "42:8",
      "node_name": "Old Banner",
      "node_type": "FRAME",
      "path": "Homepage > Header > Old Banner"
    },
    {
      "action": "CREATE",
      "node_name": "Notification Badge",
      "node_type": "ELLIPSE",
      "path": "Homepage > Nav > Profile Icon > Notification Badge",
      "properties": {
        "width": 12,
        "height": 12,
        "fills": "#EF4444",
        "x": 24,
        "y": 0
      }
    },
    {
      "action": "MODIFY",
      "node_id": "42:30",
      "node_name": "Heading Text",
      "node_type": "TEXT",
      "path": "Homepage > Hero Section > Heading Text",
      "properties": {
        "characters": { "from": "Welcome Back", "to": "Welcome Home" },
        "fontSize": { "from": 24, "to": 32 }
      }
    }
  ]
}
```

### Also Generate a Plain-Text Summary

For quick copy-paste, also display a plain-text version:

```
CHANGES (Homepage > Hero Section):
• MODIFY "Submit Button" (42:15): height 40→48, fill #3B82F6→#EF4444
• DELETE "Old Banner" (42:8)
• CREATE "Notification Badge" (ELLIPSE): 12×12, fill #EF4444, at (24,0)
• MODIFY "Heading Text" (42:30): text "Welcome Back"→"Welcome Home", fontSize 24→32
```

---

## Plugin UI Design

The plugin panel should be clean and functional. Use Figma's plugin UI library or plain HTML/CSS.

### Layout

```
┌─────────────────────────────────────┐
│  Change Logger for AI           [⚙] │
├─────────────────────────────────────┤
│                                     │
│  Tracking: ● Active (14 changes)    │
│  Frame: "Homepage"                  │
│  Since: 2:30 PM                     │
│                                     │
│  [Start Tracking] [Reset]           │
│                                     │
├─────────────────────────────────────┤
│  Screenshots:                       │
│  ┌──────────┐  ┌──────────┐        │
│  │  Before   │  │  After   │        │
│  │  (thumb)  │  │  (thumb) │        │
│  └──────────┘  └──────────┘        │
│  "Before" captured at start.        │
│  "After" captured on send/copy.     │
│  [Recapture After Screenshot]       │
│                                     │
├─────────────────────────────────────┤
│  Changes:                           │
│                                     │
│  ↕ Submit Button                    │
│    height: 40 → 48                  │
│    fill: #3B82F6 → #EF4444          │
│                                     │
│  ✕ Old Banner                       │
│    deleted                          │
│                                     │
│  ✚ Notification Badge               │
│    12×12, fill #EF4444              │
│                                     │
│  ↕ Heading Text                     │
│    text: "Welcome Back"→"Welcome…"  │
│    fontSize: 24 → 32               │
│                                     │
├─────────────────────────────────────┤
│  [Copy JSON for AI]  [Copy Text]    │
│                                     │
│  Bridge: ● Connected (localhost)    │
│  [Send to Bridge]                   │
└─────────────────────────────────────┘
```

### UI Behaviors

- "Start Tracking" takes a snapshot of the current page/selected frame, **captures the "before" screenshot**, and begins listening
- Changes appear in real-time as the user edits
- "Reset" clears the changelog, takes a fresh snapshot, and **recaptures the "before" screenshot**
- "Copy JSON for AI" **captures the "after" screenshot first**, then copies the structured JSON format (including both screenshots as base64) to clipboard
- "Copy Text" copies the plain-text summary (no screenshots — text only)
- "Send to Bridge" **captures the "after" screenshot**, then POSTs the JSON with screenshots to localhost:9500 (bridge saves screenshots as separate PNG files)
- "Recapture After Screenshot" lets the user manually refresh the "after" screenshot thumbnail without sending
- Screenshot thumbnails in the UI are displayed side-by-side so the designer can visually confirm what Claude Code will see
- Settings gear allows configuring: bridge port, auto-send on change, which properties to track, screenshot scale factor

---

## Build Setup

Use TypeScript with esbuild for bundling:

```json
// package.json
{
  "name": "figma-change-logger",
  "version": "1.0.0",
  "scripts": {
    "build": "node build.mjs",
    "watch": "node build.mjs --watch",
    "bridge": "npx tsx bridge/server.ts"
  },
  "devDependencies": {
    "@figma/plugin-typings": "latest",
    "esbuild": "latest",
    "typescript": "latest"
  }
}
```

```javascript
// build.mjs
import * as esbuild from 'esbuild';
import fs from 'fs';

// Build plugin code
await esbuild.build({
  entryPoints: ['src/plugin.ts'],
  bundle: true,
  outfile: 'dist/plugin.js',
  target: 'es2020',
});

// Build UI code
const uiResult = await esbuild.build({
  entryPoints: ['src/ui.tsx'],
  bundle: true,
  write: false,
  target: 'es2020',
  jsx: 'transform',
  jsxFactory: 'h',
});

// Inline the JS into an HTML file (Figma requires single HTML file for UI)
const html = `<!DOCTYPE html>
<html>
<head><style>/* styles here */</style></head>
<body>
  <div id="app"></div>
  <script>${uiResult.outputFiles[0].text}</script>
</body>
</html>`;

fs.writeFileSync('dist/ui.html', html);
```

---

## Properties to Track

These are the properties most commonly changed during design editing that are relevant for code translation:

### Layout & Position
- `x`, `y` — position
- `width`, `height` — dimensions
- `rotation` — rotation angle
- `layoutMode` — auto-layout direction (NONE, HORIZONTAL, VERTICAL)
- `primaryAxisAlignItems`, `counterAxisAlignItems` — flexbox-like alignment
- `itemSpacing` — gap between auto-layout children
- `paddingLeft`, `paddingRight`, `paddingTop`, `paddingBottom`

### Visual
- `fills` — background colors/gradients/images (simplify to hex for solid colors)
- `strokes` — border colors
- `strokeWeight` — border width
- `opacity` — 0-1
- `cornerRadius` — border radius (also `topLeftRadius`, `topRightRadius`, etc.)
- `effects` — shadows, blurs (simplify to CSS-like descriptors)

### Typography (TEXT nodes only)
- `characters` — the actual text content
- `fontSize`
- `fontName` — { family, style }
- `fontWeight`
- `lineHeight`
- `letterSpacing`
- `textAlignHorizontal`
- `textDecoration`

### Hierarchy
- `parent` — detect when nodes are moved between parents (reparenting)
- `children` order — detect reordering
- `visible` — show/hide changes

### Simplification Rules

When formatting fills/strokes for the changelog:
- Solid color → just the hex value: `"#3B82F6"`
- Gradient → `"linear-gradient(180deg, #3B82F6, #1D4ED8)"`
- Image fill → `"image-fill"`
- Multiple fills → array of the above

When formatting effects:
- Drop shadow → `"shadow(0 4 6 rgba(0,0,0,0.1))"`
- Inner shadow → `"inner-shadow(0 2 4 rgba(0,0,0,0.05))"`
- Blur → `"blur(8)"`

---

## Edge Cases to Handle

1. **Rapid changes to same property** — If user drags a slider (e.g., resizing), you'll get many intermediate changes. Debounce and only record the final value. Use a 500ms debounce window: if the same node+property changes again within 500ms, update the existing changelog entry instead of adding a new one.

2. **Undo/redo** — If the user undoes a change, the documentchange event still fires. The plugin should detect when a property returns to its baseline value and remove that entry from the changelog.

3. **Node deletion then creation** — If a node is deleted and a new one is created in its place, report them as separate DELETE + CREATE, not as a MODIFY.

4. **Deeply nested changes** — When a parent frame is resized and children auto-resize, report the parent change as the primary change and note child auto-resizes only if their properties meaningfully differ from what auto-layout would produce.

5. **Component instances** — When an instance overrides a component property, log it as a modification of the instance, noting it's an override.

6. **Text style changes** — Text nodes can have mixed styles (e.g., part bold, part regular). For simplicity, log the dominant/first style change. Full mixed-style tracking is a future enhancement.

---

## Local File Bridge (Part 2)

Simple Express or native Node.js HTTP server:

```typescript
// bridge/server.ts
import { createServer } from 'http';
import { writeFileSync, mkdirSync } from 'fs';
import { join } from 'path';

const PORT = 9500;
const OUTPUT_DIR = process.cwd();
const OUTPUT_FILE = join(OUTPUT_DIR, 'figma-changes.json');
const SCREENSHOTS_DIR = join(OUTPUT_DIR, 'figma-screenshots');

// Ensure screenshots directory exists
mkdirSync(SCREENSHOTS_DIR, { recursive: true });

const server = createServer((req, res) => {
  // CORS headers for Figma plugin iframe
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    res.writeHead(200);
    res.end();
    return;
  }

  if (req.method === 'POST' && req.url === '/changelog') {
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', () => {
      try {
        const payload = JSON.parse(body);
        
        // Extract and save screenshots as separate files
        if (payload.screenshots) {
          const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
          if (payload.screenshots.before) {
            const beforeData = payload.screenshots.before.replace(/^data:image\/png;base64,/, '');
            writeFileSync(
              join(SCREENSHOTS_DIR, `before-${timestamp}.png`),
              Buffer.from(beforeData, 'base64')
            );
            // Replace base64 with file path reference in the JSON
            payload.screenshots.before_file = `figma-screenshots/before-${timestamp}.png`;
          }
          if (payload.screenshots.after) {
            const afterData = payload.screenshots.after.replace(/^data:image\/png;base64,/, '');
            writeFileSync(
              join(SCREENSHOTS_DIR, `after-${timestamp}.png`),
              Buffer.from(afterData, 'base64')
            );
            payload.screenshots.after_file = `figma-screenshots/after-${timestamp}.png`;
          }
          // Remove base64 from the JSON file to keep it small
          delete payload.screenshots.before;
          delete payload.screenshots.after;
        }
        
        writeFileSync(OUTPUT_FILE, JSON.stringify(payload, null, 2), 'utf-8');
        console.log(`[${new Date().toLocaleTimeString()}] Changelog updated with ${payload.changes?.length || 0} changes + screenshots`);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'ok', file: OUTPUT_FILE, screenshots: SCREENSHOTS_DIR }));
      } catch (err) {
        writeFileSync(OUTPUT_FILE, body, 'utf-8');
        console.log(`[${new Date().toLocaleTimeString()}] Changelog updated (${body.length} bytes, no screenshot extraction)`);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'ok', file: OUTPUT_FILE }));
      }
    });
    return;
  }

  if (req.method === 'GET' && req.url === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: 'running', output: OUTPUT_FILE }));
    return;
  }

  res.writeHead(404);
  res.end('Not found');
});

server.listen(PORT, () => {
  console.log(`Figma Change Logger Bridge running on http://localhost:${PORT}`);
  console.log(`Changelog will be written to: ${OUTPUT_FILE}`);
});
```

---

## Testing the Plugin

1. Build: `npm run build`
2. In Figma: Plugins > Development > Import plugin from manifest > select `manifest.json`
3. Open the plugin
4. Click "Start Tracking"
5. Make some edits (resize a frame, change a color, add/delete elements)
6. Verify the changelog shows accurate diffs
7. Click "Copy JSON for AI" and check the output is compact and correct
8. (Optional) Run `npm run bridge` and test "Send to Bridge"

## Success Criteria

- Changing a single button's height produces a changelog of ~50-100 tokens (vs 30K from get_context)
- All property changes are accurately captured with before/after values
- Deleted nodes are reported using their snapshot data (since the node no longer exists)
- Created nodes are fully described
- **Before screenshot is captured when tracking starts, after screenshot on send/copy**
- **Screenshots are under 200KB each (use appropriate scale factor)**
- **Screenshots are included as base64 in the JSON output, and saved as PNG files by the bridge**
- **Claude Code can use the before/after screenshots to understand visual/layout intent (e.g., deleted block means adjacent elements should reflow)**
- The JSON output is valid and parseable
- The plain-text output is human-readable
- Debouncing works (dragging a resize handle doesn't create 100 entries)
- Copy to clipboard works reliably
- Bridge server receives and saves the changelog + screenshots correctly

## Out of Scope (for now)

- Persisting changelogs across plugin sessions
- Multi-page tracking
- Tracking changes across multiple files
- Real-time sync (WebSocket) with Claude Code
- Visual preview/thumbnail of changes
- Integration with version control
