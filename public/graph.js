const radius = { topic: 11, paper: 6.5, note: 5.5, notice: 5.5 };
const relationColors = { tracks: 'topic', cites: 'paper', 'links to': 'note', updates: 'notice' };

export function buildGraph(state) {
  const nodes = [];
  const edges = [];
  const edgeKeys = new Set();
  const add = (type, key, title, data) => nodes.push({ id: type + ':' + key, type, title, data });
  function edge(from, to, relation) {
    if (from === to) return;
    const key = JSON.stringify([from, to, relation]);
    if (edgeKeys.has(key)) return;
    edgeKeys.add(key);
    edges.push({ from, to, relation });
  }
  const noticeCount = new Map();
  for (const notice of state.notices) noticeCount.set(notice.doi, (noticeCount.get(notice.doi) || 0) + 1);
  const priority = new Set(state.reviews.filter(review => !review.resolved).map(review => review.doi));
  const library = [...state.papers].sort((a, b) => Number(priority.has(b.doi)) - Number(priority.has(a.doi)) ||
    (noticeCount.get(b.doi) ?? 0) - (noticeCount.get(a.doi) ?? 0) || b.added.localeCompare(a.added) ||
    (b.date ?? '').localeCompare(a.date ?? ''));
  for (const topic of state.topics.slice(0, 30)) add('topic', topic.id, topic.name, topic);
  for (const paper of library.slice(0, 90)) add('paper', paper.doi, paper.title, paper);
  const knownPapers = new Set(nodes.filter(node => node.type === 'paper').map(node => node.data.doi));
  for (const note of state.notes.slice(0, 45)) add('note', note.path, note.title, note);
  for (const notice of state.notices.filter(notice => knownPapers.has(notice.doi)).slice(0, 65)) {
    const title = notice.type.replaceAll('_', ' ');
    add('notice', notice.id, title[0].toUpperCase() + title.slice(1), notice);
    edge('notice:' + notice.id, 'paper:' + notice.doi, 'updates');
  }
  for (const membership of state.memberships) edge('topic:' + membership.topic, 'paper:' + membership.doi, 'tracks');
  for (const paper of library.slice(0, 90)) {
    for (const doi of paper.references ?? []) edge('paper:' + paper.doi, 'paper:' + doi, 'cites');
  }
  for (const note of state.notes.slice(0, 45)) {
    for (const passage of note.passages) edge('note:' + note.path, 'paper:' + passage.doi, 'cites');
    for (const link of note.links) {
      const matches = state.notes.filter(other => other.title === link || other.path.replace(/\.md$/i, '') === link);
      if (matches.length === 1) edge('note:' + note.path, 'note:' + matches[0].path, 'links to');
    }
  }
  const ids = new Set(nodes.map(node => node.id));
  return { nodes, edges: edges.filter(link => ids.has(link.from) && ids.has(link.to)) };
}

export function mountGraph(canvas, pulseCanvas, select) {
  const ctx = canvas.getContext('2d');
  const pulseCtx = pulseCanvas.getContext('2d');
  let graph = { nodes: [], edges: [] };
  let positions = new Map();
  const manualPositions = new Map();
  let width = 0, height = 0, scale = 1, panX = 0, panY = 0;
  let focused, hover, drag;
  let signature = '';
  let pulseLinks = [], motion = false, pulseFrame = 0, pulseTime = null, previousPaint = null;

  function paintPulses() {
    pulseCtx.clearRect(0, 0, width, height);
    if (pulseTime === null || !pulseLinks.length) return;
    const seconds = pulseTime / 1000;
    // In dense maps, cycle through sets of links to keep the animation readable.
    const groups = Math.ceil(pulseLinks.length / 120);
    const group = Math.floor(seconds / 7) % groups;
    pulseCtx.lineCap = 'round';
    for (let i = group; i < pulseLinks.length; i += groups) {
      const { x, y, dx, dy, length, color, bright, phase } = pulseLinks[i];
      const trail = Math.min(52, length * .54);
      const speed = 132;
      const cycle = (length + trail) / speed + .65;
      const head = ((seconds + phase * cycle) % cycle) * speed;
      const start = Math.max(0, head - trail) / length;
      const end = Math.min(length, head) / length;
      if (end <= start) continue;
      const x1 = x + dx * start, y1 = y + dy * start;
      const x2 = x + dx * end, y2 = y + dy * end;
      const light = pulseCtx.createLinearGradient(x1, y1, x2, y2);
      light.addColorStop(0, 'transparent');
      light.addColorStop(.8, color);
      light.addColorStop(1, color);
      pulseCtx.globalAlpha = bright ? .68 : .48;
      pulseCtx.strokeStyle = light;
      pulseCtx.lineWidth = bright ? 4 : 3;
      pulseCtx.beginPath();
      pulseCtx.moveTo(x1, y1);
      pulseCtx.lineTo(x2, y2);
      pulseCtx.stroke();
    }
    pulseCtx.globalAlpha = 1;
  }

  function canAnimate() {
    return motion && !document.hidden && width > 0 && height > 0 && pulseLinks.length > 0;
  }
  function animate(now) {
    pulseFrame = 0;
    if (!canAnimate()) return;
    if (previousPaint === null || now - previousPaint >= 28) {
      const elapsed = previousPaint === null ? 0 : Math.min(now - previousPaint, 50);
      pulseTime = (pulseTime ?? 0) + elapsed;
      previousPaint = now;
      paintPulses();
    }
    pulseFrame = requestAnimationFrame(animate);
  }
  function syncMotion() {
    if (canAnimate()) {
      if (!pulseFrame) pulseFrame = requestAnimationFrame(animate);
    } else {
      cancelAnimationFrame(pulseFrame);
      pulseFrame = 0;
      previousPaint = null;
    }
  }
  document.addEventListener('visibilitychange', syncMotion);

  function layout() {
    const { nodes, edges } = graph;
    const distance = Math.max(95, Math.min(155, width / 5));
    positions = new Map(nodes.map((node, index) => {
      const angle = index * 2.399963;
      const spread = distance * (0.55 + Math.sqrt(index) * 0.26);
      return [node.id, { x: Math.cos(angle) * spread, y: Math.sin(angle) * spread }];
    }));
    const points = [...positions.values()];
    for (let tick = 0; tick < 125; tick++) {
      const heat = 0.85 * (1 - tick / 145);
      for (let i = 0; i < points.length; i++) {
        const a = points[i];
        a.x *= 0.994; a.y *= 0.994;
        for (let j = i + 1; j < points.length; j++) {
          const b = points[j];
          const dx = b.x - a.x, dy = b.y - a.y;
          const squared = Math.max(25, dx * dx + dy * dy);
          const force = Math.min(0.23, 1550 / (squared * Math.sqrt(squared))) * heat;
          a.x -= dx * force; a.y -= dy * force;
          b.x += dx * force; b.y += dy * force;
        }
      }
      for (const edge of edges) {
        const a = positions.get(edge.from), b = positions.get(edge.to);
        const dx = b.x - a.x, dy = b.y - a.y;
        const length = Math.max(1, Math.hypot(dx, dy));
        const target = edge.relation === 'tracks' ? distance : distance * 0.82;
        const force = (length - target) / length * 0.05 * heat;
        a.x += dx * force; a.y += dy * force;
        b.x -= dx * force; b.y -= dy * force;
      }
    }
    const spreadX = Math.max(1, Math.min(2.1, width / Math.max(1, height)));
    for (const point of points) point.x *= spreadX;
    for (const [id, point] of manualPositions) {
      if (positions.has(id)) positions.set(id, { ...point });
    }
  }
  const screen = point => ({ x: width / 2 + panX + point.x * scale, y: height / 2 + panY + point.y * scale });
  function draw() {
    if (!width || !height) return;
    const pixelRatio = Math.min(devicePixelRatio || 1, 2);
    ctx.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    ctx.clearRect(0, 0, width, height);
    const style = getComputedStyle(canvas);
    const colors = Object.fromEntries([['topic', '--topic'], ['paper', '--paper'], ['note', '--note'], ['notice', '--notice']]
      .map(([type, property]) => [type, style.getPropertyValue(property).trim()]));
    const ink = style.getPropertyValue('--ink').trim();
    const surface = style.getPropertyValue('--map').trim();
    const neighbors = new Set([focused]);
    const points = new Map(graph.nodes.map(node => [node.id, screen(positions.get(node.id))]));
    pulseLinks = [];
    for (const [index, edge] of graph.edges.entries()) {
      if (edge.from === focused) neighbors.add(edge.to);
      if (edge.to === focused) neighbors.add(edge.from);
      const start = points.get(edge.from), end = points.get(edge.to);
      const bright = edge.from === focused || edge.to === focused;
      const color = colors[relationColors[edge.relation]] ?? ink;
      ctx.globalAlpha = bright ? .72 : focused ? .15 : .35;
      ctx.strokeStyle = color;
      ctx.lineWidth = bright ? 1.65 : 1.15;
      ctx.beginPath(); ctx.moveTo(start.x, start.y); ctx.lineTo(end.x, end.y); ctx.stroke();
      const visible = Math.max(start.x, end.x) >= 0 && Math.min(start.x, end.x) <= width &&
        Math.max(start.y, end.y) >= 0 && Math.min(start.y, end.y) <= height;
      if (visible && (!focused || bright)) {
        const dx = end.x - start.x, dy = end.y - start.y;
        const length = Math.hypot(dx, dy);
        if (length >= 12) pulseLinks.push({ ...start, dx, dy, length, color, bright, phase: (index * .618034) % 1 });
      }
    }
    ctx.globalAlpha = 1;
    const labels = [];
    for (const node of graph.nodes) {
      const point = points.get(node.id);
      const size = radius[node.type] * Math.max(0.6, Math.min(1.5, scale));
      const selected = focused === node.id || hover === node.id;
      ctx.globalAlpha = focused && !neighbors.has(node.id) && !selected ? 0.45 : 1;
      ctx.fillStyle = colors[node.type];
      ctx.beginPath(); ctx.arc(point.x, point.y, size, 0, 2 * Math.PI); ctx.fill();
      ctx.strokeStyle = surface;
      ctx.lineWidth = 1.15; ctx.stroke();
      if (selected) {
        ctx.strokeStyle = colors[node.type];
        ctx.lineWidth = 1.2;
        ctx.beginPath(); ctx.arc(point.x, point.y, size + 4, 0, 2 * Math.PI); ctx.stroke();
      }
      if (selected || node.type === 'topic' || graph.nodes.length <= 22 || scale >= 1.4) {
        labels.push({ node, point, size, selected, opacity: ctx.globalAlpha });
      }
    }
    const rectangles = [];
    labels.sort((a, b) => Number(b.selected) - Number(a.selected) ||
      Number(b.node.type === 'topic') - Number(a.node.type === 'topic') ||
      Number(b.node.type === 'notice') - Number(a.node.type === 'notice'));
    for (const { node, point, size, selected, opacity } of labels) {
      const limit = node.type === 'topic' ? 34 : 27;
      const label = node.title.length > limit ? node.title.slice(0, limit - 1) + '…' : node.title;
      ctx.font = (selected || node.type === 'topic' ? '650 ' : '500 ') + '11px ' +
        style.getPropertyValue('--body-font').trim();
      const labelWidth = ctx.measureText(label).width + 8;
      const x = Math.min(Math.max(3, point.x - labelWidth / 2), width - labelWidth - 3);
      const y = point.y + size + 6;
      if (y < 0 || y > height - 17 || rectangles.some(r => x < r.x + r.w && x + labelWidth > r.x && Math.abs(r.y - y) < 17)) continue;
      rectangles.push({ x, y, w: labelWidth });
      ctx.globalAlpha = Math.max(opacity, .65);
      ctx.fillStyle = surface;
      ctx.fillRect(x, y, labelWidth, 17);
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillStyle = selected || node.type === 'topic' ? colors[node.type] : ink;
      ctx.fillText(label, x + labelWidth / 2, y + 9);
    }
    ctx.globalAlpha = 1;
    paintPulses();
    syncMotion();
  }
  function fit() {
    const points = [...positions.values()];
    const maxX = Math.max(1, ...points.map(p => Math.abs(p.x)));
    const maxY = Math.max(1, ...points.map(p => Math.abs(p.y)));
    scale = Math.max(0.15, Math.min(1.65, (width - 116) / (2 * maxX), (height - 90) / (2 * maxY)));
    panX = 0; panY = 0;
  }
  function resize() {
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) {
      width = height = 0;
      syncMotion();
      return;
    }
    width = rect.width; height = rect.height;
    const pixelRatio = Math.min(devicePixelRatio || 1, 2);
    canvas.width = Math.round(width * pixelRatio);
    canvas.height = Math.round(height * pixelRatio);
    pulseCanvas.width = canvas.width;
    pulseCanvas.height = canvas.height;
    pulseCtx.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    layout(); fit(); draw();
  }
  new ResizeObserver(resize).observe(canvas);
  function hit(x, y) {
    return [...graph.nodes].reverse().find(node => {
      const point = screen(positions.get(node.id));
      return Math.hypot(point.x - x, point.y - y) <= radius[node.type] * Math.max(0.6, Math.min(1.5, scale)) + 8;
    });
  }
  function zoom(factor, x = width / 2, y = height / 2) {
    const old = scale;
    scale = Math.max(0.15, Math.min(4, scale * factor));
    panX = x - width / 2 - (x - width / 2 - panX) * scale / old;
    panY = y - height / 2 - (y - height / 2 - panY) * scale / old;
    draw();
  }
  canvas.addEventListener('wheel', event => {
    event.preventDefault(); zoom(event.deltaY > 0 ? .89 : 1.12, event.offsetX, event.offsetY);
  }, { passive: false });
  canvas.addEventListener('pointerdown', event => {
    if (event.button !== 0 || drag) return;
    const node = hit(event.offsetX, event.offsetY);
    const point = node && positions.get(node.id);
    canvas.setPointerCapture(event.pointerId);
    drag = { pointer: event.pointerId, node: node?.id, startX: event.clientX, startY: event.clientY,
      x: point?.x ?? panX, y: point?.y ?? panY, moved: false };
  });
  canvas.addEventListener('pointermove', event => {
    if (drag) {
      if (drag.pointer !== event.pointerId) return;
      const dx = event.clientX - drag.startX;
      const dy = event.clientY - drag.startY;
      if (!drag.moved && Math.hypot(dx, dy) < 6) return;
      drag.moved = true;
      if (drag.node) {
        const point = { x: drag.x + dx / scale, y: drag.y + dy / scale };
        manualPositions.set(drag.node, point);
        positions.set(drag.node, point);
      } else {
        panX = drag.x + dx;
        panY = drag.y + dy;
      }
    } else {
      hover = hit(event.offsetX, event.offsetY)?.id;
    }
    draw();
  });
  canvas.addEventListener('pointerleave', () => { hover = undefined; draw(); });
  canvas.addEventListener('pointercancel', () => { drag = undefined; });
  canvas.addEventListener('pointerup', event => {
    if (drag?.pointer !== event.pointerId) return;
    if (!drag.moved) select(drag.node);
    drag = undefined;
  });
  return {
    set(data) {
      graph = data;
      const next = JSON.stringify(data.nodes.map(node => node.id)) + JSON.stringify(data.edges);
      if (next !== signature) { signature = next; layout(); fit(); }
      draw();
    },
    focus(id, center = false) {
      focused = id;
      if (center && positions.has(id)) {
        panX = -positions.get(id).x * scale; panY = -positions.get(id).y * scale;
      }
      draw();
    },
    setMotion(playing) {
      motion = playing;
      syncMotion();
    },
    fit() { fit(); draw(); },
    zoom,
  };
}
