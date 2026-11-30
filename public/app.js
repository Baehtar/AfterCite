import { buildGraph, mountGraph } from './graph.js';
import { captureStopFrame, shatterStopFrame } from './stop-animation.js';

const $ = id => document.getElementById(id);
const descriptions = {
  graph: ['Knowledge graph', 'Follow the connections between your papers, notes, and publisher updates.'],
  find: ['Find a paper', 'Search by title or DOI, then choose the exact paper to watch for publisher updates.'],
  papers: ['Paper library', 'Browse papers discovered by your watches and references used in your notes.'],
  agenda: ['Reading agenda', 'See what to read next and which sources need a second look.'],
  reviews: ['Review queue', 'Inspect passages affected by a correction, retraction, or other publisher update.'],
  updates: ['Publication updates', 'See which papers have been corrected, retracted, or otherwise updated.'],
  activity: ['Run history', 'Inspect source checks, citation decisions, and saved changes.'],
};
let state, data, selected, view = 'graph', toastTimer, refreshTimer, fetching = false, pending = false;
let displayedList = '', displayedTopics = '';
const map = mountGraph($('network'), $('network-pulses'), id => choose(id));

function mountGlassScene(canvas) {
  const ctx = canvas.getContext('2d');
  const tau = Math.PI * 2;
  const outline = [[0, -.76], [.7, .46], [-.72, .39]];
  const faces = [[0, 1, 2], [5, 4, 3], [0, 3, 4, 1], [1, 4, 5, 2], [2, 5, 3, 0]];
  const shapes = [1.12, .8, 1.24, .87, 1.3, .9, 1.17, .81, 1.28].map((size, index) => ({
    size, angle: index * tau / 9 + .16, phase: index * 2.17,
  }));
  let width = 0, height = 0, time = 0, previous = 0, frame = 0, playing = false;
  let targetX = 0, targetY = 0, pointerX = 0, pointerY = 0;

  function draw() {
    if (!width || !height) return;
    ctx.clearRect(0, 0, width, height);
    const unit = Math.min(width * .145, height * .64);
    const radius = Math.min(width * .267, height * 1.64);
    const focalLength = height * 3.4;
    const lightCenter = width * .75;
    const projected = [];
    for (const { size, angle, phase } of shapes) {
      const orbit = angle + time * .25;
      const x = radius * Math.cos(orbit);
      const y = height * .43 * Math.sin(orbit) - x * .15;
      const z = unit * Math.sin(orbit) * .93 + unit * .25 * Math.cos(phase + time * .7);
      const ax = phase + time * (.3 + size * .22);
      const ay = phase * .65 - time * (.34 + size * .14);
      const az = phase * .25 + orbit * .82;
      const cx = Math.cos(ax), sx = Math.sin(ax), cy = Math.cos(ay), sy = Math.sin(ay);
      const cz = Math.cos(az), sz = Math.sin(az);
      const vertices = [-.115, .115].flatMap(depth => outline.map(([vx, vy]) => {
        const ry = vy * cx - depth * sx;
        const rz = vy * sx + depth * cx;
        const rx = vx * cy + rz * sy;
        const distance = z + (rz * cy - vx * sy) * size * unit;
        const perspective = focalLength / (focalLength - distance);
        return {
          x: lightCenter + (x + (rx * cz - ry * sz) * size * unit + pointerX * 23) * perspective,
          y: height * .51 + (y + (rx * sz + ry * cz) * size * unit + pointerY * 16) * perspective,
          z: distance,
        };
      }));
      for (const [index, face] of faces.entries()) {
        const polygon = face.map(vertex => vertices[vertex]);
        const [a, b, c] = polygon;
        const winding = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
        if (winding >= -1) continue;
        projected.push({ polygon, depth: polygon.reduce((sum, vertex) => sum + vertex.z, 0) / polygon.length,
          edge: index > 1, sheen: .5 + .5 * Math.cos(ay + phase + index * 1.9) });
      }
    }
    projected.sort((a, b) => a.depth - b.depth);
    for (const { polygon, edge, sheen } of projected) {
      const left = Math.min(...polygon.map(point => point.x));
      const right = Math.max(...polygon.map(point => point.x));
      const top = Math.min(...polygon.map(point => point.y));
      const bottom = Math.max(...polygon.map(point => point.y));
      const spread = ctx.createLinearGradient(left, top, right + 1, bottom);
      spread.addColorStop(0, edge ? "#eaf8ff" : "#f6fcffed");
      spread.addColorStop(.42 + sheen * .15, edge ? "#4587d3e3" : "#8fc6f5d4");
      spread.addColorStop(.57 + sheen * .15, edge ? "#d4f2ffed" : "#e9f8ffde");
      spread.addColorStop(1, edge ? "#4c74cfe0" : "#6596ded0");
      ctx.beginPath();
      polygon.forEach(({x, y}, index) => index ? ctx.lineTo(x, y) : ctx.moveTo(x, y));
      ctx.closePath();
      ctx.fillStyle = spread;
      ctx.fill();
      ctx.strokeStyle = edge ? "#aecff0" : "#f7fdffdc";
      ctx.lineWidth = edge ? 1.2 : 1.55;
      ctx.lineJoin = "round";
      ctx.stroke();
    }
  }

  function tick(now) {
    const elapsed = previous ? Math.min((now - previous) / 1000, .05) : 0;
    time += elapsed;
    previous = now;
    pointerX += (targetX - pointerX) * .065;
    pointerY += (targetY - pointerY) * .065;
    draw();
    frame = requestAnimationFrame(tick);
  }
  new ResizeObserver(() => {
    const bounds = canvas.getBoundingClientRect();
    width = bounds.width;
    height = bounds.height;
    const density = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(width * density);
    canvas.height = Math.round(height * density);
    ctx.setTransform(density, 0, 0, density, 0, 0);
    draw();
  }).observe(canvas);
  window.addEventListener('pointermove', event => {
    if (!playing || event.pointerType !== 'mouse') return;
    targetX = event.clientX / innerWidth * 2 - 1;
    targetY = event.clientY / innerHeight * 2 - 1;
  }, { passive: true });
  document.addEventListener('visibilitychange', () => { previous = 0; });
  return active => {
    if (playing === active) return;
    playing = active;
    previous = 0;
    if (playing) frame = requestAnimationFrame(tick);
    else cancelAnimationFrame(frame);
  };
}

const motionPreference = window.matchMedia('(prefers-reduced-motion: reduce)');
const motionButton = $('glass-motion');
const playGlass = mountGlassScene($('glass-scene'));
const sleepScreen = $('sleep-screen');
let motionEnabled = !motionPreference.matches;
let stopping = false;
let finishFall;
function syncMotion() {
  const playing = motionEnabled && !stopping && !document.body.classList.contains('agent-asleep');
  playGlass(playing);
  map.setMotion(playing);
  motionButton.textContent = motionEnabled ? 'Pause animation' : 'Play animation';
}
syncMotion();
motionButton.hidden = false;
motionButton.onclick = () => { motionEnabled = !motionEnabled; syncMotion(); };
motionPreference.addEventListener('change', event => { motionEnabled = !event.matches; syncMotion(); });

function showSleepScreen(frame, origin) {
  if (sleepScreen.open) return;
  document.body.classList.add('agent-asleep');
  syncMotion();
  if ($('topic-dialog').open) $('topic-dialog').close();
  sleepScreen.classList.toggle('falling', Boolean(frame));
  sleepScreen.showModal();
  const ready = () => {
    finishFall = undefined;
    sleepScreen.classList.remove('falling');
    if (sleepScreen.open) $('wake').focus({ preventScroll: true });
  };
  if (frame) finishFall = shatterStopFrame(frame, origin, sleepScreen, motionPreference, ready);
  else ready();
}
function closeSleepScreen() {
  if (!document.body.classList.contains('agent-asleep')) return;
  sleepScreen.close();
  finishFall?.();
  document.body.classList.remove('agent-asleep');
  $('wake-error').textContent = '';
  syncMotion();
  $('stop').focus({ preventScroll: true });
}
sleepScreen.addEventListener('cancel', event => event.preventDefault());

function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}
function link(text, url) {
  const anchor = el('a', text);
  anchor.href = url;
  if (url.startsWith('https://doi.org/')) { anchor.target = '_blank'; anchor.rel = 'noopener'; }
  return anchor;
}
function choice(text, fn, className = 'connection') {
  const button = el('button', text, className);
  button.type = 'button';
  button.onclick = fn;
  return button;
}
function badge(text, alert = false) { return el('span', text, 'badge' + (alert ? ' alert' : '')); }
function date(value) {
  if (!value) return 'Date unavailable';
  if (value.length <= 10) return value;
  return new Date(value).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
}
function toast(message) {
  $('toast').textContent = message;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, 4500);
}
async function request(path, options) {
  const response = await fetch(path, options);
  const json = await response.json();
  if (!response.ok) throw new Error(json.error || 'A scan is already running.');
  return json;
}
const post = (url, body) => request(url, { method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body ?? {}) });
function navigate(destination) {
  view = destination;
  $('title').textContent = descriptions[view][0];
  $('subtitle').textContent = descriptions[view][1];
  $('graph-view').hidden = view !== 'graph';
  $('list-view').hidden = view === 'graph' || view === 'find';
  $('paper-finder').hidden = view !== 'find';
  for (const nav of document.querySelectorAll('[data-view]')) {
    nav.classList.toggle('chosen', nav.dataset.view === view);
    if (nav.dataset.view === view) nav.setAttribute('aria-current', 'page');
    else nav.removeAttribute('aria-current');
  }
  if (state) render();
}
function choose(id, center = false) {
  selected = id;
  if (view !== 'graph') navigate('graph');
  map.focus(id, center);
  inspector();
}

function citationLocations(doi) {
  const locations = state.notes.flatMap(note => note.passages.filter(passage => passage.doi === doi)
    .map(passage => ({ note, passage })));
  const details = el('details', undefined, 'citation-locations');
  details.append(el('summary', 'Cited in ' + locations.length + (locations.length === 1 ? ' passage' : ' passages')));
  for (const { note, passage } of locations) {
    const item = el('div');
    item.append(el('p', 'notes/' + note.path + ' · line ' + passage.line), el('blockquote', passage.text));
    details.append(item);
  }
  if (!locations.length) details.append(el('p', 'No citations found in the indexed notes.'));
  return details;
}

function inspector() {
  const panel = $('inspector');
  panel.replaceChildren(el('h2', 'Node details'));
  const node = data?.nodes.find(item => item.id === selected) ?? data?.nodes.find(item => item.type === 'topic');
  if (!node) {
    panel.append(el('p', 'Select a node on the graph to see its sources and connections.'));
    return;
  }
  panel.append(el('div', { topic: 'Watched topic', paper: 'Paper', note: 'Research note', notice: 'Publisher update' }[node.type], 'eyebrow'));
  panel.append(el('h3', node.title));
  const item = node.data;
  if (node.type === 'topic') {
    panel.append(el('p', item.scanned ? 'Last checked ' + date(item.scanned) : 'Waiting for first scan'));
  }
  if (node.type === 'paper') {
    panel.append(el('p', [item.venue, item.date].filter(Boolean).join(' · ') || 'Workspace reference'));
    if (item.summary) panel.append(el('p', item.summary));
    if (item.reason) panel.append(el('p', item.reason));
    panel.append(link('Open DOI ↗', item.url), citationLocations(item.doi));
    const plan = state.agenda.find(entry => entry.doi === item.doi);
    if (plan) panel.append(el('div', plan.status === 'revisit' ? 'Evidence to revisit' : 'On reading agenda', 'section-label'));
  }
  if (node.type === 'note') {
    panel.append(el('p', 'notes/' + item.path));
    for (const passage of item.passages.slice(0, 5)) panel.append(el('p', 'Line ' + passage.line + ' · ' + passage.text));
  }
  if (node.type === 'notice') {
    panel.append(el('p', date(item.date) + ' · ' + item.sources.join(' + ')), link('Open publication record ↗', item.url));
  }
  const links = data.edges.filter(edge => edge.from === node.id || edge.to === node.id);
  if (links.length) {
    panel.append(el('h3', node.type === 'topic' ? 'Papers in this topic' : 'Connections', 'section-label'));
    const connections = el('div', undefined, 'connections');
    for (const edge of links) {
      const outgoing = edge.from === node.id;
      const other = data.nodes.find(candidate => candidate.id === (outgoing ? edge.to : edge.from));
      const incomingLabel = { tracks: 'Tracked by', cites: 'Cited by', updates: 'Updated by', 'links to': 'Linked from' };
      const relation = outgoing ? edge.relation[0].toUpperCase() + edge.relation.slice(1) : incomingLabel[edge.relation];
      const button = choice(other.title, () => choose(other.id, true));
      if (node.type !== 'topic') button.append(el('small', relation));
      connections.append(button);
    }
    panel.append(connections);
  }
}

let displayedPaperWatches = '';
const watchesInProgress = new Set();

function renderPaperFinder() {
  const watches = state?.watchedPapers ?? [];
  const watched = new Set(watches.map(item => item.doi));
  const resultPanel = $('paper-search-results');
  for (const button of resultPanel.querySelectorAll('[data-paper-doi]')) {
    const doi = button.dataset.paperDoi;
    button.disabled = watched.has(doi) || watchesInProgress.has(doi);
    button.textContent = watched.has(doi) ? 'Watching' : watchesInProgress.has(doi) ? 'Adding…' : 'Watch paper';
  }
  const papers = new Map((state?.papers ?? []).map(paper => [paper.doi, paper]));
  const watchedByDoi = new Map(watches.map(watch => [watch.doi, { ...watch, paper: papers.get(watch.doi), notices: [] }]));
  for (const notice of state?.notices ?? []) watchedByDoi.get(notice.doi)?.notices.push(notice);
  const signature = JSON.stringify([...watchedByDoi.values()]);
  if (signature === displayedPaperWatches) return;
  displayedPaperWatches = signature;
  $('paper-watches').replaceChildren(...[...watchedByDoi.values()].map(({ paper, checked, notices }) => {
    const row = el('article', undefined, 'list-entry');
    row.append(el('h3', paper.title), el('p', [paper.venue, paper.date, paper.doi].filter(Boolean).join(' · ')));
    row.append(el('p', checked ? 'Last checked ' + date(checked) : 'Waiting for its first publisher check'));
    for (const notice of notices.sort((a, b) => b.date.localeCompare(a.date))) {
      row.append(link(notice.type.replaceAll('_', ' ') + ' ↗', notice.url));
    }
    return row;
  }));
  if (!watches.length) $('paper-watches').append(el('p', 'Choose a result above to start watching a paper.'));
}

$('paper-search-form').onsubmit = async event => {
  event.preventDefault();
  const form = $('paper-search-form'), status = $('paper-search-status');
  const submit = form.querySelector('button');
  const query = $('paper-query').value.trim();
  submit.disabled = true;
  status.textContent = 'Searching papers…';
  $('paper-search-results').replaceChildren();
  try {
    const foundPapers = await request('/api/papers/search?q=' + encodeURIComponent(query));
    status.textContent = foundPapers.length ? foundPapers.length + (foundPapers.length === 1 ? ' result' : ' results') : 'No matching paper found.';
    $('paper-search-results').replaceChildren(...foundPapers.map(paper => {
      const row = el('article', undefined, 'list-entry');
      const button = choice('Watch paper', async () => {
        watchesInProgress.add(paper.doi);
        renderPaperFinder();
        try { await post('/api/paper-watches', { doi: paper.doi }); await refresh(); }
        catch (error) { toast(error.message); }
        finally { watchesInProgress.delete(paper.doi); renderPaperFinder(); }
      }, 'quiet');
      button.dataset.paperDoi = paper.doi;
      row.append(el('h3', paper.title), el('p', [paper.venue, paper.date, paper.doi].filter(Boolean).join(' · ')),
        link('Open DOI ↗', paper.url), button);
      return row;
    }));
    renderPaperFinder();
  } catch (error) { status.textContent = error.message; }
  finally { submit.disabled = false; }
};

function displayList() {
  const panel = $('list-view');
  const inputs = {
    papers: [state.papers, state.agenda, state.notices, state.notes],
    agenda: [state.papers, state.agenda, state.notices, state.notes],
    reviews: [state.reviews],
    updates: [state.notices, state.papers],
    activity: [state.runs, state.events],
  };
  const signature = JSON.stringify([view, inputs[view]]);
  if (signature === displayedList) return;
  displayedList = signature;
  const expanded = new Set([...panel.querySelectorAll('details[open]')].map(details => details.dataset.run));
  panel.replaceChildren();
  const head = el('header');
  head.append(el('h2', { papers: 'Library', agenda: 'Upcoming reading', reviews: 'Citation reviews',
    updates: 'Publisher records', activity: 'Recorded runs' }[view]));
  if (view === 'agenda') head.append(choice('View library', () => navigate('papers'), 'quiet'));
  panel.append(head);
  const papersByDoi = new Map(state.papers.map(paper => [paper.doi, paper]));
  const ordered = [...state.papers].sort((a, b) => (b.date ?? '').localeCompare(a.date ?? ''));
  function listPaper(paper, status) {
    if (!paper) return;
    const row = el('article', undefined, 'list-entry');
    row.append(el('h3', paper.title));
    if (status) row.append(badge(status === 'revisit' ? 'Evidence to revisit' : 'To read', status === 'revisit'));
    const notices = state.notices.filter(item => item.doi === paper.doi);
    for (const notice of notices) row.append(badge(notice.type.replaceAll('_', ' '), notice.type === 'retraction'));
    row.append(el('p', [paper.venue, paper.date, paper.doi].filter(Boolean).join(' · ')));
    if (paper.summary) row.append(el('p', paper.summary));
    if (paper.reason) row.append(el('p', paper.reason));
    row.append(link('Open DOI ↗', paper.url));
    if (data.nodes.some(node => node.id === 'paper:' + paper.doi)) {
      row.append(choice('Show on map', () => choose('paper:' + paper.doi, true), 'quiet'));
    }
    row.append(citationLocations(paper.doi));
    panel.append(row);
  }
  if (view === 'papers') ordered.forEach(paper => listPaper(paper, state.agenda.find(item => item.doi === paper.doi)?.status));
  if (view === 'agenda') {
    [...state.agenda].sort((a, b) => (a.status === 'revisit' ? 0 : 1) - (b.status === 'revisit' ? 0 : 1))
      .forEach(item => listPaper(papersByDoi.get(item.doi), item.status));
  }
  if (view === 'reviews') {
    for (const review of [...state.reviews].sort((a, b) => Number(Boolean(a.resolved)) - Number(Boolean(b.resolved)))) {
      const row = el('article', undefined, 'list-entry');
      row.append(badge(review.superseded ? 'Passage changed' : review.resolved ? 'Resolved' : review.kind === 'reliant' ? 'Evidence affected' : 'Review attribution', !review.resolved),
        el('h3', review.title), el('p', 'notes/' + review.path + ' · line ' + review.line), el('blockquote', review.passage),
        el('p', review.reason), link('Open ' + review.notice.type.replaceAll('_', ' ') + ' record ↗', review.notice.url));
      if (!review.resolved) row.append(choice('Mark reviewed', async () => {
        try { await post('/api/reviews/' + review.id + '/resolve'); await refresh(); }
        catch (error) { toast(error.message); }
      }, 'quiet'));
      panel.append(row);
    }
  }
  if (view === 'updates') {
    const notices = [...state.notices].sort((a, b) => b.date.localeCompare(a.date));
    for (const notice of notices) {
      const row = el('article', undefined, 'list-entry');
      row.append(badge(notice.type.replaceAll('_', ' '), ['retraction', 'withdrawal'].includes(notice.type)),
        el('h3', papersByDoi.get(notice.doi)?.title ?? notice.doi),
        el('p', date(notice.date) + ' · ' + notice.sources.join(' + ')), link('Open publication record ↗', notice.url));
      if (data.nodes.some(node => node.id === 'notice:' + notice.id)) {
        row.append(choice('Show on map', () => choose('notice:' + notice.id, true), 'quiet'));
      }
      panel.append(row);
    }
  }
  if (view === 'activity') {
    for (const run of state.runs) {
      const row = el('article', undefined, 'list-entry');
      const summary = run.report;
      row.append(badge(run.status, ['failed', 'partial', 'cancelled'].includes(run.status)));
      row.append(el('h3', run.trigger), el('p', date(run.started) + ' · ' + run.mode));
      if (summary?.newPapers !== undefined) {
        row.append(el('p', summary.newPapers + ' papers added · ' + summary.reviewTasks + ' new reviews · ' + summary.scanned + ' status checks'));
      }
      for (const error of summary?.errors ?? []) row.append(el('p', error, 'error'));
      const events = state.events.filter(event => event.run === run.id);
      if (events.length) {
        const details = el('details');
        details.dataset.run = run.id;
        details.open = expanded.has(run.id);
        details.append(el('summary', events.length + ' recent events'));
        for (const event of [...events].reverse().slice(0, 20)) details.append(el('p', event.step + ' · ' + describe(event)));
        row.append(details);
      }
      row.append(link('Download audit trace ↓', '/api/trace/' + run.id));
      panel.append(row);
    }
  }
  if (panel.children.length === 1) panel.append(el('p', 'Nothing here yet. Run a scan to check the workspace.', 'list-entry'));
}

function describe(event) {
  if (!event) return '';
  const detail = event.detail;
  return detail.message || detail.reason || detail.topic || detail.doi ||
    (detail.notes !== undefined ? detail.notes + ' notes · ' + detail.references + ' bibliography entries' : '');
}
function render() {
  if (stopping) return;
  if (state.sleeping) { showSleepScreen(); return; }
  closeSleepScreen();
  data = buildGraph(state);
  if (selected && !data.nodes.some(node => node.id === selected)) selected = undefined;
  $('paper-total').textContent = state.papers.length;
  $('agenda-total').textContent = state.agenda.length;
  const open = state.reviews.filter(review => !review.resolved).length;
  $('open-total').textContent = open;
  $('review-count').textContent = open;
  $('review-count').hidden = !open;
  $('notice-total').textContent = state.notices.length;
  const topics = JSON.stringify(state.topics.map(({ id, name }) => [id, name]));
  if (topics !== displayedTopics) {
    displayedTopics = topics;
    $('topics').replaceChildren(...state.topics.map(topic => {
      const button = choice(topic.name, () => choose('topic:' + topic.id, true), 'topic-item');
      button.prepend(el('i'));
      return button;
    }));
  }
  $('mode').textContent = state.mode;
  $('schedule').textContent = state.nextScan ? 'Next check ' + date(state.nextScan) : 'Manual scans';
  $('scan').disabled = Boolean(state.active);
  $('stop').hidden = false;
  $('stop').textContent = state.active ? 'Stop run' : 'Sleep agent';
  $('run-dot').classList.toggle('working', Boolean(state.active));
  const latest = state.runs[0];
  const lastEvent = state.events.at(-1);
  const messages = { completed: 'Scan complete', partial: 'Scan finished with warnings', failed: 'Scan failed', cancelled: 'Scan stopped', interrupted: 'Previous run interrupted' };
  $('run-label').textContent = state.active ? lastEvent?.step || 'Scanning' : messages[latest?.status] || 'Ready to scan';
  $('run-detail').textContent = state.active ? describe(lastEvent) : latest?.finished ? 'Last run ' + date(latest.finished)
    : 'Track a topic to begin watching for new papers.';
  if (view === 'graph') {
    $('graph-count').textContent = data.nodes.length + ' nodes · ' + data.edges.length + ' connections';
    $('graph-empty').hidden = Boolean(data.nodes.length);
    map.set(data);
    map.focus(selected);
    inspector();
    const search = $('search');
    if (search === document.activeElement && search.value.trim()) searchNodes();
  } else if (view === 'find') renderPaperFinder();
  else displayList();
}
async function refresh() {
  if (fetching) { pending = true; return; }
  fetching = true;
  try { state = await request('/api/state'); render(); }
  catch (error) { toast(error.message); }
  finally {
    fetching = false;
    if (pending) { pending = false; scheduleRefresh(); }
  }
}
function scheduleRefresh() {
  if (refreshTimer) return;
  refreshTimer = setTimeout(() => { refreshTimer = undefined; refresh(); }, 80);
}
function searchNodes() {
  const term = $('search').value.trim().toLowerCase();
  const found = term ? (data?.nodes ?? []).filter(node => node.title.toLowerCase().includes(term) ||
    node.data.doi?.includes(term)).slice(0, 12) : [];
  $('search-results').replaceChildren(...found.map(node => choice(node.title, () => {
    $('search').value = '';
    $('search-results').hidden = true;
    choose(node.id, true);
  })));
  if (term && !found.length) $('search-results').append(el('button', 'No matching nodes'));
  $('search-results').hidden = !term;
}

for (const item of document.querySelectorAll('[data-view],[data-link]')) item.onclick = () => navigate(item.dataset.view ?? item.dataset.link);
$('show-runs').onclick = () => navigate('activity');
$('zoom-in').onclick = () => map.zoom(1.24);
$('zoom-out').onclick = () => map.zoom(0.806);
$('zoom-reset').onclick = () => { choose(undefined); map.fit(); };
$('search').addEventListener('input', searchNodes);
$('search').addEventListener('focus', searchNodes);
$('search').addEventListener('keydown', event => {
  if (event.key === 'Enter') $('search-results').querySelector('button')?.click();
  if (event.key === 'Escape') { $('search').value = ''; searchNodes(); }
});
$('graph-view').addEventListener('focusout', event => {
  if (!$('search-results').contains(event.relatedTarget) && event.relatedTarget !== $('search')) $('search-results').hidden = true;
});
$('scan').onclick = async () => {
  try { await post('/api/scan'); await refresh(); } catch (error) { toast(error.message); }
};
$('stop').onclick = async () => {
  if (stopping) return;
  stopping = true;
  $('stop').disabled = true;
  const bounds = $('stop').getBoundingClientRect();
  const origin = { x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2 };
  const requestSleep = post('/api/stop');
  syncMotion();
  const capture = motionPreference.matches || document.hidden ? undefined : captureStopFrame().catch(() => undefined);
  try {
    const result = await requestSleep;
    if (!result.sleeping) throw new Error('The agent did not enter sleep. Reload the dashboard and try again.');
    const frame = capture && await Promise.race([capture, new Promise(resolve => setTimeout(resolve, 450))]);
    showSleepScreen(frame, origin);
  } catch (error) { toast(error.message); }
  finally {
    stopping = false;
    $('stop').disabled = false;
    syncMotion();
    await refresh();
  }
};
$('wake').onclick = async () => {
  $('wake').disabled = true;
  $('wake-error').textContent = '';
  try { await post('/api/wake'); await refresh(); }
  catch (error) { $('wake-error').textContent = error.message; }
  finally { $('wake').disabled = false; }
};
$('add-topic').onclick = () => { $('form-error').textContent = ''; $('topic-dialog').showModal(); };
$('close-dialog').onclick = () => $('topic-dialog').close();
$('topic-form').onsubmit = async event => {
  event.preventDefault();
  const button = event.currentTarget.querySelector('[type=submit]');
  button.disabled = true;
  try {
    await post('/api/topics', Object.fromEntries(new FormData($('topic-form'))));
    $('topic-form').reset();
    $('topic-dialog').close();
    await refresh();
  } catch (error) { $('form-error').textContent = error.message; }
  finally { button.disabled = false; }
};
new EventSource('/api/events').addEventListener('change', scheduleRefresh);
refresh();
