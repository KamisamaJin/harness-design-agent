import { randomUUID, createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { runCodex } from './codex.mjs';
import { playtest } from './playtest.mjs';

import { instructions, tools, reportId, readString, readSteps } from './design-tools.mjs';
import { applyEdits, readDraft } from './prototype.mjs';

const reportFile = 'run.json';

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
    const { html, metadata } = readDraft(input);
    const digest = createHash('sha256').update(html).digest('hex');
    if (run.revisions.some((revision) => revision.digest === digest)) throw new Error('These exact HTML bytes are already saved.');
    const revision = {
      number: run.revisions.length + 1,
      ...metadata,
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
    const source = await readFile(join(this.folder(run.id), `revision-${base.number}.html`), 'utf8');
    const html = applyEdits(source, input.edits);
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
