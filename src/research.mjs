import { createHash } from 'node:crypto';
import { readdir, readFile, stat } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

export const hash = value => createHash('sha256').update(value).digest('hex');
export const sourceUrl = doi => 'https://doi.org/' + doi.split('/').map(encodeURIComponent).join('/');
const doiPattern = /10\.\d{4,9}\/[a-z0-9._;()/+:%-]+/gi;
export function canonicalDoi(value = '') {
  const input = String(value).trim().replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '').replace(/^doi:\s*/i, '');
  return /^10\.\d{4,9}\/[a-z0-9._;()/+:%-]+$/i.test(input) ? input.toLowerCase() : '';
}

function doiFromText(value) {
  let cleaned = value.replace(/[.,;:]+$/, '');
  while (cleaned.endsWith(')') && cleaned.split(')').length > cleaned.split('(').length) cleaned = cleaned.slice(0, -1);
  return canonicalDoi(cleaned);
}

export function plainText(value) {
  return String(value ?? '').replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|template|noscript)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<(?:\/p|\/li|\/div|br)\b[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&(?:amp|lt|gt|quot|apos|nbsp|#39);/gi, item => ({
      '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'", '&nbsp;': ' ', '&#39;': "'",
    })[item.toLowerCase()]);
}

function markdownBody(value) {
  let fence = '';
  return value.replace(/<!--[\s\S]*?-->/g, match => match.replace(/[^\r\n]/g, ' '))
    .split('\n').map(line => {
      const mark = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
      if (fence) {
        if (mark?.[0] === fence[0] && mark.length >= fence.length) fence = '';
        return '';
      }
      if (mark) { fence = mark; return ''; }
      return line.replace(/`+[^`]*`+/g, '');
    }).join('\n');
}

export function parseBibliography(text) {
  const byKey = new Map();
  const ambiguous = new Set();
  for (const entry of text.split(/(?=@\w+\s*[{(])/)) {
    const key = /@\w+\s*[{(]\s*([^,\s]+)\s*,/i.exec(entry)?.[1];
    const doi = canonicalDoi(/\bdoi\s*=\s*[{"]([^}"]+)[}"]/i.exec(entry)?.[1]);
    const title = /\btitle\s*=\s*[{"]([^}"]+)[}"]/i.exec(entry)?.[1]?.replaceAll('{', '').trim();
    if (!key || !doi || ambiguous.has(key)) continue;
    if (byKey.has(key) && byKey.get(key).doi !== doi) {
      byKey.delete(key);
      ambiguous.add(key);
    } else {
      byKey.set(key, { doi, title: title || doi });
    }
  }
  return byKey;
}

async function readBounded(path) {
  const info = await stat(path).catch(error => { if (error.code !== 'ENOENT') throw error; });
  if (!info) return '';
  if (!info.isFile() || info.size > 256_000) throw new Error('File exceeds the workspace input limit or is not a regular file');
  return readFile(path, 'utf8');
}

export async function readVault(root) {
  let bibliography = '';
  const warnings = [];
  try {
    const entry = (await readdir(root, { withFileTypes: true })).find(item => item.name === 'library.bib' && item.isFile());
    if (entry) bibliography = await readBounded(join(root, entry.name));
  } catch (error) { warnings.push(error.message); }
  const sources = parseBibliography(bibliography);
  const files = [];
  async function walk(directory, prefix = '', depth = 0) {
    const entries = await readdir(directory, { withFileTypes: true }).catch(error => {
      if (error.code !== 'ENOENT') warnings.push(error.message);
      return [];
    });
    for (const entry of entries) {
      if (entry.name.startsWith('.') || files.length >= 250) continue;
      const path = join(directory, entry.name);
      const relative = prefix + entry.name;
      if (entry.isDirectory() && depth < 4) await walk(path, relative + '/', depth + 1);
      const ext = extname(entry.name).toLowerCase();
      if (!entry.isFile() || !['.md', '.txt', '.html', '.json'].includes(ext)) continue;
      try {
        const content = await readBounded(path);
        const body = ext === '.html' ? plainText(content) : ext === '.md' ? markdownBody(content) : content;
        if (ext === '.json') JSON.parse(body);
        files.push({ path: relative, title: /^#\s+(.+)$/m.exec(body)?.[1]?.slice(0, 150) || basename(entry.name, ext), body, digest: hash(content) });
      } catch (error) { warnings.push(relative + ': ' + error.message); }
    }
  }
  const notesFolder = (await readdir(root, { withFileTypes: true }).catch(() => [])).find(item => item.name === 'notes' && item.isDirectory());
  if (notesFolder) await walk(join(root, 'notes'));
  return { sources, files, warnings };
}

export function indexVault(vault) {
  const known = new Set([...vault.sources.values()].map(item => item.doi));
  return vault.files.map(file => {
    const passages = [];
    const occurrences = new Map();
    const links = new Set();
    const lines = file.body.split(/\r?\n/);
    for (const [index, line] of lines.entries()) {
      for (const link of line.matchAll(/\[\[([^\]|#]+)(?:[#|][^\]]*)?\]\]/g)) links.add(link[1].trim());
      for (const sentence of line.match(/[^\n]+?(?:[.!?](?=\s|$)|$)/g) ?? []) {
        const exact = sentence.trim();
        const matches = new Set([...exact.matchAll(/(?:\[|;\s*|\s)-?@([\w:.-]+)/g)]
          .map(match => vault.sources.get(match[1].replace(/[.]+$/, ''))?.doi).filter(Boolean));
        for (const value of exact.match(doiPattern) ?? []) {
          const doi = doiFromText(value);
          if (known.has(doi)) matches.add(doi);
        }
        for (const doi of matches) {
          const key = hash(doi + '\0' + exact);
          const count = (occurrences.get(key) ?? 0) + 1;
          occurrences.set(key, count);
          passages.push({ doi, text: exact.slice(0, 900), line: index + 1, key: key + ':' + count,
            context: lines.slice(Math.max(0, index - 2), index + 3).join('\n').slice(0, 1600), multiple: matches.size > 1 });
        }
      }
    }
    return { path: file.path, title: file.title, digest: file.digest, passages, links: [...links] };
  });
}

export function classifyPassage(passage) {
  const sentence = passage.text.toLowerCase();
  const acknowledgment = /\b(retract(?:ed|ion)|withdrawn)\b/;
  const historical = /\b(example|illustrat\w*|case study|lesson|histor\w*|teach\w*|discuss\w*|account|chronolog\w*|document\w*)\b/;
  const reliance = /\b(?:us(?:e|es|ed|ing)|rely|relies|relied|take|takes|adopt\w*|assum\w*|calibrat\w*|deriv\w*|parameteriz\w*|anchor\w*|inform\w*|incorporat\w*|plug\w*|motivat\w*|based|supports?|evidence|input|underpin\w*|benchmark\w*)\b/;
  const negation = /\b(?:no longer|otherwise not|do not|does not|did not|not used|excluded|omit\w*|avoid\w*)\b/;
  if (passage.multiple) return { kind: 'uncertain', reason: 'Several papers share this passage and need separate attribution.' };
  if (acknowledgment.test(sentence) && (negation.test(sentence) || historical.test(sentence) && !reliance.test(sentence))) {
    return { kind: 'historical', reason: 'The citation explicitly discusses the withdrawal or retraction in context.' };
  }
  if (reliance.test(sentence) && !negation.test(sentence)) {
    return { kind: 'reliant', reason: 'The passage appears to use the paper as evidence, an input, or a benchmark.' };
  }
  if (acknowledgment.test(passage.context.toLowerCase())) {
    return { kind: 'uncertain', reason: 'A nearby sentence mentions a retraction. Its relation to this claim needs review.' };
  }
  return { kind: 'uncertain', reason: 'The role of this citation is unclear from the available wording.' };
}

const cleanDate = parts => {
  if (!Array.isArray(parts) || !Number.isInteger(parts[0]) || parts[0] < 1000 || parts[0] > 9999) return '';
  return parts.slice(0, 3).map((part, index) => String(part).padStart(index ? 2 : 4, '0')).join('-');
};
const dateOf = value => cleanDate(value?.['date-parts']?.[0]);

export function normalizeUpdates(records, doi) {
  const notices = new Map();
  for (const record of records) {
    for (const relation of record['update-to'] ?? []) {
      if (canonicalDoi(relation.DOI) !== doi) continue;
      const type = String(relation.type ?? '').toLowerCase().replaceAll('-', '_');
      if (!['retraction', 'partial_retraction', 'correction', 'erratum', 'expression_of_concern', 'withdrawal', 'reinstatement', 'removal', 'addendum'].includes(type)) continue;
      const noticeDoi = canonicalDoi(record.DOI) || doi;
      const date = dateOf(relation.updated) || dateOf(record.published);
      const id = [doi, noticeDoi, type, noticeDoi === doi ? date : ''].join('|');
      const previous = notices.get(id);
      const sources = [...new Set([...(previous?.sources ?? []), relation.source === 'retraction-watch' ? 'Retraction Watch' : 'Publisher metadata'])].sort();
      notices.set(id, { id, doi, noticeDoi, type, date: date || previous?.date || '', sources, url: sourceUrl(noticeDoi) });
    }
  }
  return [...notices.values()].sort((a, b) => b.date.localeCompare(a.date));
}

const terms = value => plainText(value).normalize('NFKD').toLowerCase().match(/[a-z0-9]+/g) ?? [];
const commonWords = new Set(['and', 'the', 'for', 'with', 'from', 'into', 'using', 'study', 'based', 'research']);
function paperMetadata(work, doi, title) {
  return { doi, title, venue: plainText(work['container-title']?.[0]).slice(0, 140),
    date: dateOf(work.published) || dateOf(work.issued), url: sourceUrl(doi),
    references: [...new Set((work.reference ?? []).map(ref => canonicalDoi(ref.DOI)).filter(Boolean))].slice(0, 120) };
}

export function rankWorks(records, topic) {
  const query = [...new Set(terms(topic.query).filter(word => word.length > 1 && !commonWords.has(word)))];
  const ranked = new Map();
  for (const work of records) {
    const doi = canonicalDoi(work.DOI);
    const title = plainText(work.title?.[0]).trim().slice(0, 350);
    if (!doi || !title || work['update-to']?.length || /^(retraction|withdrawal|corrigendum|erratum|editorial expression of concern)\b/i.test(title)) continue;
    const abstract = plainText(work.abstract).replace(/\s+/g, ' ').trim();
    const titleTerms = new Set(terms(title));
    const metadata = new Set(terms([title, abstract, ...(work.subject ?? [])].join(' ')));
    const matched = query.filter(token => metadata.has(token) || metadata.has(token + 's') || (token.endsWith('s') && metadata.has(token.slice(0, -1))));
    const score = matched.length / Math.max(query.length, 1);
    if (score < (query.length <= 2 ? 1 : 0.6)) continue;
    const paper = { ...paperMetadata(work, doi, title),
      summary: abstract.match(/^.{1,380}?(?:[.!?](?=\s|$)|$)/)?.[0] || abstract.slice(0, 380),
      reason: 'Matched ' + matched.join(', '),
      score: score + query.filter(token => titleTerms.has(token)).length / Math.max(query.length, 1) / 4 };
    if (!ranked.has(doi) || ranked.get(doi).score < paper.score) ranked.set(doi, paper);
  }
  return [...ranked.values()].sort((a, b) => b.score - a.score || b.date.localeCompare(a.date));
}

export function createSource({ snapshot, fetcher = fetch, email = '' } = {}) {
  async function get(params, signal) {
    const url = new URL('https://api.crossref.org/works');
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    if (email) url.searchParams.set('mailto', email);
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const response = await fetcher(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
          redirect: 'error', headers: { 'User-Agent': 'Aftercite/1.0' } });
        if (!response.ok) {
          const error = new Error('Crossref returned HTTP ' + response.status);
          error.retryable = response.status === 429 || response.status >= 500;
          error.retryAfter = Math.min(8000, Number(response.headers.get('retry-after')) * 1000 || 0);
          throw error;
        }
        const data = await response.json();
        if (!Array.isArray(data.message?.items)) throw new Error('Crossref returned an unexpected result format');
        return { items: data.message.items, cursor: data.message['next-cursor'] };
      } catch (error) {
        signal.throwIfAborted();
        if (error.retryable === false || attempt === 2) throw error;
        await delay(Math.max(300 * 3 ** attempt, error.retryAfter ?? 0), undefined, { signal });
      }
    }
  }
  return {
    name: snapshot ? 'Offline snapshot' : 'Crossref live',
    async search(topic, signal, now = new Date()) {
      signal.throwIfAborted();
      if (snapshot) return snapshot.works;
      const from = new Date(now.getTime() - topic.days * 86400000).toISOString().slice(0, 10);
      const rows = 40;
      const results = [];
      for (let page = 0; page < 2; page++) {
        const result = await get({ 'query.bibliographic': topic.query,
          filter: 'from-pub-date:' + from + ',type:journal-article',
          sort: 'score', order: 'desc', rows, offset: page * rows }, signal);
        results.push(...result.items);
        if (result.items.length < rows) break;
      }
      return results;
    },
    async findPapers(query, signal) {
      signal.throwIfAborted();
      const exact = canonicalDoi(query);
      const items = snapshot ? snapshot.works : (await get(exact
        ? { filter: 'doi:' + exact, rows: 1 }
        : { 'query.bibliographic': query, sort: 'score', rows: 10 }, signal)).items;
      const results = new Map();
      const words = terms(query).filter(word => !commonWords.has(word));
      for (const work of items) {
        const doi = canonicalDoi(work.DOI);
        if (!doi || (exact && doi !== exact)) continue;
        const title = plainText(work.title?.[0]).trim().slice(0, 350);
        if (!exact && (!title || (snapshot && !words.some(word => terms(title).includes(word))))) continue;
        results.set(doi, paperMetadata(work, doi, title || doi));
      }
      return [...results.values()].slice(0, 10);
    },
    async updates(doi, signal) {
      signal.throwIfAborted();
      if (snapshot) return normalizeUpdates(snapshot.updateRecords, doi);
      const items = [];
      let cursor = '*';
      for (let page = 0; page < 4 && cursor; page++) {
        const result = await get({ filter: 'updates:' + doi, rows: 30, cursor, select: 'DOI,update-to,published' }, signal);
        items.push(...result.items);
        cursor = result.items.length < 30 ? '' : result.cursor;
      }
      if (cursor) throw new Error('Crossref update history exceeds this run’s page limit');
      return normalizeUpdates(items, doi);
    },
  };
}
