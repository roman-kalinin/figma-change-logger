import { createServer } from 'http';
import { writeFileSync, mkdirSync } from 'fs';
import { join } from 'path';

const PORT = 9500;
const OUTPUT_DIR = process.cwd();
const OUTPUT_FILE = join(OUTPUT_DIR, 'figma-changes.json');
const SCREENSHOTS_DIR = join(OUTPUT_DIR, 'figma-screenshots');

mkdirSync(SCREENSHOTS_DIR, { recursive: true });

const server = createServer((req, res) => {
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
    req.on('data', (chunk: Buffer) => (body += chunk));
    req.on('end', () => {
      try {
        const payload = JSON.parse(body);
        const timestamp = new Date().toISOString().replace(/[:.]/g, '-');

        if (payload.screenshots) {
          if (payload.screenshots.before) {
            const beforeData = (payload.screenshots.before as string).replace(/^data:image\/png;base64,/, '');
            const beforeFile = `before-${timestamp}.png`;
            writeFileSync(join(SCREENSHOTS_DIR, beforeFile), Buffer.from(beforeData, 'base64'));
            payload.screenshots.before_file = `figma-screenshots/${beforeFile}`;
            delete payload.screenshots.before;
            console.log(`  Saved before screenshot: ${beforeFile}`);
          }
          if (payload.screenshots.after) {
            const afterData = (payload.screenshots.after as string).replace(/^data:image\/png;base64,/, '');
            const afterFile = `after-${timestamp}.png`;
            writeFileSync(join(SCREENSHOTS_DIR, afterFile), Buffer.from(afterData, 'base64'));
            payload.screenshots.after_file = `figma-screenshots/${afterFile}`;
            delete payload.screenshots.after;
            console.log(`  Saved after screenshot: ${afterFile}`);
          }
        }

        writeFileSync(OUTPUT_FILE, JSON.stringify(payload, null, 2), 'utf-8');
        const changeCount = payload.changes?.length ?? 0;
        console.log(`[${new Date().toLocaleTimeString()}] Changelog saved: ${changeCount} changes`);

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          status: 'ok',
          file: OUTPUT_FILE,
          screenshots: SCREENSHOTS_DIR,
          changes: changeCount,
        }));
      } catch (err) {
        // Fallback: write raw body
        writeFileSync(OUTPUT_FILE, body, 'utf-8');
        console.log(`[${new Date().toLocaleTimeString()}] Saved raw payload (${body.length} bytes)`);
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
  console.log(`\nFigma Change Logger Bridge`);
  console.log(`  Listening on: http://localhost:${PORT}`);
  console.log(`  Changelog:    ${OUTPUT_FILE}`);
  console.log(`  Screenshots:  ${SCREENSHOTS_DIR}\n`);
});
