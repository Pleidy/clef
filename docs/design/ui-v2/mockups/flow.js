/* Deterministic SVG connectors and the three interactions shown in the mockups. */
function drawFlow(graph) {
  const svg = graph.querySelector('.flow-lines');
  const bounds = graph.getBoundingClientRect();
  const scale = bounds.width / graph.offsetWidth;
  const box = element => {
    const b = element.getBoundingClientRect();
    return { x: (b.left - bounds.left) / scale, y: (b.top - bounds.top) / scale, w: b.width / scale, h: b.height / scale };
  };
  const vertical = getComputedStyle(graph).getPropertyValue('--flow-direction').trim() === 'vertical';
  const items = [...graph.children].filter(el => el.matches('.flow-stage,.flow-group'));
  const shapes = items.map(el => ({ el, group: el.matches('.flow-group'), b: box(el.querySelector(':scope > .flow-card') || el) }));
  const marker = `arrow-${graph.dataset.flow}`;
  const paths = [];
  function line(points, arrow = false) {
    const d = points.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(2)},${y.toFixed(2)}`).join(' ');
    paths.push(`<path d="${d}"${arrow ? ` marker-end="url(#${marker})"` : ''}/>`);
  }
  for (let i = 1; i < shapes.length; i++) {
    const a = shapes[i - 1];
    const b = shapes[i];
    if (vertical) {
      const x1 = a.b.x + a.b.w / 2, x2 = b.b.x + b.b.w / 2;
      const y1 = a.b.y + a.b.h, y2 = b.b.y - 2;
      line([[x1, y1], [x1, (y1 + y2) / 2], [x2, (y1 + y2) / 2], [x2, y2]], true);
    } else {
      const x1 = a.b.x + a.b.w - (a.group ? 8 : 0), x2 = b.b.x + (b.group ? 8 : -2);
      const y1 = a.b.y + a.b.h / 2, y2 = b.b.y + b.b.h / 2;
      line([[x1, y1], [(x1 + x2) / 2, y1], [(x1 + x2) / 2, y2], [x2, y2]], !b.group);
    }
  }
  if (!vertical) {
    for (const group of shapes.filter(x => x.group)) {
      const cards = [...group.el.querySelectorAll('.execution-task > .flow-card')].map(box);
      const left = group.b.x + 8, right = group.b.x + group.b.w - 8;
      const ys = cards.map(b => b.y + b.h / 2);
      ys.push(group.b.y + group.b.h / 2);
      line([[left, Math.min(...ys)], [left, Math.max(...ys)]]);
      line([[right, Math.min(...ys)], [right, Math.max(...ys)]]);
      for (const b of cards) {
        line([[left, b.y + b.h / 2], [b.x - 2, b.y + b.h / 2]], true);
        line([[b.x + b.w, b.y + b.h / 2], [right, b.y + b.h / 2]]);
      }
    }
  }
  svg.setAttribute('viewBox', `0 0 ${graph.offsetWidth} ${graph.offsetHeight}`);
  svg.innerHTML = `<defs><marker id="${marker}" markerWidth="5" markerHeight="5" refX="4.3" refY="2.5" orient="auto" markerUnits="userSpaceOnUse"><path d="M0,0 L5,2.5 L0,5" fill="none" stroke="#c9d2df" stroke-width="1.2"/></marker></defs><g fill="none" stroke="#c9d2df" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${paths.join('')}</g>`;
}

const graphs = [...document.querySelectorAll('.flow-diagram')];
function drawAll() {
  graphs.forEach(drawFlow);
  document.documentElement.dataset.flowReady = 'true';
}
drawAll();
document.fonts.ready.then(drawAll);
new ResizeObserver(drawAll).observe(document.querySelector('.v3-main'));

document.addEventListener('click', event => {
  const toggle = event.target.closest('.nested-toggle');
  if (toggle) {
    const children = document.getElementById(toggle.getAttribute('aria-controls'));
    const expanded = toggle.getAttribute('aria-expanded') === 'true';
    children.hidden = expanded;
    toggle.setAttribute('aria-expanded', String(!expanded));
    drawAll();
    return;
  }
  const question = event.target.closest('[data-question]');
  if (question && !event.target.closest('button')) {
    location.hash = question.dataset.question;
  }
});
document.addEventListener('keydown', event => {
  if (event.key === 'Enter' && event.target.matches('[data-question]')) location.hash = event.target.dataset.question;
});
