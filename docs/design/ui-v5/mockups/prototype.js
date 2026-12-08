// Local presentation behavior only. No API, persistence, installation or commands.
function drawFlow() {
  const flow = document.querySelector('.v5-flow');
  if (!flow) return;
  const svg = flow.querySelector('.v5-routes');
  const base = flow.getBoundingClientRect();
  const box = node => {
    const r = node.getBoundingClientRect();
    return { x: r.left - base.left - 1, y: r.top - base.top - 1, w: r.width, h: r.height, cy: r.top - base.top - 1 + r.height / 2 };
  };
  const master = box(flow.querySelector('.v5-master'));
  // Dispatch leaves the last real preliminary stage: design -> review -> execute.
  master.cy = box(flow.querySelector('.v5-light-stage:last-child')).cy;
  const acceptance = box(flow.querySelector('.v5-acceptance'));
  const tasks = [...flow.querySelectorAll('.v5-task')];
  const first = box(tasks[0]);
  const branchX = (master.x + master.w + first.x) / 2;
  const mergeX = (first.x + first.w + acceptance.x) / 2;
  const curve = (x1, y1, x2, y2) => `M${x1} ${y1} C${(x1 + x2) / 2} ${y1} ${(x1 + x2) / 2} ${y2} ${x2} ${y2}`;
  const paths = [];
  paths.push(`<path class="route" d="M${master.x + master.w} ${master.cy} H${branchX}"/>`);
  for (const task of tasks) {
    const r = box(task);
    paths.push(`<path class="route ${task.dataset.state}" d="${curve(branchX, master.cy, r.x, r.cy)}"/>`);
    paths.push(`<path class="return ${task.dataset.state === 'done' ? 'done' : ''}" d="${curve(r.x + r.w, r.cy, mergeX, acceptance.cy)}"/>`);
  }
  paths.push(`<path class="route acceptance-route ${acceptance && flow.classList.contains('complete') ? 'done' : ''}" d="M${mergeX} ${acceptance.cy} H${acceptance.x}"/>`);
  svg.setAttribute('viewBox', `0 0 ${flow.clientWidth} ${flow.clientHeight}`);
  svg.innerHTML = paths.join('');
  for (const [selector, x, y] of [['.dispatch', branchX, master.cy], ['.merge', mergeX, acceptance.cy]]) {
    const dot = flow.querySelector(selector);
    dot.style.left = `${x - 3}px`;
    dot.style.top = `${y - 3}px`;
  }
}
window.addEventListener('load', drawFlow);
window.addEventListener('resize', drawFlow);
document.querySelectorAll('.v5-option').forEach(button => button.addEventListener('click', () => {
  document.querySelectorAll('.v5-option').forEach(option => {
    const active = option === button;
    option.classList.toggle('selected', active);
    option.setAttribute('aria-pressed', String(active));
    if (option.textContent.startsWith('其它')) option.textContent = active ? '其它 ✓' : '其它';
  });
}));
