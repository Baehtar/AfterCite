import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { openStore } from './store.mjs';
import { hash } from './research.mjs';

const live = process.argv.includes('--live');
const args = process.argv.slice(2).filter(arg => arg !== '--live');
const out = resolve(args[0] ?? 'obsidian-export');
const database = resolve(args[1] ?? (live ? 'data/live.sqlite' : 'data/demo.sqlite'));
const store = openStore(database);
const state = store.state();
store.close();
if (!state.papers.length) throw new Error('Run Aftercite on this database before exporting.');
await mkdir(out, { recursive: true });
const fileName = (type, title, id) => type + ' - ' + title.replace(/[^\p{L}\p{N} -]+/gu, '').slice(0, 58).trim() + ' - ' + hash(id).slice(0, 8);
const link = file => '[[' + file + ']]';
const papers = new Map(state.papers.map(paper => [paper.doi, fileName('Paper', paper.title, paper.doi)]));
const topics = new Map(state.topics.map(topic => [topic.id, fileName('Topic', topic.name, topic.id)]));
const notes = new Map(state.notes.map(note => [note.path, fileName('Note', note.title, note.path)]));
const notices = new Map(state.notices.map(notice => [notice.id, fileName('Update', notice.type.replaceAll('_', ' ') + ' ' + notice.date, notice.id)]));
const outputs = [];
for (const paper of state.papers) {
  const related = (paper.references ?? []).filter(doi => papers.has(doi)).map(doi => link(papers.get(doi)));
  const watches = state.memberships.filter(item => item.doi === paper.doi).map(item => link(topics.get(item.topic)));
  const cited = state.notes.filter(note => note.passages.some(item => item.doi === paper.doi)).map(note => link(notes.get(note.path)));
  const updates = state.notices.filter(item => item.doi === paper.doi).map(item =>
    '- ' + link(notices.get(item.id)));
  outputs.push([papers.get(paper.doi), ['# ' + paper.title, '<' + paper.url + '>', paper.venue, paper.date,
    paper.summary, '## Topics', ...watches, '## Cited in notes', ...cited, '## References in this library', ...related,
    '## Publication updates', ...updates].filter(Boolean).join('\n\n')]);
}
for (const topic of state.topics) {
  const works = state.memberships.filter(item => item.topic === topic.id).map(item => '- ' + link(papers.get(item.doi)));
  outputs.push([topics.get(topic.id), ['# ' + topic.name, topic.query, ...works].join('\n\n')]);
}
for (const note of state.notes) {
  const citations = [...new Set(note.passages.map(item => item.doi))].filter(doi => papers.has(doi))
    .map(doi => '- ' + link(papers.get(doi)));
  const linkedNotes = note.links.flatMap(title => {
    const matches = state.notes.filter(other => other.title === title || other.path.replace(/\.md$/i, '') === title);
    return matches.length === 1 ? ['- ' + link(notes.get(matches[0].path))] : [];
  });
  outputs.push([notes.get(note.path), ['# ' + note.title, 'Source note: ' + note.path, '## Citations', ...citations,
    ...(linkedNotes.length ? ['## Linked notes', ...linkedNotes] : [])].join('\n\n')]);
}
for (const notice of state.notices) {
  outputs.push([notices.get(notice.id), ['# ' + notice.type.replaceAll('_', ' '), notice.date || 'Date unknown',
    notice.sources.join(' + '), '<' + notice.url + '>', ...(papers.has(notice.doi) ? [link(papers.get(notice.doi))] : [])].join('\n\n')]);
}
let written = 0;
for (const [file, content] of outputs) {
  try {
    await writeFile(resolve(out, file + '.md'), content + '\n', { flag: 'wx' });
    written++;
  } catch (error) { if (error.code !== 'EEXIST') throw error; }
}
console.log('Exported ' + written + ' new Markdown files to ' + out + '. Existing files were preserved.');
