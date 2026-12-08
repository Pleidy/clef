window.addEventListener('load', () => {
  const rows=[...document.querySelectorAll('.v4-row')].map(node=>node.getBoundingClientRect().height);
  const outside=[...document.querySelectorAll('.v4-heading,.v4-command-grid,.v4-history,.v4-provider-form,.v4-page-note,.v4-bottom-composer')].filter(node=>{ const box=node.getBoundingClientRect(); return box.right>innerWidth+1 || box.bottom>innerHeight+1; }).map(node=>node.className);
  const audit={viewport:[innerWidth,innerHeight],colorScheme:matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light',rowHeights:[...new Set(rows)],rowReduction:1-36/64,outside,horizontalOverflow:document.documentElement.scrollWidth>innerWidth,externalResources:performance.getEntriesByType('resource').map(item=>item.name).filter(name=>/^https?:/.test(name))};
  const output=document.createElement('script'); output.id='v4-render-audit'; output.type='application/json'; output.textContent=JSON.stringify(audit); document.body.append(output);
});
