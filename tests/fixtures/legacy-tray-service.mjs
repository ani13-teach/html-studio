import http from 'node:http';
import path from 'node:path';
import { writeFile } from 'node:fs/promises';

let active = true;
const token = 'legacy-tray-test-token';
const server = http.createServer(async (req, res) => {
  res.setHeader('Content-Type', 'application/json');
  if (req.method === 'GET' && req.url === '/api/state') {
    return res.end(JSON.stringify({ appId: 'html-studio', token, providers: [], outputDir: process.env.HTML_STUDIO_DATA_DIR, capabilities: { degradationBackground: true }, degradationBusy: active, degradationPlan: { active, completedRounds: 1, rounds: 3, status: active ? 'waiting' : 'stopped' } }));
  }
  if (req.method === 'POST' && req.url === '/api/degradation-plan/stop' && req.headers['x-local-token'] === token) {
    for await (const chunk of req) { void chunk; }
    await writeFile(path.join(process.env.HTML_STUDIO_DATA_DIR, 'legacy-stopped'), 'stopped');
    active = false;
    return res.end(JSON.stringify({ plan: { active: false, status: 'stopped' } }));
  }
  res.writeHead(404);
  res.end('{}');
});
server.listen(Number(process.env.PORT), '127.0.0.1');
