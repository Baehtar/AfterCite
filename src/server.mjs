import { createServer } from 'node:http';
import { mkdir, readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createAgent, makeLocalClassifier, validateTopic } from './agent.mjs';
import { canonicalDoi, createSource } from './research.mjs';
import { openStore } from './store.mjs';
import { deliverAlerts } from './alerts.mjs';
import { whatsappSender } from './whatsapp.mjs';
import { telegramSender } from './telegram.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const staticFiles = new Map([
  ['/', ['index.html', 'text/html']], ['/app.js', ['app.js', 'text/javascript']],
  ['/graph.js', ['graph.js', 'text/javascript']], ['/style.css', ['style.css', 'text/css']],
]);
const headers = {
  'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; script-src 'self'; style-src 'self'",
  'Referrer-Policy': 'no-referrer',
};
function send(res, status, data, type = 'application/json', extra = {}) {
  res.writeHead(status, { ...headers, 'Content-Type': type + '; charset=utf-8', ...extra });
  res.end(type === 'application/json' ? JSON.stringify(data) : data);
}
async function body(req) {
  if (!req.headers['content-type']?.startsWith('application/json')) throw new Error('Expected JSON.');
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 4096) { req.resume(); throw new Error('Request is too large.'); }
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

export async function createApp({
  live = false,
  dbPath = resolve(root, 'data', live ? 'live.sqlite' : 'demo.sqlite'),
  vaultPath = resolve(root, 'workspace'),
  interval = 30 * 60_000,
  bootstrap = !live,
  source,
  model = '',
  sendWhatsapp = live ? whatsappSender() : undefined,
  sendTelegram = live ? telegramSender() : undefined,
} = {}) {
  if (dbPath !== ':memory:') await mkdir(dirname(dbPath), { recursive: true });
  const senders = Object.entries({ whatsapp: sendWhatsapp, telegram: sendTelegram }).filter(([, sender]) => sender);
  const store = openStore(dbPath, { alertChannels: senders.map(([channel]) => channel) });
  store.recover();
  if (bootstrap) store.addTopic(validateTopic({ name: 'Hydride superconductivity', query: 'lutetium hydride superconductivity', days: 90 }));
  const snapshot = live || source ? undefined : JSON.parse(await readFile(resolve(root, 'fixtures/crossref.json'), 'utf8'));
  const adapter = source ?? createSource({ snapshot, email: process.env.CROSSREF_EMAIL });
  const clients = new Set();
  let nextScan = null;
  let timer;
  let scheduled = false;
  let closing = false;
  let currentRun;
  let queuedScan;
  let delivery = Promise.resolve();
  const state = () => ({ ...store.state(), mode: adapter.name, active: agent.active ?? null, nextScan, interval, model: model || null });
  const broadcast = () => {
    for (const client of clients) client.write('event: change\ndata: {}\n\n');
  };
  const agent = createAgent({ store, vaultPath, getSource: () => adapter, onChange: broadcast, classify: makeLocalClassifier(model) });
  const start = trigger => {
    const job = agent.start(trigger);
    if (job.started) {
      currentRun = job.done;
      job.done.then(() => {
        if (!closing) {
          for (const [channel, sender] of senders) {
            delivery = delivery.then(() => deliverAlerts(store, channel, sender, () => closing))
              .then(broadcast).catch(() => console.error('Citation alert queue could not be processed for ' + channel + '.'));
          }
        }
        if (queuedScan && !closing) {
          const pendingTrigger = queuedScan;
          queuedScan = undefined;
          start(pendingTrigger);
        }
      });
    }
    return job;
  };
  function watchAdded(trigger) {
    if (agent.active) queuedScan = trigger;
    else start(trigger);
    broadcast();
  }
  function queue() {
    if (!interval || closing) return;
    nextScan = new Date(Date.now() + interval).toISOString();
    timer = setTimeout(() => {
      queue();
      if (store.topics().length || store.watchedPapers().length) start('schedule');
      broadcast();
    }, interval);
    timer.unref();
  }
  const server = createServer(async (req, res) => {
    try {
      if (!/^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(req.headers.host ?? '')) {
        return send(res, 403, { error: 'Use the localhost address shown in the terminal.' });
      }
      const { pathname, searchParams } = new URL(req.url, 'http://localhost');
      if (req.method === 'GET' && staticFiles.has(pathname)) {
        const [file, type] = staticFiles.get(pathname);
        return send(res, 200, await readFile(resolve(root, 'public', file)), type);
      }
      if (req.method === 'GET' && pathname === '/api/papers/search') {
        const query = (searchParams.get('q') ?? '').trim();
        if (query.length < 3 || query.length > 300) return send(res, 400, { error: 'Enter a title or DOI between 3 and 300 characters.' });
        return send(res, 200, await adapter.findPapers(query, AbortSignal.timeout(15000)));
      }
      if (req.method === 'GET' && pathname === '/api/state') return send(res, 200, state());
      if (req.method === 'GET' && pathname === '/api/events') {
        res.writeHead(200, { ...headers, 'Content-Type': 'text/event-stream', Connection: 'keep-alive' });
        res.write('event: change\ndata: {}\n\n');
        clients.add(res);
        res.on('close', () => clients.delete(res));
        return;
      }
      const trace = /^\/api\/trace\/([a-f0-9-]+)$/.exec(pathname);
      if (req.method === 'GET' && trace) {
        const data = store.trace(trace[1]);
        if (data) return send(res, 200, data, 'application/x-ndjson', {
          'Content-Disposition': 'attachment; filename="aftercite-' + trace[1] + '.jsonl"',
        });
      }
      if (req.method === 'POST') {
        if (req.headers['sec-fetch-site'] === 'cross-site' || req.headers.origin &&
          req.headers.origin !== 'http://' + req.headers.host) return send(res, 403, { error: 'Use the local Aftercite app.' });
        if (pathname === '/api/scan') {
          const job = start('manual');
          return send(res, job.started ? 202 : 409, { id: job.id, started: job.started });
        }
        if (pathname === '/api/stop') return send(res, 200, { stopping: agent.stop() });
        if (pathname === '/api/paper-watches') {
          const value = (await body(req))?.doi;
          const doi = typeof value === 'string' ? canonicalDoi(value) : '';
          if (!doi || doi.length > 300) return send(res, 400, { error: 'Choose a paper with a valid DOI.' });
          if (store.watchedPapers().some(paper => paper.doi === doi)) return send(res, 200, { doi });
          const [paper] = await adapter.findPapers(doi, AbortSignal.timeout(15000));
          if (!paper) return send(res, 404, { error: 'The selected DOI is unavailable from the current source.' });
          const added = store.addPaperWatch(paper);
          if (added) watchAdded('paper added');
          return send(res, added ? 201 : 200, { doi });
        }
        if (pathname === '/api/topics') {
          const topic = validateTopic(await body(req));
          if (!store.addTopic(topic)) return send(res, 409, { error: 'This search is already being tracked.' });
          watchAdded('topic added');
          return send(res, 201, topic);
        }
        const review = /^\/api\/reviews\/([a-f0-9]{64})\/resolve$/.exec(pathname);
        if (review) {
          if (!store.resolve(review[1])) return send(res, 404, { error: 'No open review matched.' });
          broadcast();
          return send(res, 200, { resolved: true });
        }
      }
      return send(res, 404, { error: 'Not found.' });
    } catch (error) {
      if (!res.headersSent && !res.destroyed) send(res, 400, { error: error.message });
    }
  });
  server.on('listening', () => {
    if (!scheduled) {
      scheduled = true;
      queue();
      if (bootstrap && store.state().runs.length === 0) start('workspace imported');
    }
  });
  return {
    server, store, agent,
    async close() {
      closing = true;
      clearTimeout(timer);
      agent.stop();
      for (const client of clients) client.end();
      await new Promise(resolveClose => server.close(resolveClose));
      await currentRun;
      await delivery;
      store.close();
    },
  };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const live = process.argv.includes('--live');
  const app = await createApp({
    live, vaultPath: process.env.VAULT_DIR ? resolve(process.env.VAULT_DIR) : undefined,
    interval: Number(process.env.AFTERCITE_INTERVAL_MINUTES ?? 30) * 60_000,
    model: process.env.AFTERCITE_OLLAMA_MODEL,
  });
  const port = Number(process.env.PORT ?? 4321);
  app.server.listen(port, '127.0.0.1', () => {
    const address = app.server.address();
    console.log('Aftercite · http://127.0.0.1:' + address.port + ' · ' + (live ? 'Crossref live' : 'offline snapshot'));
  });
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, async () => { await app.close(); });
}
