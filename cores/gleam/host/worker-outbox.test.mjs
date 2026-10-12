import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, readFileSync, existsSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { serve } from "./cli.mjs";
import { birth } from "./runtime.mjs";
import { provisionWorker, submitJob, listJobs, listWorkers } from "./mesh-state.mjs";

function child(args, env) {
  const processChild = spawn(process.execPath, args, { env, cwd: new URL('.', import.meta.url), stdio: ['ignore', 'pipe', 'pipe'] });
  return new Promise((resolve, reject) => {
    let output = '';
    const timer = setTimeout(() => { processChild.kill('SIGKILL'); reject(Error('Worker deadline exceeded')); }, 10000);
    processChild.stdout.on('data', chunk => { output += chunk; });
    processChild.stderr.on('data', chunk => { output += chunk; });
    processChild.once('error', error => { clearTimeout(timer); reject(error); });
    processChild.once('close', (code, signal) => { clearTimeout(timer); resolve({ code, signal, output }); });
  });
}

for (const phase of ['before', 'after', 'persist-before', 'persist-after']) {
  test(`worker SIGKILL ${phase} completion HTTP commit replays persisted receipt`, async t => {
    const data = mkdtempSync(join(tmpdir(), 'eldritch-worker-crash-'));
    const local = mkdtempSync(join(tmpdir(), 'eldritch-worker-local-'));
    t.after(() => { rmSync(data, { recursive: true, force: true }); rmSync(local, { recursive: true, force: true }); });
    birth(data);
    const issued = provisionWorker(data, 'worker-crash');
    submitJob(data, { type: 'text_analysis', text: 'recover persisted completion' }, 'crash:job');
    const saved = { ...process.env };
    process.env.ELDRITCH_NATIVE_DATA = data;
    process.env.ELDRITCH_NATIVE_HOST = '127.0.0.1';
    process.env.ELDRITCH_NATIVE_PORT = '0';
    delete process.env.PORT;
    t.after(() => {
      for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
      Object.assign(process.env, saved);
    });
    const server = serve();
    await once(server, 'listening');
    t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
    const env = { ...process.env, ELDRITCH_COORDINATOR_URL: `http://127.0.0.1:${server.address().port}`,
      ELDRITCH_WORKER_ID: 'worker-crash', ELDRITCH_WORKER_TOKEN: issued.token, ELDRITCH_WORKER_DATA: local };
    const crashed = await child(['--input-type=module', '-e', `
      import fs from 'node:fs';
      import { syncBuiltinESMExports } from 'node:module';
      const rename = fs.renameSync;
      fs.renameSync = (from, to) => {
        if (to.endsWith('/completion-outbox.json') && '${phase}' === 'persist-before')
          process.kill(process.pid, 'SIGKILL');
        rename(from, to);
        if (to.endsWith('/completion-outbox.json') && '${phase}' === 'persist-after')
          process.kill(process.pid, 'SIGKILL');
      };
      syncBuiltinESMExports();
      import { workOnce } from './worker.mjs';
      await workOnce({ fetchImpl: async (url, options) => {
        if (url.endsWith('/complete') && '${phase}' === 'before') process.kill(process.pid, 'SIGKILL');
        const response = await fetch(url, options);
        if (url.endsWith('/complete')) {
          await response.arrayBuffer();
          await new Promise(resolve => setTimeout(resolve, 150));
          process.kill(process.pid, 'SIGKILL');
        }
        return response;
      }});
    `], env);
    assert.equal(crashed.signal, 'SIGKILL');
    assert.equal(listJobs(data)[0].state, phase === 'after' ? 'done' : 'leased');
    if (existsSync(join(local, 'completion-outbox.json'))) {
      const pending = readFileSync(join(local, 'completion-outbox.json'), 'utf8');
      assert.ok(!pending.includes(issued.token));
    }
    if (existsSync(join(local, 'runtime.lock'))) {
      const old = new Date(Date.now() - 31000);
      utimesSync(join(local, 'runtime.lock'), old, old);
    }
    const recovered = await child(['worker.mjs', 'once'], env);
    assert.equal(recovered.code, 0, recovered.output);
    assert.match(recovered.output, phase === 'persist-before' ? /completed: true/ : /recovered: true/);
    assert.equal(listJobs(data)[0].attempts, 1);
    assert.equal(listWorkers(data)[0].registeredJobs, 1);
    assert.equal(JSON.parse(readFileSync(join(local, 'completion-outbox.json'), 'utf8')).pending, null);
  });
}
