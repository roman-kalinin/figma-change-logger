export interface NodeState {
  id: string;
  name: string;
  type: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  fills?: string;
  strokes?: string;
  strokeWeight?: number;
  opacity?: number;
  cornerRadius?: number | typeof figma.mixed;
  characters?: string;
  fontSize?: number | typeof figma.mixed;
  fontName?: FontName | typeof figma.mixed;
  lineHeight?: LineHeight | typeof figma.mixed;
  letterSpacing?: LetterSpacing | typeof figma.mixed;
  textAlignHorizontal?: string;
  visible?: boolean;
  rotation?: number;
  layoutMode?: string;
  primaryAxisAlignItems?: string;
  counterAxisAlignItems?: string;
  itemSpacing?: number;
  paddingLeft?: number;
  paddingRight?: number;
  paddingTop?: number;
  paddingBottom?: number;
  effects?: string;
  parentId?: string;
  childrenIds?: string[];
}

export interface ChangeEntry {
  action: 'MODIFY' | 'CREATE' | 'DELETE';
  nodeId: string;
  nodeName: string;
  nodeType: string;
  path: string;
  properties?: Record<string, { from?: unknown; to?: unknown } | unknown>;
  timestamp: number;
}

export interface ChangelogPayload {
  timestamp: string;
  source_frame: string;
  screenshots: {
    before?: string;
    after?: string;
    before_file?: string;
    after_file?: string;
    frame_dimensions?: { width: number; height: number };
  };
  changes: Array<{
    action: string;
    node_id?: string;
    node_name: string;
    node_type: string;
    path: string;
    properties?: Record<string, unknown>;
  }>;
}

// Messages from plugin to UI
export type PluginToUIMessage =
  | { type: 'tracking-started'; frameName: string; timestamp: number }
  | { type: 'change-added'; change: ChangeEntry }
  | { type: 'changes-cleared' }
  | { type: 'screenshot-captured'; which: 'before' | 'after'; base64: string; width: number; height: number }
  | { type: 'error'; message: string };

// Messages from UI to plugin
export type UIToPluginMessage =
  | { type: 'start-tracking' }
  | { type: 'reset' }
  | { type: 'capture-after-screenshot' }
  | { type: 'get-changelog' };
