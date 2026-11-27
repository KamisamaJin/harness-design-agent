import { createServer } from 'node:http';
import { networkInterfaces } from 'node:os';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Workbench } from './src/workbench.mjs';
import { closeBrowser } from './src/playtest.mjs';

const project = fileURLToPath(new URL('.', import.meta.url));
const studioPort = port('PORT', 4173);
const previewPort = port('PREVIEW_PORT', 4174);
const previewBind = process.env.PREVIEW_BIND || '0.0.0.0';
const studioOrigin = `http://127.0.0.1:${studioPort}`;
const browserOrigin = `http://127.0.0.1:${previewPort}`;
const previewOrigin = process.env.PREVIEW_ORIGIN
  ? checkedOrigin(process.env.PREVIEW_ORIGIN)
  : `http://${lanAddress()}:${previewPort}`;
const bench = new Workbench({
  root: join(project, 'output', 'runs'),
  origin: previewOrigin,
  browserOrigin,
});

const types = {
  html: 'text/html; charset=utf-8',
  css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  json: 'application/json; charset=utf-8',
  png: 'image/png',
};
const staticFiles = {
  '/': ['index.html', 'html'],
  '/studio.css': ['studio.css', 'css'],
  '/studio.js': ['studio.js', 'js'],
};
const studioHeaders = {
  'Content-Security-Policy': "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; frame-src " + browserOrigin + ' ' + previewOrigin,
};
const prototypeHeaders = {
  'Content-Security-Policy': [
    'sandbox allow-scripts', "default-src 'none'", "script-src 'unsafe-inline'",
    "style-src 'unsafe-inline'", 'img-src data:', 'font-src data:',
    "base-uri 'none'", "form-action 'none'",
  ].join('; '),
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
};

function port(name, fallback) {
  const value = Number(process.env[name] || fallback);
  if (!Number.isInteger(value) || value < 1 || value > 65535) throw new Error(`Invalid ${name}.`);
  return value;
}

function checkedOrigin(value) {
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('PREVIEW_ORIGIN must be an HTTP or HTTPS origin.');
  }
  return url.origin;
}

function lanAddress() {
  if (previewBind === '127.0.0.1') return '127.0.0.1';
  const interfaces = networkInterfaces();
  const groups = [interfaces.en0, interfaces.en1, ...Object.values(interfaces)];
  return groups.flatMap((group) => group || []).find((entry) => entry.family === 'IPv4' && !entry.internal)?.address || '127.0.0.1';
}

function reply(response, status, type, body, headers = {}) {
  response.writeHead(status, {
    'Content-Type': types[type] || 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...headers,
  });
  response.end(response.req.method === 'HEAD' ? undefined : body);
}

function json(response, status, value) {
  return reply(response, status, 'json', JSON.stringify(value));
}

async function sendFile(response, file, type, headers) {
  const data = await readFile(file).catch((error) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (!data) return reply(response, 404, 'text', '找不到这个页面。');
  return reply(response, 200, type, data, headers);
}

async function readBrief(request) {
  const buffers = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    if (length > 20_000) throw new Error('请输入不超过 4000 字的需求。');
    buffers.push(chunk);
  }
  const { brief } = JSON.parse(Buffer.concat(buffers).toString('utf8'));
  if (typeof brief !== 'string' || !brief.trim() || brief.length > 4000) throw new Error('请输入 1–4000 字的需求。');
  return brief;
}

async function studio(request, response) {
  const localHosts = new Set([`127.0.0.1:${studioPort}`, `localhost:${studioPort}`]);
  if (!localHosts.has(request.headers.host)) return reply(response, 403, 'text', 'Studio is loopback only.');
  const { pathname } = new URL(request.url, studioOrigin);
  if (request.method === 'POST' && pathname === '/api/runs') {
    const origin = request.headers.origin;
    if (origin && origin !== `http://${request.headers.host}`) return json(response, 403, { error: 'Origin not allowed.' });
    if (!request.headers['content-type']?.startsWith('application/json')) return json(response, 415, { error: 'Expected JSON.' });
    let brief;
    try { brief = await readBrief(request); }
    catch (error) { return json(response, 400, { error: error.message }); }
    const run = await bench.start(brief);
    if (!run) return json(response, 409, { error: '另一个原型正在生成，请等它结束。' });
    return json(response, 202, bench.publicReport(run));
  }
  if (!['GET', 'HEAD'].includes(request.method)) return reply(response, 405, 'text', 'Method not allowed.');
  if (pathname === '/favicon.ico') return reply(response, 204, 'text', '');
  const resource = Object.hasOwn(staticFiles, pathname) && staticFiles[pathname];
  if (resource) return sendFile(response, join(project, 'public', resource[0]), resource[1], studioHeaders);
  const report = pathname.match(/^\/api\/runs\/([a-f0-9-]{36})(?:\/play\/(\d+)\.png)?$/);
  if (report) {
    const run = await bench.find(report[1]);
    if (!run) return json(response, 404, { error: '找不到这次生成。' });
    if (!report[2]) return json(response, 200, bench.publicReport(run));
    if (run.plays.some(({ number }) => number === Number(report[2]))) {
      return sendFile(response, join(bench.folder(run.id), `play-${Number(report[2])}.png`), 'png');
    }
  }
  return reply(response, 404, 'text', '找不到这个页面。');
}

async function preview(request, response) {
  if (!['GET', 'HEAD'].includes(request.method)) return reply(response, 405, 'text', 'Method not allowed.');
  const { pathname } = new URL(request.url, browserOrigin);
  if (pathname === '/favicon.ico') return reply(response, 204, 'text', '');
  const published = pathname.match(/^\/p\/([a-f0-9-]{36})\/?$/);
  const draft = request.socket.remoteAddress === '127.0.0.1' && pathname.match(/^\/draft\/([a-f0-9-]{36})\/(\d+)\/?$/);
  const id = (published || draft)?.[1];
  if (id) {
    const run = await bench.find(id);
    const revision = published ? run?.result?.revision : Number(draft[2]);
    if (run?.revisions.some((item) => item.number === revision)) {
      return sendFile(response, join(bench.folder(run.id), `revision-${revision}.html`), 'html', prototypeHeaders);
    }
  }
  return reply(response, 404, 'text', '找不到这个原型。');
}

function listen(handler, host, port) {
  const server = createServer((request, response) => {
    handler(request, response).catch((error) => {
      console.error(error);
      if (!response.headersSent) json(response, 500, { error: '服务暂时无法处理这次请求。' });
      else response.end();
    });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => { server.removeListener('error', reject); resolve(server); });
  });
}

const previewServer = await listen(preview, previewBind, previewPort);
const studioServer = await listen(studio, '127.0.0.1', studioPort).catch((error) => {
  previewServer.close();
  throw error;
});
console.log(`Design Agent: ${studioOrigin}`);
console.log(`Mobile previews: ${previewOrigin}`);
for (const event of ['SIGINT', 'SIGTERM']) {
  process.once(event, async () => {
    bench.active?.controller.abort();
    studioServer.close();
    previewServer.close();
    await closeBrowser();
  });
}
