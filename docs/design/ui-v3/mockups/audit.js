// Measurements embedded into exported DOM for the design renderer only.
document.fonts.ready.then(() => {
  const targets = [...document.querySelectorAll('[data-audit]')];
  const outside = targets.flatMap(node => {
    const r = node.getBoundingClientRect();
    return r.x < -1 || r.y < -1 || r.right > innerWidth + 1 || r.bottom > innerHeight + 1
      ? [{type:node.dataset.audit,text:node.textContent.trim().slice(0,60),rect:[r.x,r.y,r.width,r.height]}] : [];
  });
  const textOverflow = [...document.querySelectorAll('.v3-cli-name,.v3-cli-actions,.v3-control,.v3-button,.v3-task-title strong,.v3-menu-text strong,.v3-menu-text p')].flatMap(node =>
    node.scrollWidth > node.clientWidth + 2
      ? [{text:node.textContent.trim().slice(0,70),width:node.clientWidth,scrollWidth:node.scrollWidth}] : []);
  const logoOverlap = [...document.querySelectorAll('.v3-cli-identity')].flatMap(node => {
    const mark = node.querySelector('.v3-mark').getBoundingClientRect();
    const name = node.querySelector('.v3-cli-name').getBoundingClientRect();
    return mark.right > name.left ? [{text:node.textContent,markRight:mark.right,nameLeft:name.left}] : [];
  });
  const rowHeights = [...new Set([...document.querySelectorAll('[data-audit="session-row"]')].map(node=>node.getBoundingClientRect().height))];
  const report = {
    viewport:[innerWidth,innerHeight],
    colorScheme:matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
    background:getComputedStyle(document.body).backgroundColor,
    outside,textOverflow,logoOverlap,rowHeights,
    horizontalOverflow:document.documentElement.scrollWidth > innerWidth,
    documentOverflow:document.documentElement.scrollHeight > innerHeight,
    cliRows:document.querySelectorAll('[data-audit="cli-row"]').length,
    menus:document.querySelectorAll('[data-audit="menu"]').length,
    cliEnabled:document.querySelectorAll('.v3-switch[aria-checked="true"]').length,
    externalResources:[...document.querySelectorAll('[src],[href]')].map(node=>node.getAttribute('src')||node.getAttribute('href')).filter(url=>/^https?:|^\/\//.test(url)),
    composerControls:[...document.querySelectorAll('.v3-composer .v3-control')].map(node=>node.getAttribute('aria-label')),
  };
  const script = document.createElement('script');
  script.type='application/json';
  script.id='v3-render-audit';
  script.textContent=JSON.stringify(report);
  document.body.append(script);
});
