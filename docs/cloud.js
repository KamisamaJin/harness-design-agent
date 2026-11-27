import { apiOrigin } from './cloud-config.js';

const get = (id) => document.getElementById(id);
const form = get('generator');
const requirement = get('requirement');
const key = get('access-key');
const button = form.querySelector('button');
const status = get('cloud-status');
const error = get('cloud-error');
const url = new URL(location.href);
const preset = url.searchParams.get('run');
let resumeId = /^[a-f0-9-]{36}$/.test(preset || '') ? preset : null;
let pollTimer;
let pollingErrors = 0;

function say(element, message) {
  element.textContent = message || '';
  element.hidden = !message;
}

function updateForm(busy) {
  button.disabled = busy;
  key.readOnly = busy;
  requirement.readOnly = busy;
  requirement.required = !resumeId;
  button.textContent = busy ? '正在生成…' : resumeId ? '查看进度' : '开始生成 ↗';
}

async function request(path, options = {}) {
  const response = await fetch(new URL(path, apiOrigin), {
    ...options,
    cache: 'no-store',
    headers: { ...options.headers, Authorization: `Bearer ${key.value.trim()}` },
  });
  const body = await response.json().catch(() => null);
  if (!response.ok || !body) {
    throw Object.assign(new Error(body?.error || '云端服务响应异常。'), { status: response.status });
  }
  return body;
}

function remember(id) {
  resumeId = id;
  if (id) url.searchParams.set('run', id);
  else url.searchParams.delete('run');
  history.replaceState(null, '', url);
}

const eventNames = {
  save_prototype: '保存草稿',
  revise_prototype: '修改原型',
  play_prototype: '触屏试玩',
  publish_preview: '发布预览',
};

function render(run) {
  const revision = run.result
    ? run.revisions.find(({ number }) => number === run.result.revision)
    : run.revisions.at(-1);
  get('cloud-report').hidden = !run.events.length;
  if (revision) {
    say(get('result-title'), revision.title);
    say(get('result-note'), run.result?.summary || revision.change);
  }
  const items = run.events.slice(-8).map((event) => {
    const item = document.createElement('li');
    item.textContent = [eventNames[event.tool] || 'Agent 操作', event.label, event.status === 'retry' ? '待修正' : '']
      .filter(Boolean).join(' · ');
    return item;
  });
  get('cloud-events').replaceChildren(...items);
  if (run.result?.url) {
    const published = new URL(run.result.url);
    if (published.origin !== apiOrigin || !published.pathname.startsWith('/p/')) return;
    const frame = get('demo-frame');
    if (frame.src !== published.href) frame.src = published.href;
    frame.title = revision?.title || '新生成的手机原型';
    get('demo-caption').textContent = '在上方操作新生成的原型，或全屏试玩。';
    const link = get('open-cloud-preview');
    link.href = published.href;
    link.hidden = false;
  }
}

async function poll(id) {
  try {
    const run = await request(`/api/runs/${id}`);
    pollingErrors = 0;
    say(error, '');
    if (!requirement.value.trim()) requirement.value = run.brief;
    render(run);
    if (run.status === 'running') {
      say(status, 'Agent 正在生成和试玩。你可以稍后用此页面链接查看进度。');
      pollTimer = setTimeout(() => poll(id), 2400);
      return;
    }
    resumeId = null;
    updateForm(false);
    if (run.result) say(status, '已发布。可以在手机预览中试玩。');
    else { say(status, ''); say(error, run.error || '这次生成未完成。'); }
  } catch (failure) {
    if (!failure.status && ++pollingErrors < 4) {
      say(status, '连接暂时中断，正在重新连接。');
      pollTimer = setTimeout(() => poll(id), 4000);
      return;
    }
    say(status, '');
    say(error, failure.message || '无法读取云端进度。');
    if (failure.status === 404) remember(null);
    updateForm(false);
  }
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  clearTimeout(pollTimer);
  say(error, '');
  updateForm(true);
  if (resumeId) {
    await poll(resumeId);
    return;
  }
  say(status, '正在提交需求。');
  try {
    const run = await request('/api/runs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ brief: requirement.value.trim() }),
    });
    say(get('result-title'), '');
    say(get('result-note'), '');
    get('cloud-report').hidden = true;
    get('open-cloud-preview').hidden = true;
    remember(run.id);
    await poll(run.id);
  } catch (failure) {
    say(status, '');
    say(error, failure.message || '暂时无法提交需求。');
    updateForm(false);
  }
});

updateForm(false);
