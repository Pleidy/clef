const runtimeErrors = [];
window.addEventListener('error', event => runtimeErrors.push(event.message));
window.addEventListener('load', () => {
  const all = selector => [...document.querySelectorAll(selector)];
  const rect = node => node.getBoundingClientRect();
  const visible = node => rect(node).width > 0 && rect(node).height > 0;
  const kind = document.body.dataset.kind;
  const rows = all('.v5-row');
  const elements = all('.v5-row,.v5-editor,.v5-cli-table,.v5-flow,.v5-task,.v5-attention,.v5-history,.v5-settings-footer');
  const audit = {
    viewport: [innerWidth, innerHeight],
    colorScheme: matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
    kind,
    sidebarWidth: rect(document.querySelector('.v5-sidebar')).width,
    rowHeights: [...new Set(rows.map(node => rect(node).height))],
    titleFontSizes: [...new Set(all('.v5-row-title').map(node => getComputedStyle(node).fontSize))],
    metadataFontSizes: [...new Set(all('.v5-row-meta').map(node => getComputedStyle(node).fontSize))],
    metadataColors: [...new Set(all('.v5-row-meta').map(node => getComputedStyle(node).color))],
    hoverReplacesMetadata: rows.filter(row => row.classList.contains('is-hovered')).every(row => !visible(row.querySelector('.v5-row-reading')) && visible(row.querySelector('.v5-row-actions'))),
    hoverOverlapsProvider: rows.filter(row => visible(row.querySelector('.v5-row-actions'))).some(row => rect(row.querySelector('.v5-row-provider')).right > rect(row.querySelector('.v5-row-actions')).left + .5),
    outside: elements.filter(visible).filter(node => { const r = rect(node); return r.left < -.5 || r.top < -.5 || r.right > innerWidth + .5 || r.bottom > innerHeight + .5; }).map(node => node.className),
    horizontalOverflow: document.documentElement.scrollWidth > innerWidth,
    externalResources: performance.getEntriesByType('resource').map(item => item.name).filter(name => /^https?:/.test(name)),
    historyOpen: all('.v5-history details[open]').length,
    runtimeErrors,
    concerns: [],
  };
  if (rows.length && (audit.rowHeights.some(height => height !== 42) || audit.titleFontSizes.some(size => size !== '13.5px') || audit.metadataFontSizes.some(size => size !== '10.5px'))) audit.concerns.push('Sidebar type / geometry');
  if (!audit.hoverReplacesMetadata || audit.hoverOverlapsProvider) audit.concerns.push('Sidebar hover overlaps metadata');
  if (audit.sidebarWidth !== (document.querySelector('.is-narrow') ? 240 : 280)) audit.concerns.push('Sidebar width');
  if (kind === 'settings') {
    const header = document.querySelector('.v5-cli-columns');
    const positions = [...header.children].map(node => rect(node).left);
    const settingsRows = all('.v5-cli-row,.v5-api-row');
    audit.settings = {
      columns: getComputedStyle(header).gridTemplateColumns,
      columnAlignment: settingsRows.every(row => [...row.children].every((cell, i) => Math.abs(rect(cell).left - positions[i]) < .6)),
      rowHeights: [...new Set(all('.v5-cli-row').map(row => rect(row).height))],
      primaryActionsPerRow: all('.v5-cli-row').map(row => row.querySelectorAll('.v5-cli-primary button').length),
      moreMenus: all('.v5-cli-row .v5-more').length,
      switches: all('.v5-cli-enable [role="switch"]').length,
      switchesOn: all('.v5-cli-enable [aria-checked="true"]').length,
      duplicateEnableText: all('.v5-cli-enable').some(node => node.textContent.trim().length > 0),
    };
    if (!audit.settings.columnAlignment || audit.settings.primaryActionsPerRow.some(count => count > 1) || audit.settings.switches !== 6 || audit.settings.moreMenus !== 6 || audit.settings.duplicateEnableText) audit.concerns.push('Settings fixed-column contract');
  }
  if (kind.startsWith('hub')) {
    const flow = document.querySelector('.v5-flow');
    const grid = document.querySelector('.v5-command-grid');
    const acceptance = document.querySelector('.v5-acceptance');
    const states = Object.fromEntries(['done', 'running', 'waiting', 'queued'].map(state => [state, all(`.v5-task[data-state="${state}"]`).length]));
    audit.hub = {
      taskStates: states,
      attentionPanels: all('.v5-attention').length,
      fullWidth: Math.abs(rect(flow).width - rect(grid).width) < .5,
      acceptanceInsideFlow: flow.contains(acceptance) && rect(acceptance).right <= rect(flow).right && rect(acceptance).bottom <= rect(flow).bottom,
      acceptanceComplete: acceptance.classList.contains('done'),
      masterOnlyStages: all('.v5-light-stage small').map(node => node.textContent),
      flowPaths: all('.v5-routes path').length,
      expectedPaths: all('.v5-task').length * 2 + 2,
      taskTitles: [...new Set(all('.v5-task h3').map(node => getComputedStyle(node).fontSize))],
      roundTitle: getComputedStyle(document.querySelector('.v5-round-heading h2')).fontSize,
      projectTitle: getComputedStyle(document.querySelector('.v5-project-heading h1')).fontSize,
      duplicateStageBars: all('.v5-stages,.hub-stage-progress,.hub-result-summary').length,
      receipts: all('.question-decision-receipt,.v5-receipt').length,
    };
    const expected = kind === 'hub-running' ? [1, 2, 1, 1] : kind === 'hub-single' ? [1, 0, 0, 0] : [5, 0, 0, 0];
    if (Object.values(states).some((n, i) => n !== expected[i])) audit.concerns.push('Hub task state sample');
    if (audit.hub.attentionPanels !== (kind === 'hub-running' ? 1 : 0) || audit.hub.fullWidth !== (kind !== 'hub-running') || !audit.hub.acceptanceInsideFlow || audit.hub.acceptanceComplete !== (kind !== 'hub-running') || audit.hub.flowPaths !== audit.hub.expectedPaths || audit.hub.receipts || audit.hub.duplicateStageBars) audit.concerns.push('Hub continuous-flow contract');
    if (parseFloat(audit.hub.roundTitle) <= parseFloat(audit.hub.projectTitle) || audit.hub.masterOnlyStages.some(text => text !== '主会话完成')) audit.concerns.push('Hub hierarchy / real session semantics');
  }
  if (audit.outside.length || audit.horizontalOverflow) audit.concerns.push('Viewport overflow');
  if (audit.externalResources.length) audit.concerns.push('External resources');
  if (audit.runtimeErrors.length) audit.concerns.push('Browser runtime errors');
  if (audit.historyOpen) audit.concerns.push('History must start collapsed');
  const output = document.createElement('script');
  output.id = 'v5-render-audit';
  output.type = 'application/json';
  output.textContent = JSON.stringify(audit);
  document.body.append(output);
});
