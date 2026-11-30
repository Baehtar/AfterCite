const svgNamespace = 'http://www.w3.org/2000/svg';

export async function captureStopFrame() {
  const root = document.documentElement;
  const width = root.clientWidth;
  const height = window.innerHeight;
  const scale = Math.min(1, Math.sqrt(1_100_000 / (width * height)));
  const clone = root.cloneNode(true);
  clone.querySelectorAll('[hidden], script, link, dialog, iframe').forEach(node => node.remove());

  for (const canvas of root.querySelectorAll('#glass-scene, #network, #network-pulses')) {
    const target = clone.querySelector('#' + canvas.id);
    const rect = canvas.getBoundingClientRect();
    if (!target || !rect.width || !rect.height || rect.bottom <= 0 || rect.top >= height) continue;
    const thumbnail = document.createElement('canvas');
    thumbnail.width = Math.max(1, Math.round(rect.width * scale));
    thumbnail.height = Math.max(1, Math.round(rect.height * scale));
    thumbnail.getContext('2d').drawImage(canvas, 0, 0, thumbnail.width, thumbnail.height);
    const image = document.createElement('img');
    image.src = thumbnail.toDataURL();
    image.className = 'stop-snapshot-canvas';
    target.replaceWith(image);
  }
  const styles = document.createElement('style');
  styles.textContent = [...document.styleSheets].flatMap(sheet => {
    try { return [...sheet.cssRules].map(rule => rule.cssText); } catch { return []; }
  }).join('\n') + '\n.stop-snapshot-canvas { position: absolute; inset: 0; width: 100%; height: 100%; }';
  clone.querySelector('head').replaceChildren(styles);

  const bitmap = document.createElement('canvas');
  bitmap.width = Math.max(1, Math.round(width * scale));
  bitmap.height = Math.max(1, Math.round(height * scale));
  const svg = document.createElementNS(svgNamespace, 'svg');
  svg.setAttribute('width', bitmap.width);
  svg.setAttribute('height', bitmap.height);
  svg.setAttribute('viewBox', '0 0 ' + width + ' ' + height);
  const content = document.createElementNS(svgNamespace, 'foreignObject');
  content.setAttribute('x', -window.scrollX);
  content.setAttribute('y', -window.scrollY);
  content.setAttribute('width', width);
  content.setAttribute('height', Math.max(height, root.scrollHeight));
  svg.append(content);
  content.append(clone);
  const image = new Image();
  image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(svg));
  await image.decode();
  // Rasterize the DOM once. Drawing SVG subregions inside the frame loop repeats layout and paint.
  bitmap.getContext('2d').drawImage(image, 0, 0);
  return { bitmap, scale };
}

export function shatterStopFrame({ bitmap, scale }, origin, dialog, reducedMotion, onFinish) {
  const canvas = document.createElement('canvas');
  canvas.id = 'stop-fragments';
  canvas.setAttribute('aria-hidden', 'true');
  const width = canvas.width = bitmap.width;
  const height = canvas.height = bitmap.height;
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx || reducedMotion.matches || document.hidden) {
    onFinish();
    return;
  }
  const tile = Math.max(26, Math.round(Math.sqrt(width * height / 155)));
  const diagonal = Math.hypot(width, height);
  const pieces = [];
  for (let y = 0; y < height; y += tile) {
    const h = Math.min(tile, height - y);
    for (let x = 0; x < width;) {
      const w = Math.min(tile * (Math.random() < .22 ? 2 : 1), width - x);
      const cx = x + w / 2, cy = y + h / 2;
      const distance = Math.hypot(cx - origin.x * scale, cy - origin.y * scale);
      pieces.push({ x, y, w, h, cx, cy, delay: distance / diagonal * .15 + Math.random() * .08,
        drift: (Math.random() - .5) * width * .15, lift: height * (.02 + Math.random() * .06),
        gravity: height * (1.7 + Math.random() * 1.4), spin: (Math.random() - .5) * 4 });
      x += w;
    }
  }

  dialog.append(canvas);
  ctx.drawImage(bitmap, 0, 0);
  let start, frame;
  function finish() {
    cancelAnimationFrame(frame);
    canvas.remove();
    window.removeEventListener('resize', finish);
    document.removeEventListener('visibilitychange', finish);
    reducedMotion.removeEventListener('change', finish);
    onFinish();
  }
  function draw(now) {
    start ??= now;
    const elapsed = (now - start) / 1000;
    if (elapsed >= 1.12) return finish();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, width, height);
    for (const p of pieces) {
      const age = Math.max(0, elapsed - p.delay);
      const cy = p.cy + (p.gravity * age - p.lift) * age;
      if (cy - tile > height || age >= .91) continue;
      const angle = p.spin * age, cos = Math.cos(angle), sin = Math.sin(angle);
      ctx.setTransform(cos, sin, -sin, cos, p.cx + p.drift * age, cy);
      ctx.globalAlpha = Math.min(1, (.91 - age) / .26);
      ctx.drawImage(bitmap, p.x, p.y, p.w, p.h, -p.w / 2, -p.h / 2, p.w, p.h);
    }
    frame = requestAnimationFrame(draw);
  }
  window.addEventListener('resize', finish);
  document.addEventListener('visibilitychange', finish);
  reducedMotion.addEventListener('change', finish);
  frame = requestAnimationFrame(draw);
  return finish;
}
