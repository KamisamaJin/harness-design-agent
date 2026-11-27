import { randomUUID, createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { runCodex } from './codex.mjs';
import { playtest } from './playtest.mjs';

const instructions = `
You are the mobile UX designer and prototype implementer in this workbench. The user's whole brief is the input. Do not ask follow-up questions. Work in the user's language where possible. Interpret the brief as the design goal, and simulate unknown facts. Use only the supplied workbench tools and a final recap.

Find one concrete moment when someone would use the phone, and one reason they might get stuck. A conventional implementation is a useful comparison. Look for a change in who does an action, when it happens, what information the person can act on, or what choices the phone can offer. Borrow useful interaction mechanisms across domains when they fit. Make the design idea visible in an actual decision or outcome in the prototype. The order, number of drafts, scope of exploration, and visual style are up to you.

Create a self-contained HTML document using inline CSS and JavaScript. No external resources, network dependencies, or real actions. Use semantic HTML, readable type, distinct visual hierarchy, accessible controls, responsive flow, visible feedback, thumb-friendly targets, and a mobile viewport meta tag. Keep the implementation compact and focus on the interactions that demonstrate the idea. For consequential simulation assumptions, consider a small accessible scenario switcher or use the startup query parameter "scenario" in the HTML. Provide representative data, state changes, and a way to retry or recover when relevant.

Actually play the prototype using play_prototype. Treat screenshots, layout and action traces as evidence. Improve the design in response to something concrete that you observe, then replay affected interactions on the revision. Use revise_prototype for local source edits. Use an actual touch action followed by an assertion of the visible outcome, and exercise an important exception when the brief has one. A good main path can coexist with a failed idea or an earlier draft. The workbench will publish only a particular revision with a passing interactive playtest. Once you have a convincing tested revision, call publish_preview, then give a brief recap. Keep intermediate prose short.
`.trim();

const string = { type: 'string' };
const integer = { type: 'integer' };
function object(properties, required = Object.keys(properties)) {
  return { type: 'object', properties, required, additionalProperties: false };
}
function tool(name, description, inputSchema) {
  return { type: 'function', name, description, inputSchema };
}
const steps = {
  type: 'array',
  maxItems: 12,
  items: object({
    kind: { enum: ['tap', 'fill', 'select', 'press', 'expect', 'scroll', 'wait'] },
    text: string, role: string, selector: string, exact: { type: 'boolean' },
    value: string, y: integer, ms: integer,
  }, ['kind']),
};
const tools = [
  tool('save_prototype',
    'Save an isolated revision of a complete standalone mobile HTML document, with its interaction idea, consequential assumptions and what changed. Serves it to play_prototype immediately.',
    object({ title: string, idea: string, change: string, assumptions: { type: 'array', items: string }, html: string })),
  tool('revise_prototype',
    'Save a new revision based on exact unique source replacements, without resending the whole HTML. Each find string must occur exactly once at the time it is applied. The original stays available.',
    object({ revision: integer, change: string, edits: { type: 'array', maxItems: 12, items: object({ find: string, replace: string }) } })),
  tool('play_prototype',
    'Open a fresh touch browser on a saved revision and return a real mobile screenshot, visible text, layout and step trace. An empty steps array inspects the initial view. Use kind tap/fill/select/press/expect with an exact text and optional accessible role, or a CSS selector. Use value for fill/select/press, y for scroll and ms (up to 1800) for wait. An optional scenario is passed to the HTML as a startup query parameter. For publication, play a meaningful touch path with a visible outcome assertion after the action.',
    object({ revision: integer, name: string, scenario: string, width: integer, steps }, ['revision', 'name', 'steps'])),
  tool('publish_preview',
    'Publish a specific revision that has a passing interactive playtest, and return a shareable phone URL. Use once, when ready to hand off.',
    object({ revision: integer, summary: string })),
];

const reportFile = 'run.json';
const reportId = /^[0-9a-f-]{36}$/;
const maxHtml = 180_000;

function readString(value, name, max, optional = false) {
  if (optional && value === undefined) return '';
  if (typeof value !== 'string' || value.length > max || (!optional && !value.trim())) {
    throw new Error(`${name} must be a string with at most ${max} characters.`);
  }
  return value.trim();
}

function readSteps(input) {
  if (!Array.isArray(input) || input.length > 12) throw new Error('Provide up to 12 playtest steps.');
  return input.map((step) => {
    if (step.kind === 'wait' && Number.isInteger(step.ms) && step.ms >= 0 && step.ms <= 1800) {
      return { kind: 'wait', ms: step.ms };
    }
    if (step.kind === 'scroll' && Number.isInteger(step.y) && Math.abs(step.y) <= 2400) {
      return { kind: 'scroll', y: step.y };
    }
    if (!['tap', 'fill', 'select', 'press', 'expect'].includes(step.kind)) {
      throw new Error('Invalid playtest action or wait / scroll values.');
    }
    const selector = readString(step.selector, 'selector', 280, true);
    const target = selector ? { selector } : {
      text: readString(step.text, 'text', 240),
      role: readString(step.role, 'role', 40, true),
      exact: step.exact !== false,
    };
    const value = ['fill', 'select', 'press'].includes(step.kind) ? {
      value: readString(step.value, 'value', 1000, true),
    } : {};
    return { kind: step.kind, ...target, ...value };
  });
}

export class Workbench {
  constructor({ root, origin, browserOrigin, timeoutMs = 300_000 }) {
    this.root = root;
    this.origin = origin;
    this.browserOrigin = browserOrigin;
    this.timeoutMs = timeoutMs;
    this.active = null;
  }

  folder(id) {
    if (!reportId.test(id)) throw new Error('Invalid run id.');
    return join(this.root, id);
  }

  async find(id) {
    if (this.active?.run.id === id) return this.active.run;
    if (!reportId.test(id)) return null;
    const file = await readFile(join(this.folder(id), reportFile), 'utf8').catch((error) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (!file) return null;
    const run = JSON.parse(file);
    if (run.status === 'running') return { ...run, status: 'failed', error: '服务重启前生成未完成。' };
    return run;
  }

  async persist(run) {
    const file = join(this.folder(run.id), reportFile);
    await writeFile(file + '.tmp', JSON.stringify(run, null, 2));
    await rename(file + '.tmp', file);
  }

  publicReport(run) {
    const result = run.result && {
      ...run.result,
      url: new URL(`/p/${run.id}/`, this.origin).href,
    };
    const latest = run.revisions.at(-1);
    const previewPath = result ? `/p/${run.id}/` : latest ? `/draft/${run.id}/${latest.number}/` : null;
    return {
      ...run, result,
      previewUrl: previewPath && new URL(previewPath, this.browserOrigin).href,
    };
  }

  async start(input) {
    const brief = readString(input, '需求', 4000);
    if (this.active) return null;
    const run = {
      id: randomUUID(), brief, status: 'running', createdAt: new Date().toISOString(),
      revisions: [], plays: [], events: [], result: null,
    };
    const controller = new AbortController();
    this.active = { run, controller };
    try {
      await mkdir(this.folder(run.id), { recursive: true });
      await this.persist(run);
    } catch (error) {
      this.active = null;
      throw error;
    }
    this.execute(run, controller).catch(console.error);
    return run;
  }

  async execute(run, controller) {
    let calls = 0;
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      await runCodex({
        brief: run.brief, instructions, tools, signal: controller.signal,
        onMessage: (text) => { run.agentNote = text.slice(0, 2400); },
        callTool: async (name, input) => {
          if (++calls > 28) throw new Error('The workbench tool-call budget is exhausted.');
          controller.signal.throwIfAborted();
          const event = {
            tool: name, at: new Date().toISOString(), status: 'running',
            label: input?.title || input?.name || (input?.revision ? `版本 ${input.revision}` : ''),
          };
          event.label = String(event.label).slice(0, 100);
          run.events.push(event);
          try {
            const output = await this.handle(run, name, input, controller.signal);
            event.status = 'completed';
            if (output.value?.passed === false) event.status = 'retry';
            return output;
          } catch (error) {
            event.status = 'retry';
            event.error = String(error.message).slice(0, 200);
            throw error;
          } finally {
            await this.persist(run);
          }
        },
      });
      if (!run.result) throw new Error('Agent 结束了生成，尚无经过试玩验证的发布版本。');
      run.status = 'completed';
    } catch (error) {
      run.status = run.result ? 'completed' : 'failed';
      if (!run.result) run.error = String(error.message).slice(0, 950);
    } finally {
      clearTimeout(timeout);
      run.finishedAt = new Date().toISOString();
      try { await this.persist(run); }
      finally { if (this.active?.run === run) this.active = null; }
    }
  }

  async handle(run, name, input, signal) {
    if (run.result) throw new Error('This run has already published its final version.');
    if (name === 'save_prototype') return this.save(run, input);
    if (name === 'revise_prototype') return this.revise(run, input);
    if (name === 'play_prototype') return this.play(run, input, signal);
    if (name === 'publish_preview') return this.publish(run, input);
    throw new Error('Unknown workbench tool.');
  }

  async save(run, input) {
    const html = readString(input.html, 'html', maxHtml);
    if (!/^<!doctype html>/i.test(html) || !/<meta[^>]+name=["']viewport["']/i.test(html)) {
      throw new Error('HTML needs <!doctype html> and a viewport meta tag.');
    }
    const digest = createHash('sha256').update(html).digest('hex');
    if (run.revisions.some((revision) => revision.digest === digest)) throw new Error('These exact HTML bytes are already saved.');
    const revision = {
      number: run.revisions.length + 1,
      title: readString(input.title, 'title', 120),
      idea: readString(input.idea, 'idea', 1000),
      change: readString(input.change, 'change', 1000),
      assumptions: Array.isArray(input.assumptions)
        ? input.assumptions.slice(0, 8).map((a) => readString(a, 'assumption', 320)) : [],
      digest,
    };
    await writeFile(join(this.folder(run.id), `revision-${revision.number}.html`), html);
    run.revisions.push(revision);
    return { value: { revision: revision.number, title: revision.title } };
  }

  revision(run, number) {
    const revision = run.revisions.find((entry) => entry.number === number);
    if (!revision) throw new Error('Save a revision before referring to it.');
    return revision;
  }

  async revise(run, input) {
    const base = this.revision(run, input.revision);
    if (!Array.isArray(input.edits) || !input.edits.length || input.edits.length > 12) {
      throw new Error('Provide 1 to 12 exact source edits.');
    }
    let html = await readFile(join(this.folder(run.id), `revision-${base.number}.html`), 'utf8');
    for (const { find, replace } of input.edits) {
      if (typeof find !== 'string' || !find.length || typeof replace !== 'string' || replace.length > maxHtml) {
        throw new Error('Each edit needs a nonempty find string and a replacement string.');
      }
      const start = html.indexOf(find);
      if (start < 0 || html.indexOf(find, start + find.length) >= 0) {
        throw new Error(`Use a source snippet that occurs once. Could not locate uniquely: ${find.slice(0, 100)}`);
      }
      html = html.slice(0, start) + replace + html.slice(start + find.length);
    }
    return this.save(run, { ...base, html, change: input.change });
  }

  async play(run, input, signal) {
    const revision = this.revision(run, input.revision);
    const name = readString(input.name, 'name', 120);
    const scenario = readString(input.scenario, 'scenario', 100, true);
    const width = input.width ?? 390;
    if (!Number.isInteger(width) || width < 320 || width > 460) throw new Error('Width must be between 320 and 460.');
    const actions = readSteps(input.steps);
    const url = new URL(`/draft/${run.id}/${revision.number}/`, this.browserOrigin);
    if (scenario) url.searchParams.set('scenario', scenario);
    const { screenshot, ...test } = await playtest(url.href, actions, width, signal);
    const number = run.plays.length + 1;
    const report = { number, revision: revision.number, name, scenario, width, ...test };
    await writeFile(join(this.folder(run.id), `play-${number}.png`), screenshot);
    run.plays.push(report);
    return { value: report, image: `data:image/png;base64,${screenshot.toString('base64')}` };
  }

  async publish(run, input) {
    const revision = this.revision(run, input.revision);
    if (!run.plays.some((play) => play.revision === revision.number && play.verified)) {
      throw new Error('Play this exact revision with a successful interaction and a visible outcome assertion first.');
    }
    const result = { revision: revision.number, summary: readString(input.summary, 'summary', 1600) };
    run.result = result;
    return { value: this.publicReport(run).result };
  }
}
