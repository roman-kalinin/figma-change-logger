# Change Logger for AI — User Guide

## What this plugin does

When you edit a design in Figma, Claude Code has no efficient way to find out what changed. The standard approach — asking Figma MCP for the full file context — returns ~30,000 tokens even if you only moved a button 4px. That's slow and expensive.

This plugin watches your Figma file in real-time and produces a compact summary of exactly what changed — typically 200–500 tokens. Claude Code reads that instead.

---

## The three output options — and when to use each

### Copy Text
Plain text. Looks like this:

```
CHANGES (Homepage):
• MODIFY "Submit Button" (1494:833): fills #113146 → #1f4d6b
• DELETE "Old Banner" (42:8)
• CREATE "Notification Badge" (ELLIPSE): width=12, height=12
```

**Use when:** You want to paste changes directly into a Claude Code chat message. Fastest path. No screenshots included.

### Copy JSON for AI
Structured JSON with before/after property values AND before/after screenshots of the tracked frame encoded as base64. Looks like this:

```json
{
  "timestamp": "2026-03-17T12:42:00Z",
  "source_frame": "Homepage",
  "screenshots": {
    "before": "data:image/png;base64,iVBORw...",
    "after": "data:image/png;base64,iVBORw..."
  },
  "changes": [
    {
      "action": "MODIFY",
      "node_id": "1494:833",
      "node_name": "Submit Button",
      "node_type": "RECTANGLE",
      "path": "Homepage > Hero > Submit Button",
      "properties": {
        "fills": { "from": "#113146", "to": "#1f4d6b" }
      }
    }
  ]
}
```

**Use when:** The change involves layout, spacing, or anything where seeing the visual result matters. The screenshots let Claude Code understand *spatial intent* — for example, that deleting a sidebar means the main content should expand, not leave a gap.

### Send to Bridge
Sends the same JSON (with screenshots) to a local server running on your machine, which saves it as `figma-changes.json` and the screenshots as PNG files in `figma-screenshots/`.

**Use when:** You want Claude Code to read changes automatically without you copy-pasting anything. Claude Code can just read the file directly from disk.

---

## Recommended workflows

### Workflow A — Quick edits, no layout changes (fastest)

1. Select a frame in Figma → click **Start Tracking**
2. Make your edits
3. Click **Copy Text**
4. In Claude Code chat: paste and say what you want done

Example prompt:
```
I made these changes in Figma:
• MODIFY "Submit Button": fills #113146 → #1f4d6b

Please update the button color in the code to match.
```

---

### Workflow B — Layout or visual changes (recommended for most work)

1. Select a frame → click **Start Tracking** (captures "before" screenshot)
2. Make your edits
3. Click **Copy JSON for AI** (captures "after" screenshot, then copies)
4. In Claude Code chat: paste and describe what you want

Example prompt:
```
Here's what I changed in Figma:
[paste JSON]

The screenshots show before/after. Please update the code to match the new design.
```

Claude Code will use both the property diff AND the visual screenshots to understand what you intended.

---

### Workflow C — Hands-free with the Bridge (best for active design sessions)

Set this up once, then forget about it. Every time you click "Send to Bridge", Claude Code can read the changes without you doing anything else.

**Step 1 — Start the bridge**

Double-click `launch-bridge.bat` in the plugin folder. A terminal opens and the bridge starts. You'll see the plugin dot turn green automatically.

Or run manually in any terminal from the plugin folder:
```
npm run bridge
```

**Step 2 — Track and edit**

Select a frame → click **Start Tracking** → make edits.

**Step 3 — Send**

Click **Send to Bridge**. The bridge saves:
- `figma-changes.json` — the full changelog with screenshot file references
- `figma-screenshots/before-[timestamp].png`
- `figma-screenshots/after-[timestamp].png`

**Step 4 — Claude Code reads the file**

In your Claude Code session, just say:
```
Read figma-changes.json and update the code to match the design changes.
```

Claude Code reads the JSON, loads the screenshot PNGs, and has everything it needs.

---

## Typical session from scratch

```
1. Open Figma file
2. Double-click launch-bridge.bat  ← do this once per work session
3. Open the plugin (Plugins → Change Logger for AI)
4. Select the frame you're working on
5. Click Start Tracking

--- design work happens here ---

6. Move a card, change a color, delete an element
7. Click Send to Bridge  (or Copy Text for quick things)
8. Go to Claude Code and say: "Read figma-changes.json and apply the changes"

--- repeat from step 6 for next round of edits ---

9. Click Reset when starting a new task or new frame
```

---

## What "Start Tracking" does

- Takes a **snapshot** of all nodes in the selected frame (positions, sizes, colors, text, etc.)
- Captures a **"before" screenshot** of the frame
- Starts listening to every change you make

From this point, the plugin tracks what changed relative to that baseline. If you change a color and then change it back, it disappears from the list — only real net changes are shown.

## What "Reset" does

Clears all recorded changes, takes a fresh snapshot and a new "before" screenshot. Use this when you've finished one task and are starting another, or when you've switched to editing a different part of the design.

---

## Why screenshots matter

Raw property diffs tell Claude Code *what* changed numerically. Screenshots tell it *why* the change matters visually.

**Example — deleting a block:**

Without screenshot, Claude Code sees:
```
DELETE "Sidebar" (node 42:8)
```

It doesn't know if the main content should now fill the space, or if there's supposed to be a gap, or if a completely different layout is intended.

With before/after screenshots, Claude Code can see the visual result you designed and match the code to that intent, not just the raw data.

Use **Copy Text** when the change is unambiguous (color value, text content, font size). Use **Copy JSON for AI** or **Send to Bridge** whenever layout is involved.

---

## Troubleshooting

**Bridge dot is grey / "Bridge not running"**
Run `npm run bridge` or double-click `launch-bridge.bat`. The dot turns green within 5 seconds automatically.

**"Send to Bridge" fails**
Check that the terminal running the bridge is still open. It stops if you close it.

**Changes aren't showing up in the plugin**
Make sure you clicked "Start Tracking" first. If you were already editing before starting, click Reset to take a fresh baseline.

**The "before" and "after" thumbnails look the same**
Click "Recapture After" to take a fresh after screenshot. The after is only captured when you explicitly click it — it doesn't update live.

**Copy Text copies nothing**
This is a known Figma plugin sandbox limitation on some systems. Use Copy JSON for AI instead, or use the Bridge workflow.
