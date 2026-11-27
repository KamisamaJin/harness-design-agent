const byId = (id) => document.getElementById(id);
const brief = byId('brief');
const submit = byId('submit');
const formMessage = byId('form-message');
const frame = byId('prototype');
const shareLink = byId('share-link');
let running = false;
let submitting = false;
let pollTimer;

function updateForm() {
  byId('length').textContent = `${brief.value.length} / 4000`;
  submit.disabled = running || submitting || !brief.value.trim();
}

function tell(element, message) {
  element.textContent = message || '';
  element.hidden = !message;
}

function node(tag, content, className) {
  const element = document.createElement(tag);
  if (content) element.textContent = content;
  if (className) element.className = className;
  return element;
}

function eventLabel(event) {
  const names = {
    save_prototype: '保存草稿',
    revise_prototype: '修改原型',
    play_prototype: '浏览器试玩',
    publish_preview: '发布预览',
  };
  return names[event.tool] || event.tool;
}

function renderEvents(run) {
  const list = byId('events');
  list.replaceChildren();
  if (!run.events.length) list.append(node('li', run.agentNote || 'Agent 正在理解需求并尝试交互方向。', 'waiting'));
  let playIndex = 0;
  let revisionIndex = 0;
  for (const event of run.events) {
    const item = node('li');
    const marker = node('span', '', `event-dot ${event.status}`);
    marker.setAttribute('aria-hidden', 'true');
    const title = node('strong', eventLabel(event));
    item.append(marker, title);
    let label = event.label;
    if (event.tool === 'play_prototype' && event.status !== 'running' && !event.error) {
      const play = run.plays[playIndex++];
      if (play) {
        const outcome = play.trace.findLast(({ kind }) => kind === 'expect')?.text;
        const description = outcome || (play.trace.length ? play.name : '查看首屏');
        label = `版本 ${play.revision} · ${description}`;
      }
    } else if (['save_prototype', 'revise_prototype'].includes(event.tool) && event.status === 'completed') {
      const revision = run.revisions[revisionIndex++];
      if (revision) label = `版本 ${revision.number} · ${revision.title}`;
    }
    if (label) item.append(node('span', label, 'event-label'));
    if (event.status === 'retry') {
      item.append(node('span', event.error || '发现待处理问题', 'event-note'));
    }
    list.append(item);
  }
}

function renderPlays(run) {
  byId('evidence').hidden = !run.plays.length;
  byId('evidence-label').textContent = `试玩记录（${run.plays.length}）`;
  const plays = run.plays.map((play) => {
    const container = node('div', '', 'play');
    const link = node('a');
    link.href = `/api/runs/${run.id}/play/${play.number}.png`;
    link.target = '_blank';
    link.rel = 'noopener';
    const image = node('img');
    image.src = link.href;
    image.loading = 'lazy';
    image.alt = `${play.name}的试玩截图`;
    link.append(image);
    const details = node('div');
    const status = play.passed ? play.verified ? '任务通过' : '已查看' : '需要修正';
    details.append(node('strong', play.name), node('p', `版本 ${play.revision} · ${play.width}px · ${status}`));
    if (play.trace.length) {
      const actions = node('ol');
      const labels = { tap: '点击', fill: '输入', select: '选择', press: '按键', expect: '看到', wait: '等待', scroll: '滚动' };
      for (const step of play.trace) {
        const action = labels[step.kind] || step.kind;
        const target = step.text || step.selector || '';
        actions.append(node('li', `${action} ${target}${step.passed ? '' : '（未通过）'}`));
      }
      details.append(actions);
    }
    container.append(link, details);
    return container;
  });
  byId('plays').replaceChildren(...plays);
}

function renderRun(run) {
  running = run.status === 'running';
  updateForm();
  byId('run').hidden = false;
  const status = byId('status');
  status.dataset.state = run.status;
  status.textContent = { running: '进行中', completed: '已发布', failed: '未完成' }[run.status];
  tell(byId('run-error'), run.error);
  renderEvents(run);
  renderPlays(run);

  const revision = run.result
    ? run.revisions.find(({ number }) => number === run.result.revision)
    : run.revisions.at(-1);
  byId('decision').hidden = !revision;
  if (revision) {
    byId('prototype-title').textContent = revision.title;
    byId('idea').textContent = revision.idea;
    tell(byId('summary'), run.result?.summary || revision.change);
    byId('revision-history').hidden = run.revisions.length < 2;
    byId('change-list').replaceChildren(...run.revisions.map((entry) => node('li', `版本 ${entry.number} · ${entry.change}`)));
    byId('assumptions').hidden = !revision.assumptions.length;
    byId('assumption-list').replaceChildren(...revision.assumptions.map((assumption) => node('li', assumption)));
  }
  tell(byId('revision'), revision && `版本 ${revision.number}`);
  if (run.previewUrl && frame.src !== run.previewUrl) frame.src = run.previewUrl;
  frame.hidden = !run.previewUrl;
  byId('empty-preview').hidden = !!run.previewUrl;
  byId('share').hidden = !run.result;
  if (run.result) {
    shareLink.value = run.result.url;
    byId('open-link').href = run.result.url;
  }
}

async function loadRun(id, restoreBrief = false) {
  clearTimeout(pollTimer);
  try {
    const response = await fetch(`/api/runs/${id}`);
    const run = await response.json();
    if (!response.ok) throw new Error(run.error);
    if (restoreBrief) brief.value = run.brief;
    tell(formMessage, '');
    renderRun(run);
    if (running) pollTimer = setTimeout(() => loadRun(id), 900);
  } catch (error) {
    tell(formMessage, error.message || '暂时无法读取生成进度。');
    if (running) pollTimer = setTimeout(() => loadRun(id), 2500);
  }
}

brief.addEventListener('input', updateForm);
byId('brief-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (running || submitting || !brief.value.trim()) return;
  submitting = true;
  updateForm();
  tell(formMessage, '');
  try {
    const response = await fetch('/api/runs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ brief: brief.value }),
    });
    const run = await response.json();
    if (!response.ok) throw new Error(run.error);
    history.replaceState(null, '', `/?run=${run.id}`);
    renderRun(run);
    loadRun(run.id);
  } catch (error) {
    tell(formMessage, error.message || '暂时无法提交需求。');
  } finally {
    submitting = false;
    updateForm();
  }
});

byId('copy-link').addEventListener('click', async () => {
  const button = byId('copy-link');
  try {
    await navigator.clipboard.writeText(shareLink.value);
    button.textContent = '已复制';
    setTimeout(() => { button.textContent = '复制'; }, 1800);
  } catch {
    shareLink.focus();
    shareLink.select();
  }
});

const initialRun = new URLSearchParams(location.search).get('run');
if (initialRun && /^[a-f0-9-]{36}$/.test(initialRun)) loadRun(initialRun, true);
updateForm();
