import { DurableObject } from 'cloudflare:workers';

const key = (id, name) => `run:${id}:${name}`;

export function getStore(env) {
  return env.STORE.get(env.STORE.idFromName('studio'));
}

export class StudioStore extends DurableObject {
  async start(run, dailyLimit, baseHtml) {
    return this.ctx.storage.transaction(async (store) => {
      const active = await store.get('active');
      if (active && active.until > Date.now()) return 'busy';
      const day = new Date().toISOString().slice(0, 10);
      const usage = await store.get('usage');
      const count = usage?.day === day ? usage.count : 0;
      if (count >= dailyLimit) return 'quota';
      const entries = {
        active: { id: run.id, until: Date.now() + 12 * 60_000 },
        usage: { day, count: count + 1 },
        [key(run.id, 'report')]: run,
      };
      if (run.baseRevision) entries[key(run.id, `draft:${run.baseRevision}`)] = baseHtml;
      await store.put(entries);
      return 'started';
    });
  }

  getReport(id) { return this.ctx.storage.get(key(id, 'report')); }
  getDraft(id, revision) { return this.ctx.storage.get(key(id, `draft:${revision}`)); }
  getScreenshot(id, number) { return this.ctx.storage.get(key(id, `shot:${number}`)); }
  getCheckpoint(id, operation) { return this.ctx.storage.get(key(id, `tool:${operation}`)); }

  async checkpoint(run, operation, output, artifacts) {
    const entries = Object.fromEntries(Object.entries(artifacts).map(([name, value]) => [key(run.id, name), value]));
    await this.ctx.storage.put({
      ...entries,
      [key(run.id, 'report')]: run,
      [key(run.id, `tool:${operation}`)]: output,
    });
  }

  async finish(id, error) {
    await this.ctx.storage.transaction(async (store) => {
      const [run, active] = await Promise.all([store.get(key(id, 'report')), store.get('active')]);
      if (run?.status === 'running') {
        run.status = run.result ? 'completed' : 'failed';
        run.finishedAt = new Date().toISOString();
        if (!run.result) run.error = error;
        await store.put(key(id, 'report'), run);
      }
      if (active?.id === id) await store.delete('active');
    });
  }

  async getPublished(id) {
    const run = await this.getReport(id);
    return run?.result ? this.getDraft(id, run.result.revision) : null;
  }
}
