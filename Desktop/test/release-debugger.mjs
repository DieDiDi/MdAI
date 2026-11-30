import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { once } from 'node:events';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import workspace from './workspace-flow.cjs';

async function waitFor(description, callback) {
  const deadline = Date.now() + 30_000;
  do {
    const value = await callback();
    if (value) return value;
    await delay(100);
  } while (Date.now() < deadline);
  throw new Error(`Timed out waiting for ${description}.`);
}

async function connect(url) {
  const socket = new WebSocket(url);
  const opened = await Promise.race([
    once(socket, 'open').then(() => true),
    delay(5000, false, { ref: false }),
  ]);
  if (!opened) {
    socket.close();
    throw new Error('Could not open the local test browser debugger.');
  }
  let nextId = 0;
  const pending = new Map();
  socket.addEventListener('message', event => {
    const reply = JSON.parse(event.data);
    const waiter = pending.get(reply.id);
    if (!waiter) return;
    pending.delete(reply.id);
    if (reply.error) waiter.reject(new Error(reply.error.message));
    else waiter.resolve(reply.result);
  });
  socket.addEventListener('close', () => {
    for (const waiter of pending.values()) waiter.reject(new Error('The test browser debugger disconnected.'));
    pending.clear();
  });
  async function send(method, params) {
    const id = ++nextId;
    const waiter = Promise.withResolvers();
    pending.set(id, waiter);
    let timer;
    try {
      socket.send(JSON.stringify({ id, method, params }));
      return await Promise.race([waiter.promise, new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Timed out sending ${method} to the test page.`)), 35_000);
      })]);
    } finally {
      pending.delete(id);
      clearTimeout(timer);
    }
  }
  return {
    send,
    async evaluate(expression) {
      const params = { expression, awaitPromise: true, returnByValue: true };
      const { result, exceptionDetails } = await send('Runtime.evaluate', params);
      if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
      return result.value;
    },
    close: () => socket.close(),
  };
}

export async function testRelease(executable, directory, env, {
  exercise = workspace.exerciseWorkspace, checkAgentFixture = true,
} = {}) {
  const profile = join(directory, 'profile');
  const application = spawn(executable, [`--user-data-dir=${profile}`, '--remote-debugging-port=0'], { env, stdio: 'inherit' });
  const clients = [];
  const exited = new Promise(resolve => {
    application.once('error', error => resolve(error));
    application.once('exit', (code, signal) => resolve(new Error(`App exited (${code ?? signal}) before test completion.`)));
  });
  function stillRunning(callback) {
    return Promise.race([callback, exited.then(error => { throw error; })]);
  }
  try {
    const port = await stillRunning(waitFor('the isolated debugging port', async () => {
      const data = await readFile(join(profile, 'DevToolsActivePort'), 'utf8').catch(() => '');
      return /^\d+/.exec(data)?.[0];
    }));
    const pageTargets = async () => {
      try {
        const response = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1000) });
        return await response.json();
      } catch {
        return [];
      }
    };
    const targets = await stillRunning(waitFor('the workspace and editor windows', async () => {
      const pages = await pageTargets();
      const shell = pages.find(page => page.url.startsWith('file:') && new URL(page.url).pathname.endsWith('/renderer/index.html'));
      const editor = pages.find(page => page.url.startsWith('http://127.0.0.1:') && new URL(page.url).searchParams.get('pmaster') === '1');
      if (shell?.webSocketDebuggerUrl && editor?.webSocketDebuggerUrl) return [shell, editor];
    }));
    for (const target of targets) clients.push(await connect(target.webSocketDebuggerUrl));
    const [shell, editor] = clients.map(client => client.evaluate);
    async function pluginPage(id) {
      const target = await stillRunning(waitFor(`the ${id} plugin`, async () => (await pageTargets())
        .find(page => page.webSocketDebuggerUrl && workspace.isPluginPage(id, page.url, page.title))));
      const client = await connect(target.webSocketDebuggerUrl);
      clients.push(client);
      return client.evaluate;
    }
    await stillRunning(waitFor('the app toolbar', () => shell('!!(window.workspace && document.querySelector("#plugin-rail"))')));
    const sendInput = params => clients[1].send('Input.dispatchMouseEvent', params);
    await stillRunning(exercise({ directory, shell, editor, pluginPage, sendInput }));
    try { await shell('window.close()'); } catch { /* Closing the window may disconnect DevTools first. */ }
    const closed = await Promise.race([exited.then(() => true), delay(8000, false, { ref: false })]);
    if (!closed || application.exitCode !== 0) throw new Error('The packaged app did not shut down cleanly.');
    if (checkAgentFixture) {
      const descendantPid = Number(await readFile(join(directory, 'agent-descendant.txt'), 'utf8'));
      if (!Number.isSafeInteger(descendantPid) || descendantPid <= 0) throw new Error('The Agent fixture did not start its test child.');
      await waitFor('the Agent process tree to exit', () => {
        try { process.kill(descendantPid, 0); return false; }
        catch (error) { if (error.code === 'ESRCH') return true; throw error; }
      });
    }
  } finally {
    for (const client of clients) client.close();
    if (application.pid && application.exitCode === null && application.signalCode === null) {
      application.kill();
      await exited;
    }
  }
}
