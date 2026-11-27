import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

// A single Codex turn owns the order and selection of calls. The host only
// implements the workbench tools and bounds how long the turn can run.
export function runCodex({ brief, instructions, tools, callTool, onMessage, signal }) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.env.CODEX_BIN || 'codex', [
      'app-server', '--stdio', '-c', 'mcp_servers={}', '-c', 'features.multi_agent=false',
    ], { stdio: ['pipe', 'pipe', 'pipe'] });
    let diagnostics = '';
    let settled = false;
    let nextId = 0;
    const pending = new Map();
    let toolQueue = Promise.resolve();

    const finish = (error) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', abort);
      for (const { reject } of pending.values()) reject(new Error('Codex session ended.'));
      pending.clear();
      child.kill();
      if (error) reject(error);
      else resolve();
    };
    const abort = () => finish(new Error('生成工作超时。请重新提交需求。'));
    const send = (message) => {
      if (!settled) child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
    };
    const request = (method, params) => new Promise((resolve, reject) => {
      if (settled) { reject(new Error('Codex session ended.')); return; }
      const id = ++nextId;
      pending.set(id, { resolve, reject });
      send({ id, method, params });
    });

    child.on('error', (error) => finish(new Error(`无法启动 Codex。请检查 CODEX_BIN 和 CLI 登录状态。(${error.code || error.message})`)));
    child.on('close', (code) => {
      if (!settled && diagnostics) console.error(diagnostics);
      finish(new Error(`Codex 会话提前退出（${code ?? 'signal'}）。请检查 CLI 登录状态。`));
    });
    child.stdin.on('error', (error) => finish(error));
    child.stderr.on('data', (chunk) => { diagnostics = (diagnostics + chunk).slice(-3000); });
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) { abort(); return; }

    createInterface({ input: child.stdout }).on('line', (line) => {
      let message;
      try { message = JSON.parse(line); }
      catch { return; }
      const { id, method, params, result, error } = message;
      if (method === 'item/tool/call') {
        toolQueue = toolQueue.then(async () => {
          if (settled) return;
          try {
            const output = await callTool(params.tool, params.arguments);
            send({ id, result: { success: true, contentItems: [
              { type: 'inputText', text: JSON.stringify(output.value) },
              ...(output.image ? [{ type: 'inputImage', imageUrl: output.image }] : []),
            ] } });
          } catch (error) {
            send({ id, result: { success: false, contentItems: [
              { type: 'inputText', text: String(error.message).slice(0, 1000) },
            ] } });
          }
        });
      } else if (method && id != null) {
        send({ id, error: { code: -32601, message: 'Only workbench tools are available.' } });
      } else if (method === 'item/completed' && params?.item?.type === 'agentMessage') {
        onMessage(params.item.text);
      } else if (method === 'turn/completed') {
        const { turn } = params;
        finish(turn.status === 'completed' ? null : new Error(turn.error?.message || `Codex turn ${turn.status}.`));
      } else if (pending.has(id)) {
        const waiter = pending.get(id);
        pending.delete(id);
        if (error) waiter.reject(new Error(error.message));
        else waiter.resolve(result);
      }
    });

    (async () => {
      await request('initialize', {
        clientInfo: { name: 'design_workbench', title: 'Design Workbench', version: '0.1.0' },
        capabilities: { experimentalApi: true, requestAttestation: false },
      });
      send({ method: 'initialized' });
      const { thread } = await request('thread/start', {
        ephemeral: true,
        sandbox: 'read-only',
        approvalPolicy: 'never',
        environments: [],
        developerInstructions: instructions,
        dynamicTools: tools,
        ...(process.env.CODEX_MODEL ? { model: process.env.CODEX_MODEL } : {}),
      });
      await request('turn/start', {
        threadId: thread.id,
        effort: process.env.CODEX_EFFORT || 'medium',
        input: [{ type: 'text', text: brief, text_elements: [] }],
      });
    })().catch(finish);
  });
}
