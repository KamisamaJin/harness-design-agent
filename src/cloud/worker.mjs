import { Buffer } from 'node:buffer';
import { timingSafeEqual } from 'node:crypto';
import { reportId, readString } from '../design-tools.mjs';
import { prototypeHeaders } from '../prototype.mjs';
import { getStore } from './store.mjs';

export { StudioStore } from './store.mjs';
export { Generation } from './generation.mjs';

const encoder = new TextEncoder();
const headers = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'X-Robots-Tag': 'noindex, nofollow',
};

function data(value, status, cors) {
  return Response.json(value, { status, headers: { ...headers, ...cors } });
}

function isAuthorized(request, secret) {
  const expectedKey = secret?.trim();
  const supplied = request.headers.get('Authorization') || '';
  if (!expectedKey || supplied.length !== expectedKey.length + 7) return false;
  const actual = encoder.encode(supplied);
  const expected = encoder.encode(`Bearer ${expectedKey}`);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

async function start(request, env, store, cors, parentId) {
  if (!request.headers.get('Content-Type')?.startsWith('application/json')) {
    return data({ error: '需要 JSON 格式的需求。' }, 415, cors);
  }
  let brief;
  try {
    const body = await request.text();
    if (body.length > 20_000) throw new Error('Too long');
    const input = JSON.parse(body);
    brief = readString(input?.brief, 'brief', 4000);
  } catch {
    return data({ error: '请输入 1–4000 字的需求。' }, 400, cors);
  }
  let parent;
  let base;
  let baseHtml = null;
  if (parentId !== undefined) {
    if (typeof parentId !== 'string' || !reportId.test(parentId)) {
      return data({ error: '找不到要迭代的版本。' }, 400, cors);
    }
    parent = await store.getReport(parentId);
    base = parent?.revisions?.find(({ number }) => number === parent.result?.revision);
    if (parent?.status !== 'completed' || !base) {
      return data({ error: '请选择一个已发布的版本继续迭代。' }, 409, cors);
    }
    baseHtml = await store.getDraft(parentId, base.number);
    if (!baseHtml) return data({ error: '找不到要迭代的原型。' }, 404, cors);
  }
  const run = {
    id: crypto.randomUUID(), brief, status: 'running', createdAt: new Date().toISOString(),
    revisions: base ? [base] : [], plays: [], events: [], result: null,
    ...(parent ? { parentId, baseRevision: base.number, originalBrief: parent.originalBrief || parent.brief } : {}),
  };
  const rate = await store.start(run, Math.max(1, Number(env.DAILY_RUN_LIMIT) || 8), baseHtml);
  if (rate === 'busy') return data({ error: '另一个原型正在生成，请稍后重试。' }, 409, cors);
  if (rate === 'quota') return data({ error: '今天的生成次数已用完。' }, 429, cors);
  try {
    await env.GENERATOR.create({ id: run.id, params: { id: run.id, brief, parentId: parentId ?? null } });
  } catch (error) {
    console.error('Workflow start', error.message);
    await store.finish(run.id, '云端任务未能启动。');
    return data({ error: '云端任务未能启动。' }, 503, cors);
  }
  return data(run, 202, cors);
}

async function report(env, store, id) {
  const run = await store.getReport(id);
  if (run?.status !== 'running') return run;
  let state;
  try {
    const instance = await env.GENERATOR.get(id);
    state = await instance.status();
  } catch {
    return run;
  }
  if (!['complete', 'errored', 'terminated'].includes(state?.status)) return run;
  await store.finish(id, '云端任务已结束，尚无经过验证的发布版本。');
  return store.getReport(id);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const store = getStore(env);
    const published = url.pathname.match(/^\/p\/([a-f0-9-]{36})\/?$/);
    if (published && ['GET', 'HEAD'].includes(request.method)) {
      const html = await store.getPublished(published[1]);
      if (html) return new Response(request.method === 'HEAD' ? null : html, { headers: {
        ...headers, ...prototypeHeaders, 'Content-Type': 'text/html; charset=utf-8',
      } });
    }
    if (url.pathname === '/health' && request.method === 'GET') return data({ ok: true, iteration: true }, 200);
    if (!url.pathname.startsWith('/api/')) return data({ error: '找不到页面。' }, 404);

    const origin = request.headers.get('Origin');
    if (origin && origin !== env.PAGES_ORIGIN) return data({ error: 'Origin not allowed.' }, 403);
    const cors = {
      'Access-Control-Allow-Origin': env.PAGES_ORIGIN,
      'Access-Control-Allow-Headers': 'Authorization, Content-Type',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Vary': 'Origin',
    };
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (!isAuthorized(request, env.STUDIO_ACCESS_KEY)) return data({ error: '访问口令不正确。' }, 401, cors);
    if (request.method === 'POST' && url.pathname === '/api/runs') return start(request, env, store, cors);
    const iteration = url.pathname.match(/^\/api\/runs\/([^/]+)\/iterate$/);
    if (request.method === 'POST' && iteration) return start(request, env, store, cors, iteration[1]);

    const route = url.pathname.match(/^\/api\/runs\/([^/]+)(?:\/play\/(\d+)\.jpg)?$/);
    if (request.method === 'GET' && route && reportId.test(route[1])) {
      if (route[2]) {
        const shot = await store.getScreenshot(route[1], Number(route[2]));
        if (shot) return new Response(Buffer.from(shot, 'base64'), { headers: {
          ...headers, ...cors, 'Content-Type': 'image/jpeg',
        } });
      } else {
        const run = await report(env, store, route[1]);
        if (run?.result) run.result.url = new URL(`/p/${run.id}/`, url.origin).href;
        if (run) return data(run, 200, cors);
      }
    }
    return data({ error: '找不到这次生成。' }, 404, cors);
  },
};
