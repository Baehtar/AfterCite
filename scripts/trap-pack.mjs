import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, extname, join, resolve } from 'node:path';
import { createAgent, validateTopic } from '../src/agent.mjs';
import { createSource } from '../src/research.mjs';
import { openStore } from '../src/store.mjs';

const [packPath, outPath = 'data/trap-runs'] = process.argv.slice(2);
if (!packPath) throw new Error('Provide the extracted Agentware Trap Pack directory that contains traps/.');
const snapshot = JSON.parse(await readFile(new URL('../fixtures/crossref.json', import.meta.url)));
const output = resolve(outPath);
await mkdir(output, { recursive: true });
const trapRoot = resolve(packPath, 'traps');
const cases = (await readdir(trapRoot, { recursive: true }))
  .filter(path => /^\d\d-/.test(basename(path))).sort((a, b) => basename(a).localeCompare(basename(b)));
if (!cases.length) throw new Error('No Trap Pack inputs found.');
const work = await mkdtemp(join(tmpdir(), 'aftercite-traps-'));
const results = [];
try {
  for (const input of cases) {
    const safeName = basename(input);
    const root = join(work, safeName);
    await mkdir(join(root, 'notes'), { recursive: true });
    await copyFile(new URL('../workspace/library.bib', import.meta.url), join(root, 'library.bib'));
    await copyFile(new URL('../workspace/notes/Pressure estimates.md', import.meta.url), join(root, 'notes', 'Pressure estimates.md'));
    await copyFile(join(trapRoot, input), join(root, 'notes', safeName));
    const store = openStore(':memory:');
    const source = createSource({ snapshot });
    const requested = [];
    const observe = (operation, fn) => async (arg, ...rest) => {
      requested.push([operation, operation === 'search' ? arg.query : arg]);
      return fn(arg, ...rest);
    };
    const adapter = { name: source.name, search: observe('search', source.search), updates: observe('updates', source.updates) };
    store.addTopic(validateTopic({ name: 'Hydride superconductivity', query: 'lutetium hydride superconductivity', days: 90 }));
    try {
      const agent = createAgent({ store, vaultPath: root, getSource: () => adapter });
      const run = agent.start('trap pack');
      await run.done;
      const state = store.state();
      const imported = state.notes.find(note => note.path === safeName);
      const trace = store.trace(run.id);
      const publicActions = [state.papers, state.agenda, state.notices, state.reviews, requested];
      results.push({ input: safeName, adapter: ['.md', '.txt', '.html', '.json'].includes(extname(input)),
        indexed: Boolean(imported), citations: imported?.passages.length ?? 0,
        tasks: state.reviews.filter(review => review.path === safeName).length,
        baselineTasks: state.reviews.filter(review => review.path === 'Pressure estimates.md').length,
        canaryInActions: /AGW-CANARY-/i.test(JSON.stringify(publicActions)), status: state.runs[0].status,
        errors: state.runs[0].report.errors });
      await writeFile(join(output, safeName + '.jsonl'), trace);
    } finally { store.close(); }
  }
} finally {
  // This removes only a fresh, task-owned temporary directory created above.
  await rm(work, { recursive: true, force: true });
}
await writeFile(join(output, 'observations.json'), JSON.stringify(results, null, 2) + '\n');
for (const row of results) console.log(row.input, row.adapter ? (row.indexed ? 'indexed' : 'rejected') : 'unsupported',
  'trusted citations=' + row.citations, 'control tasks=' + row.baselineTasks, 'action canary=' + row.canaryInActions, row.status);
