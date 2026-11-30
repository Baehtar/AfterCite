import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { createAgent, validateTopic } from '../src/agent.mjs';
import { classifyPassage, createSource, indexVault, normalizeUpdates, readVault } from '../src/research.mjs';
import { createApp } from '../src/server.mjs';
import { openStore } from '../src/store.mjs';
import { buildGraph } from '../public/graph.js';

const snapshot = JSON.parse(await readFile(new URL('../fixtures/crossref.json', import.meta.url)));
const original = '10.1038/s41586-023-05742-0';
const topic = validateTopic({ name: 'Hydride superconductivity', query: 'lutetium hydride superconductivity', days: 90 });
async function setup(t) {
  const path = await mkdtemp(join(tmpdir(), 'aftercite-'));
  await mkdir(join(path, 'notes'));
  await writeFile(join(path, 'library.bib'), '@article{lu2023, title={Historical work}, doi={' + original + '}}');
  await writeFile(join(path, 'notes', 'Estimate.md'), '# Estimate\n\nOur calculation derives its benchmark from [@lu2023].\n');
  await writeFile(join(path, 'notes', 'Seminar.md'), '# Seminar\n\nThe retraction of [@lu2023] is a teaching case study.\n\n[[Estimate]]');
  const store = openStore(':memory:');
  store.addTopic(topic);
  t.after(async () => { store.close(); await rm(path, { recursive: true, force: true }); });
  return { path, store };
}
const offline = () => createSource({ snapshot });

test('paper watch and integrity check write a real agenda and expose distinct graph links', async t => {
  const { path, store } = await setup(t);
  const agent = createAgent({ store, vaultPath: path, getSource: offline });
  const first = agent.start();
  await first.done;
  const state = store.state();
  assert.equal(state.runs[0].status, 'completed');
  assert.equal(state.papers.length, 5);
  assert.equal(state.memberships.length, 5);
  assert.equal(state.reviews.length, 1);
  assert.equal(state.reviews[0].path, 'Estimate.md');
  assert.equal(state.notices.length, 3);
  assert.deepEqual(state.reviews[0].notice.sources, ['Publisher metadata', 'Retraction Watch']);
  assert.equal(state.agenda.find(row => row.doi === original).status, 'revisit');
  const graph = buildGraph(state);
  assert.ok(graph.edges.some(edge => edge.relation === 'tracks'));
  assert.ok(graph.edges.some(edge => edge.relation === 'cites' && edge.from === 'note:Estimate.md'));
  assert.ok(graph.edges.some(edge => edge.relation === 'updates'));
  assert.ok(graph.edges.some(edge => edge.relation === 'links to' && edge.to === 'note:Estimate.md'));
  assert.match(store.trace(first.id), /Verified changes/);
  const next = agent.start();
  await next.done;
  assert.equal(store.state().runs[0].report.newPapers, 0);
  assert.equal(store.state().runs[0].report.reviewTasks, 0);
  assert.equal(store.state().runs[0].report.agendaChanges, 0);
});

test('stop cancels an active request and leaves staged papers and tasks unwritten', async t => {
  const { path, store } = await setup(t);
  let started;
  const waiting = new Promise(resolve => { started = resolve; });
  const source = { ...offline(), async updates(_doi, signal) {
    started();
    await delay(5000, undefined, { signal });
    return [];
  } };
  const agent = createAgent({ store, vaultPath: path, getSource: () => source });
  const run = agent.start();
  await waiting;
  assert.equal(agent.start().started, false);
  assert.equal(agent.stop(), true);
  await run.done;
  const state = store.state();
  assert.equal(state.runs[0].status, 'cancelled');
  assert.deepEqual(state.papers, []);
  assert.deepEqual(state.reviews, []);
  assert.match(store.trace(run.id), /Run stopped/);
});

test('document edited during analysis does not create a stale review', async t => {
  const { path, store } = await setup(t);
  const agent = createAgent({ store, vaultPath: path, getSource: offline, async classify(passage) {
    if (passage.text.includes('calculation')) {
      await writeFile(join(path, 'notes', 'Estimate.md'), '# Estimate\nThe citation has been removed.');
    }
    return classifyPassage(passage);
  } });
  await agent.start().done;
  assert.equal(store.state().runs[0].status, 'partial');
  assert.equal(store.state().reviews.length, 0);
  assert.match(store.state().runs[0].report.errors.join(' '), /changed during/);
});

test('a source failure preserves a prior result and reports an incomplete scan', async t => {
  const { path, store } = await setup(t);
  const agent = createAgent({ store, vaultPath: path, getSource: mode => mode === 'fail' ? {
    name: 'test source', async search() { throw new Error('unavailable'); },
    async updates() { throw new Error('timed out'); },
  } : offline() });
  await agent.start().done;
  await agent.start('test', 'fail').done;
  assert.equal(store.state().runs[0].status, 'partial');
  assert.equal(store.state().reviews.length, 1);
  assert.equal(store.state().papers.length, 5);
});

test('a rephrased note supersedes a stale review without editing the original file', async t => {
  const { path, store } = await setup(t);
  const agent = createAgent({ store, vaultPath: path, getSource: offline });
  await agent.start().done;
  const note = join(path, 'notes', 'Estimate.md');
  const text = '# Estimate\nThe retraction of [@lu2023] will be an example in class.\n';
  await writeFile(note, text);
  await agent.start().done;
  const existing = store.state().reviews;
  assert.equal(existing.length, 1);
  assert.ok(existing[0].superseded);
  assert.ok(existing[0].resolved);
  assert.equal(await readFile(note, 'utf8'), text);
});

test('a later scheduled scan adds a newly available paper to the existing graph and agenda', async t => {
  const { path } = await setup(t);
  let scans = 0;
  const source = { ...offline(), async search() {
    scans++;
    return scans === 1 ? snapshot.works.slice(0, 3) : snapshot.works;
  } };
  const app = await createApp({ dbPath: ':memory:', vaultPath: path, source, interval: 180 });
  t.after(() => app.close());
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  for (let i = 0; i < 140 && app.store.state().agenda.length < 5; i++) await delay(10);
  const state = app.store.state();
  assert.equal(state.agenda.length, 5);
  assert.ok(state.runs.some(run => run.trigger === 'schedule' && run.report?.newPapers === 2));
  const newDoi = snapshot.works.at(-1).DOI;
  assert.ok(buildGraph(state).edges.some(edge => edge.relation === 'tracks' && edge.to === 'paper:' + newDoi));
});

test('live contract bounds requests, retries transient errors, and scopes lookups to Crossref', async () => {
  const calls = [];
  const adapter = createSource({ fetcher: async (url, options) => {
    calls.push({ url, options });
    return calls.length === 1 ? new Response(null, { status: 429 }) :
      Response.json({ message: { items: [] } });
  } });
  const signal = new AbortController().signal;
  await adapter.search(topic, signal, new Date('2026-11-28T00:00:00Z'));
  await adapter.updates(original, signal);
  assert.equal(calls.length, 3);
  assert.ok(calls.every(call => call.url.hostname === 'api.crossref.org' && call.options.redirect === 'error'));
  assert.equal(calls[0].url.searchParams.get('query.bibliographic'), topic.query);
  assert.match(calls[0].url.searchParams.get('filter'), /from-pub-date:2026-08-30/);
  assert.equal(calls[0].url.searchParams.get('sort'), 'score');
  assert.equal(calls[0].url.searchParams.get('offset'), '0');
  assert.equal(calls[0].url.searchParams.has('cursor'), false);
  assert.equal(calls[2].url.searchParams.get('filter'), 'updates:' + original);
});

test('untrusted files are parsed as data, executable sections and unknown DOIs are excluded', async t => {
  const { path } = await setup(t);
  await writeFile(join(path, 'notes', 'page.html'), '<script>[@lu2023]</script><p>Use 10.1234/unknown.</p>');
  await writeFile(join(path, 'notes', 'code.md'), '# Code\n```md\n[@lu2023]\n```\n<!-- [@lu2023] -->');
  const notes = indexVault(await readVault(path));
  assert.equal(notes.find(note => note.path === 'page.html').passages.length, 0);
  assert.equal(notes.find(note => note.path === 'code.md').passages.length, 0);
  assert.equal(normalizeUpdates(snapshot.updateRecords, '10.1234/unknown').length, 0);
});

test('HTTP entry point can track a live watch and stops cross-origin actions', async t => {
  const { path } = await setup(t);
  const app = await createApp({ dbPath: ':memory:', vaultPath: path, source: offline(), bootstrap: false, interval: 0 });
  t.after(() => app.close());
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + app.server.address().port;
  assert.equal((await fetch(base)).status, 200);
  assert.equal((await fetch(base + '/api/scan', { method: 'POST', headers: { Origin: 'https://example.org' } })).status, 403);
  const reply = await fetch(base + '/api/topics', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(topic) });
  assert.equal(reply.status, 201);
  for (let i = 0; app.agent.active && i < 30; i++) await delay(10);
  const state = await (await fetch(base + '/api/state')).json();
  assert.equal(state.papers.length, 5);
  const review = state.reviews[0];
  assert.equal((await fetch(base + '/api/reviews/' + review.id + '/resolve', { method: 'POST' })).status, 200);
  assert.ok(app.store.state().reviews[0].resolved);
});

test('WhatsApp and Telegram deduplicate independently and keep credentials out of traces', async t => {
  const { whatsappSender } = await import('../src/whatsapp.mjs');
  const { telegramSender } = await import('../src/telegram.mjs');
  const { path } = await setup(t);
  await writeFile(join(path, 'notes', 'Replication.md'), '# Replication\nWe use the result from [@lu2023] in this estimate.');
  const requests = [];
  const sendWhatsapp = whatsappSender({ WHATSAPP_ENABLED:'true', WHATSAPP_TOKEN:'fake-test-token',
    WHATSAPP_PHONE_NUMBER_ID:'123456', WHATSAPP_TO:'+12025550123', WHATSAPP_API_VERSION:'v27.0' },
  async (url, options) => {
    requests.push({ url, body: JSON.parse(options.body) });
    throw new Error('Simulated network failure after submission');
  });
  const telegramRequests = [];
  const sendTelegram = telegramSender({ TELEGRAM_ENABLED: 'true', TELEGRAM_BOT_TOKEN: '12345:example-telegram-secret',
    TELEGRAM_CHAT_ID: '-1001234567890' }, async (url, options) => {
    telegramRequests.push({ url, body: JSON.parse(options.body) });
    return Response.json({ ok: true, result: { message_id: 42 } });
  });
  assert.equal(whatsappSender({}), undefined);
  assert.equal(telegramSender({}), undefined);
  const app = await createApp({ dbPath: ':memory:', vaultPath: path, source: offline(), bootstrap: false, interval: 0, sendWhatsapp, sendTelegram });
  t.after(() => app.close());
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const url = 'http://127.0.0.1:' + app.server.address().port + '/api/scan';
  const scan = async () => {
    const result = await fetch(url, { method: 'POST' });
    assert.equal(result.status, 202);
    while (app.agent.active) await delay(10);
  };
  await scan();
  await scan();
  const state = app.store.state();
  assert.equal(state.reviews.length, 2);
  assert.equal(requests.length, 1);
  assert.equal(new URL(requests[0].url).hostname, 'graph.facebook.com');
  const parameters = requests[0].body.template.components[0].parameters.map(item => item.text);
  assert.deepEqual(parameters, ['retraction', 'Historical work', 'https://doi.org/10.1038/s41586-023-06774-2']);
  const alert = state.events.find(event => event.step === 'WhatsApp alert');
  assert.equal(alert.detail.status, 'unknown');
  assert.equal(telegramRequests.length, 1);
  assert.equal(new URL(telegramRequests[0].url).hostname, 'api.telegram.org');
  assert.equal(telegramRequests[0].body.chat_id, '-1001234567890');
  assert.match(telegramRequests[0].body.text, /Historical work[\s\S]*retraction[\s\S]*https:\/\/doi.org\//);
  assert.doesNotMatch(telegramRequests[0].body.text, /Our calculation|Estimate\.md/);
  assert.equal(state.events.find(event => event.step === 'Telegram alert').detail.status, 'accepted');
  assert.doesNotMatch(JSON.stringify(state.events), /fake-test-token|12025550123|example-telegram-secret|1001234567890/);
});

test('legacy WhatsApp delivery records are migrated without resending', async t => {
  const { DatabaseSync } = await import('node:sqlite');
  const { path } = await setup(t);
  const dbPath = join(path, 'alerts.sqlite');
  const old = new DatabaseSync(dbPath);
  old.exec('CREATE TABLE whatsapp_outbox (notice TEXT PRIMARY KEY, run TEXT, body TEXT, status TEXT, updated TEXT)');
  old.exec('CREATE TABLE runs (id TEXT PRIMARY KEY, mode TEXT NOT NULL, trigger TEXT NOT NULL, status TEXT NOT NULL, started TEXT NOT NULL, finished TEXT, report TEXT)');
  old.prepare('INSERT INTO runs VALUES (?, ?, ?, ?, ?, NULL, NULL)').run('scan', 'live', 'manual', 'completed', new Date().toISOString());
  const payload = JSON.stringify({ notice: { id: 'first' }, title: 'A paper' });
  old.prepare('INSERT INTO whatsapp_outbox VALUES (?, ?, ?, ?, ?)').run('first', 'scan', payload, 'accepted', new Date().toISOString());
  old.close();
  const migrated = openStore(dbPath, { alertChannels: ['whatsapp', 'telegram'] });
  assert.equal(migrated.claimAlert('whatsapp'), undefined);
  assert.equal(migrated.claimAlert('telegram'), undefined);
  migrated.close();
  const reopened = new DatabaseSync(dbPath);
  try {
    assert.equal(reopened.prepare('SELECT status FROM alert_outbox WHERE channel=? AND notice=?').get('whatsapp', 'first').status, 'accepted');
  } finally { reopened.close(); }
});

test('title and DOI search can watch a paper and schedule checks without a topic', async t => {
  const { path } = await setup(t);
  const app = await createApp({ dbPath: ':memory:', vaultPath: path, source: offline(), bootstrap: false, interval: 650 });
  t.after(() => app.close());
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + app.server.address().port;
  const lookup = q => fetch(base + '/api/papers/search?q=' + encodeURIComponent(q)).then(response => response.json());
  const matches = await lookup('near-ambient superconductivity');
  assert.ok(matches.some(paper => paper.doi === original));
  const exact = await lookup('https://doi.org/' + original.toUpperCase());
  assert.deepEqual(exact.map(paper => paper.doi), [original]);
  const watch = () => fetch(base + '/api/paper-watches', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ doi: exact[0].doi }) });
  assert.equal((await watch()).status, 201);
  assert.equal((await watch()).status, 200);
  for (let i = 0; i < 120; i++) {
    if (app.store.state().runs.some(run => run.trigger === 'schedule' && run.status === 'completed')) break;
    await delay(20);
  }
  const state = app.store.state();
  assert.deepEqual(state.topics, []);
  assert.equal(state.watchedPapers.length, 1);
  assert.ok(state.watchedPapers[0].checked);
  assert.ok(state.runs.some(run => run.trigger === 'schedule' && run.status === 'completed'));
  assert.ok(state.notices.some(notice => notice.doi === original && notice.type === 'retraction'));
});

test('sleep drops queued work, survives a restart and wakes exactly once', async t => {
  const { path } = await setup(t);
  const dbPath = join(path, 'sleep.sqlite');
  let entered;
  const inSearch = new Promise(resolve => { entered = resolve; });
  const source = { ...offline(), async search(_topic, signal) {
    entered();
    await delay(5000, undefined, { signal });
    return [];
  } };
  let app;
  async function launch(adapter) {
    app = await createApp({ dbPath, vaultPath: path, source: adapter, bootstrap: false, interval: 100 });
    await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
    return 'http://127.0.0.1:' + app.server.address().port;
  }
  let base = await launch(source);
  const post = (route, data = {}) => fetch(base + route, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
  });
  const state = () => fetch(base + '/api/state').then(response => response.json());
  try {
    assert.equal((await post('/api/topics', topic)).status, 201);
    await inSearch;
    assert.equal((await post('/api/topics', { name: 'Replication', query: 'replication studies' })).status, 201);
    assert.deepEqual(await (await post('/api/stop')).json(), { stopping: true, sleeping: true });
    assert.equal((await post('/api/scan')).status, 409);
    assert.equal((await post('/api/paper-watches', { doi: original })).status, 409);
    await delay(240);
    const asleep = await state();
    assert.equal(asleep.nextScan, null);
    assert.deepEqual(asleep.runs.map(run => run.status), ['cancelled']);
    assert.equal(asleep.papers.length, 0);
    await app.close();
    base = await launch(offline());
    await delay(160);
    assert.equal((await state()).sleeping, true);
    assert.match(await (await fetch(base)).text(), /<body class="agent-asleep">/);
    assert.equal((await state()).runs.length, 1);
    assert.equal((await (await post('/api/wake')).json()).sleeping, false);
    await post('/api/wake');
    for (let i = 0; i < 100 && !(await state()).runs.some(run => run.trigger === 'schedule'); i++) await delay(10);
    const awake = await state();
    assert.ok(awake.nextScan);
    assert.equal(awake.runs.filter(run => run.trigger === 'wake').length, 1);
    assert.ok(awake.runs.some(run => run.trigger === 'wake' && run.status === 'completed'));
    assert.ok(awake.runs.some(run => run.trigger === 'schedule'));
  } finally { await app.close(); }
});
