import { NodeState, ChangeEntry, UIToPluginMessage, PluginToUIMessage } from './types';

// ─── State ────────────────────────────────────────────────────────────────────

let snapshot: Map<string, NodeState> = new Map();
let changelog: Map<string, ChangeEntry> = new Map(); // keyed by nodeId+property for dedup
let trackingActive = false;
let trackedFrame: FrameNode | PageNode | null = null;
let debounceTimers: Map<string, ReturnType<typeof setTimeout>> = new Map();

// ─── Helpers ──────────────────────────────────────────────────────────────────

function simplifyFills(fills: readonly Paint[] | typeof figma.mixed): string {
  if (fills === figma.mixed || !fills || (fills as readonly Paint[]).length === 0) return 'none';
  const result = (fills as readonly Paint[]).map(f => {
    if (f.type === 'SOLID') {
      const { r, g, b } = f.color;
      const a = f.opacity ?? 1;
      const toHex = (v: number) => Math.round(v * 255).toString(16).padStart(2, '0');
      return a < 1
        ? `rgba(${Math.round(r*255)},${Math.round(g*255)},${Math.round(b*255)},${a.toFixed(2)})`
        : `#${toHex(r)}${toHex(g)}${toHex(b)}`;
    }
    if (f.type === 'GRADIENT_LINEAR') return 'linear-gradient(...)';
    if (f.type === 'IMAGE') return 'image-fill';
    return f.type;
  });
  return result.length === 1 ? result[0] : JSON.stringify(result);
}

function simplifyEffects(effects: readonly Effect[]): string {
  if (!effects || effects.length === 0) return 'none';
  return effects.map(e => {
    if (e.type === 'DROP_SHADOW') {
      const { r, g, b, a } = e.color;
      return `shadow(${e.offset.x} ${e.offset.y} ${e.radius} rgba(${Math.round(r*255)},${Math.round(g*255)},${Math.round(b*255)},${a.toFixed(2)}))`;
    }
    if (e.type === 'INNER_SHADOW') {
      const { r, g, b, a } = e.color;
      return `inner-shadow(${e.offset.x} ${e.offset.y} ${e.radius} rgba(${Math.round(r*255)},${Math.round(g*255)},${Math.round(b*255)},${a.toFixed(2)}))`;
    }
    if (e.type === 'LAYER_BLUR') return `blur(${e.radius})`;
    return e.type;
  }).join(', ');
}

function getNodePath(node: BaseNode): string {
  const parts: string[] = [];
  let current: BaseNode | null = node;
  while (current && current.type !== 'DOCUMENT') {
    parts.unshift(current.name);
    current = current.parent;
  }
  return parts.join(' > ');
}

function captureNodeState(node: SceneNode): NodeState {
  const state: NodeState = {
    id: node.id,
    name: node.name,
    type: node.type,
    visible: node.visible,
    parentId: node.parent?.id,
  };

  if ('x' in node) state.x = node.x;
  if ('y' in node) state.y = node.y;
  if ('width' in node) state.width = node.width;
  if ('height' in node) state.height = node.height;
  if ('rotation' in node) state.rotation = node.rotation;
  if ('opacity' in node) state.opacity = node.opacity;
  if ('cornerRadius' in node) state.cornerRadius = node.cornerRadius as number;

  if ('fills' in node) {
    state.fills = simplifyFills(node.fills as readonly Paint[]);
  }
  if ('strokes' in node) {
    state.strokes = simplifyFills(node.strokes as readonly Paint[]);
  }
  if ('strokeWeight' in node && node.strokeWeight !== figma.mixed) {
    state.strokeWeight = node.strokeWeight as number;
  }
  if ('effects' in node) {
    state.effects = simplifyEffects(node.effects as readonly Effect[]);
  }

  // Auto-layout
  if ('layoutMode' in node) {
    state.layoutMode = (node as FrameNode).layoutMode;
    state.primaryAxisAlignItems = (node as FrameNode).primaryAxisAlignItems;
    state.counterAxisAlignItems = (node as FrameNode).counterAxisAlignItems;
    state.itemSpacing = (node as FrameNode).itemSpacing;
    state.paddingLeft = (node as FrameNode).paddingLeft;
    state.paddingRight = (node as FrameNode).paddingRight;
    state.paddingTop = (node as FrameNode).paddingTop;
    state.paddingBottom = (node as FrameNode).paddingBottom;
  }

  // Text
  if (node.type === 'TEXT') {
    const t = node as TextNode;
    state.characters = t.characters;
    state.fontSize = t.fontSize === figma.mixed ? undefined : t.fontSize;
    state.textAlignHorizontal = t.textAlignHorizontal;
  }

  if ('children' in node) {
    state.childrenIds = (node as ChildrenMixin).children.map(c => c.id);
  }

  return state;
}

function traverseAndSnapshot(node: BaseNode) {
  if (node.type === 'DOCUMENT' || node.type === 'PAGE') {
    if ('children' in node) {
      for (const child of (node as ChildrenMixin).children) {
        traverseAndSnapshot(child);
      }
    }
    return;
  }
  const scene = node as SceneNode;
  snapshot.set(scene.id, captureNodeState(scene));
  if ('children' in scene) {
    for (const child of (scene as ChildrenMixin).children) {
      traverseAndSnapshot(child);
    }
  }
}

async function captureScreenshot(node: SceneNode | PageNode, which: 'before' | 'after') {
  try {
    let target: SceneNode;
    if (node.type === 'PAGE') {
      // Export first frame on page as proxy
      const firstFrame = (node as PageNode).children.find(c => c.type === 'FRAME') as FrameNode | undefined;
      if (!firstFrame) return;
      target = firstFrame;
    } else {
      target = node as SceneNode;
    }

    const w = 'width' in target ? (target as LayoutMixin).width : 800;
    const scale = w > 1200 ? 1200 / w : 1;

    const bytes = await (target as ExportMixin).exportAsync({
      format: 'PNG',
      constraint: { type: 'SCALE', value: Math.min(scale, 1) },
    });

    const base64 = figma.base64Encode(bytes);
    const width = 'width' in target ? Math.round((target as LayoutMixin).width * scale) : 0;
    const height = 'height' in target ? Math.round((target as LayoutMixin).height * scale) : 0;

    sendToUI({ type: 'screenshot-captured', which, base64, width, height });
  } catch (err) {
    sendToUI({ type: 'error', message: `Screenshot failed: ${err}` });
  }
}

// ─── Changelog Logic ──────────────────────────────────────────────────────────

const TRACKED_PROPERTIES = new Set([
  'x', 'y', 'width', 'height', 'rotation',
  'fills', 'strokes', 'strokeWeight', 'opacity', 'cornerRadius',
  'effects', 'visible',
  'layoutMode', 'primaryAxisAlignItems', 'counterAxisAlignItems',
  'itemSpacing', 'paddingLeft', 'paddingRight', 'paddingTop', 'paddingBottom',
  'characters', 'fontSize', 'fontName', 'lineHeight', 'letterSpacing',
  'textAlignHorizontal', 'textDecoration',
]);

function readCurrentProp(node: SceneNode, prop: string): unknown {
  if (prop === 'fills' && 'fills' in node) return simplifyFills(node.fills as readonly Paint[]);
  if (prop === 'strokes' && 'strokes' in node) return simplifyFills(node.strokes as readonly Paint[]);
  if (prop === 'effects' && 'effects' in node) return simplifyEffects(node.effects as readonly Effect[]);
  if (prop in node) {
    const val = (node as Record<string, unknown>)[prop];
    if (val === figma.mixed) return 'mixed';
    return val;
  }
  return undefined;
}

function handlePropertyChange(node: SceneNode, changedProps: string[]) {
  const prev = snapshot.get(node.id);
  const path = getNodePath(node);
  const key = node.id;

  // Get or create the changelog entry for this node
  let entry = changelog.get(key);
  if (!entry) {
    entry = {
      action: 'MODIFY',
      nodeId: node.id,
      nodeName: node.name,
      nodeType: node.type,
      path,
      properties: {},
      timestamp: Date.now(),
    };
  }

  for (const prop of changedProps) {
    if (!TRACKED_PROPERTIES.has(prop)) continue;

    const currentVal = readCurrentProp(node, prop);
    const prevVal = prev ? (prev as Record<string, unknown>)[prop] : undefined;

    // Skip if value hasn't actually changed from baseline
    if (JSON.stringify(currentVal) === JSON.stringify(prevVal)) {
      // Revert to baseline — remove from properties
      if (entry.properties) delete entry.properties[prop];
      continue;
    }

    if (!entry.properties) entry.properties = {};
    entry.properties[prop] = { from: prevVal, to: currentVal };
    entry.timestamp = Date.now();
  }

  // If no meaningful properties remain, remove the entry
  if (!entry.properties || Object.keys(entry.properties).length === 0) {
    changelog.delete(key);
    return;
  }

  changelog.set(key, entry);
  sendToUI({ type: 'change-added', change: entry });
}

function handleCreate(node: SceneNode) {
  const path = getNodePath(node);
  const state = captureNodeState(node);
  const entry: ChangeEntry = {
    action: 'CREATE',
    nodeId: node.id,
    nodeName: node.name,
    nodeType: node.type,
    path,
    properties: {
      width: state.width,
      height: state.height,
      fills: state.fills,
      x: state.x,
      y: state.y,
      ...(state.characters !== undefined ? { characters: state.characters } : {}),
    },
    timestamp: Date.now(),
  };
  snapshot.set(node.id, state);
  changelog.set(node.id, entry);
  sendToUI({ type: 'change-added', change: entry });
}

function handleDelete(nodeId: string) {
  const prev = snapshot.get(nodeId);
  const entry: ChangeEntry = {
    action: 'DELETE',
    nodeId,
    nodeName: prev?.name ?? 'Unknown',
    nodeType: prev?.type ?? 'UNKNOWN',
    path: 'path' in (prev ?? {}) ? '' : (prev ? `(was in parent ${prev.parentId})` : ''),
    timestamp: Date.now(),
  };
  snapshot.delete(nodeId);
  changelog.set(nodeId, entry);
  sendToUI({ type: 'change-added', change: entry });
}

// ─── Debounce wrapper ─────────────────────────────────────────────────────────

function debouncedPropertyChange(node: SceneNode, props: string[]) {
  const key = node.id;
  const existing = debounceTimers.get(key);
  if (existing) clearTimeout(existing);
  const timer = setTimeout(() => {
    debounceTimers.delete(key);
    handlePropertyChange(node, props);
  }, 500);
  debounceTimers.set(key, timer);
}

// ─── Document change handler ──────────────────────────────────────────────────

function onDocumentChange(event: DocumentChangeEvent) {
  if (!trackingActive) return;

  for (const change of event.documentChanges) {
    if (change.origin === 'REMOTE') continue; // skip remote changes

    if (change.type === 'CREATE') {
      if ('node' in change) handleCreate(change.node as SceneNode);
    } else if (change.type === 'DELETE') {
      if ('node' in change) handleDelete((change.node as SceneNode).id);
    } else if (change.type === 'PROPERTY_CHANGE') {
      if ('node' in change && 'properties' in change) {
        debouncedPropertyChange(change.node as SceneNode, change.properties as string[]);
      }
    }
  }
}

// ─── Communication ────────────────────────────────────────────────────────────

function sendToUI(msg: PluginToUIMessage) {
  figma.ui.postMessage(msg);
}

// ─── Main ─────────────────────────────────────────────────────────────────────

figma.showUI(__html__, { width: 340, height: 600, title: 'Change Logger for AI' });

figma.ui.onmessage = async (msg: UIToPluginMessage) => {
  if (msg.type === 'start-tracking') {
    // Use selected frame or fall back to current page
    const sel = figma.currentPage.selection;
    trackedFrame = sel.length === 1 && sel[0].type === 'FRAME'
      ? sel[0] as FrameNode
      : figma.currentPage;

    snapshot.clear();
    changelog.clear();
    debounceTimers.clear();

    traverseAndSnapshot(trackedFrame);

    trackingActive = true;
    figma.on('documentchange', onDocumentChange);

    const frameName = trackedFrame.type === 'PAGE'
      ? `Page: ${trackedFrame.name}`
      : trackedFrame.name;

    sendToUI({ type: 'tracking-started', frameName, timestamp: Date.now() });

    // Capture before screenshot
    await captureScreenshot(trackedFrame, 'before');

  } else if (msg.type === 'reset') {
    // Stop, clear, restart
    trackingActive = false;
    figma.off('documentchange', onDocumentChange);
    snapshot.clear();
    changelog.clear();
    debounceTimers.clear();
    sendToUI({ type: 'changes-cleared' });

    if (trackedFrame) {
      traverseAndSnapshot(trackedFrame);
      trackingActive = true;
      figma.on('documentchange', onDocumentChange);
      const frameName = trackedFrame.type === 'PAGE'
        ? `Page: ${trackedFrame.name}`
        : trackedFrame.name;
      sendToUI({ type: 'tracking-started', frameName, timestamp: Date.now() });
      await captureScreenshot(trackedFrame, 'before');
    }

  } else if (msg.type === 'capture-after-screenshot') {
    if (trackedFrame) {
      await captureScreenshot(trackedFrame, 'after');
    } else {
      sendToUI({ type: 'error', message: 'No frame is being tracked.' });
    }
  }
};
