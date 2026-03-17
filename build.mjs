import * as esbuild from 'esbuild';
import fs from 'fs';
import path from 'path';

const watch = process.argv.includes('--watch');

// Ensure dist exists
fs.mkdirSync('dist', { recursive: true });

async function build() {
  // Build plugin sandbox code
  await esbuild.build({
    entryPoints: ['src/plugin.ts'],
    bundle: true,
    outfile: 'dist/plugin.js',
    target: 'es6',
    platform: 'browser',
    logLevel: 'info',
  });

  // Build UI code (inline into HTML)
  const uiResult = await esbuild.build({
    entryPoints: ['src/ui.tsx'],
    bundle: true,
    write: false,
    target: 'es6',
    platform: 'browser',
    jsx: 'transform',
    jsxFactory: 'h',
    jsxFragment: 'Fragment',
    logLevel: 'info',
  });

  // Inject the plugin directory path so the UI can show the correct launch command
  const pluginDir = process.cwd().replace(/\\/g, '\\\\');
  const js = uiResult.outputFiles[0].text.replace('PLUGIN_DIR_PLACEHOLDER', pluginDir);

  const html = `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
</head>
<body>
  <div id="app"></div>
  <script>${js}</script>
</body>
</html>`;

  fs.writeFileSync('dist/ui.html', html, 'utf-8');
  console.log('[build] dist/ui.html written');
}

if (watch) {
  // Simple watch mode — rebuild on file changes
  const { default: chokidar } = await import('chokidar').catch(() => {
    console.warn('chokidar not available, using esbuild watch instead');
    return { default: null };
  });

  if (chokidar) {
    await build();
    console.log('[watch] Watching src/...');
    chokidar.watch('src').on('change', async (file) => {
      console.log(`[watch] Changed: ${file}`);
      await build().catch(console.error);
    });
  } else {
    // Fallback: just use esbuild's own watch for plugin code
    const ctx = await esbuild.context({
      entryPoints: ['src/plugin.ts'],
      bundle: true,
      outfile: 'dist/plugin.js',
      target: 'es2020',
      platform: 'browser',
    });
    await ctx.watch();
    await build();
    console.log('[watch] esbuild watching plugin.ts only (install chokidar for full watch)');
  }
} else {
  await build();
}
