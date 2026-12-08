// Nonvisual export review, included only in design snapshots. No product behavior.
document.fonts.ready.then(() => {
  const outside = selector => [...document.querySelectorAll(selector)].flatMap(element => {
    const r = element.getBoundingClientRect();
    return r.left < -1 || r.right > innerWidth + 1 || r.top < -1 || r.bottom > innerHeight + 1
      ? [{selector, text:element.textContent.trim().slice(0,80),rect:[r.x,r.y,r.width,r.height]}] : [];
  });
  const overflow = [...document.querySelectorAll('.cli-name,.cli-version,.cli-actions,.cli-btn,.cli-confirm pre,.cli-method code')].flatMap(element => element.scrollWidth > element.clientWidth + 2 ? [{text:element.textContent.trim().slice(0,100),width:element.clientWidth,scrollWidth:element.scrollWidth}] : []);
  const scroll = document.querySelector('.cli-scroll');
  const drawer = document.querySelector('.cli-drawer-body');
  const report = {
    viewport:[innerWidth,innerHeight],
    colorScheme:matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
    background:getComputedStyle(document.body).backgroundColor,
    rows:document.querySelectorAll('.cli-row').length,
    enabled:[...document.querySelectorAll('.cli-row .cli-switch[aria-checked="true"]')].length,
    outside:[...outside('.cli-row'),...outside('.cli-inline'),...outside('.cli-custom-card'),...outside('.cli-custom-empty'),...outside('.cli-new-dialog'),...outside('.cli-drawer-footer')],
    textOverflow:overflow,
    horizontalOverflow:document.documentElement.scrollWidth > innerWidth,
    mainScrollOverflow:scroll ? Math.max(0,scroll.scrollHeight-scroll.clientHeight) : 0,
    drawerScrollOverflow:drawer ? Math.max(0,drawer.scrollHeight-drawer.clientHeight) : 0,
  };
  const script = document.createElement('script');
  script.type='application/json';
  script.id='cli-render-audit';
  script.textContent=JSON.stringify(report);
  document.body.append(script);
});
