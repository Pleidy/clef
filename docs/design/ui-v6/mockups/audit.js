const runtimeErrors=[];
window.addEventListener('error',event=>runtimeErrors.push(event.message));
window.addEventListener('load',()=>{
  const all=selector=>[...document.querySelectorAll(selector)];
  const rect=node=>node.getBoundingClientRect();
  const visible=node=>rect(node).width>0&&rect(node).height>0;
  const kind=document.body.dataset.kind, issues=[];
  const dialog=document.querySelector('.v6-dialog');
  const audit={viewport:[innerWidth,innerHeight],colorScheme:matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light',kind,externalResources:performance.getEntriesByType('resource').map(r=>r.name).filter(name=>/^https?:/.test(name)),runtimeErrors,concerns:issues};
  const checked=dialog?[dialog,...dialog.querySelectorAll('.v6-dialog-head,.v6-dialog-body,.v6-dialog-footer')]:all('.v5-cli-table,.v5-settings-footer,.v6-flow,.v6-step,.v6-end,.v6-master,.v5-attention,.v6-history-popover');
  audit.outside=checked.filter(visible).filter(node=>{const b=rect(node);return b.left<-.5||b.top<-.5||b.right>innerWidth+.5||b.bottom>innerHeight+.5;}).map(node=>node.className);
  audit.horizontalOverflow=document.documentElement.scrollWidth>innerWidth;
  const header=document.querySelector('.v5-cli-columns');
  if(header) {
    const x=[...header.children].map(cell=>rect(cell).left), rows=all('.v5-cli-row,.v5-api-row');
    audit.table={columns:getComputedStyle(header).gridTemplateColumns,columnAlignment:rows.every(row=>[...row.children].every((cell,i)=>Math.abs(rect(cell).left-x[i])<.6)),rows:rows.length,detailsVisible:rows.every(row=>Boolean(row.querySelector('.v6-detail'))),primaryActionCounts:all('.v5-cli-row').map(row=>row.querySelectorAll('.v6-primary-slot a').length),hiddenDetails:all('.v5-menu .v6-detail').length,buttonHeights:all('.v6-primary-slot .action').map(node=>rect(node).height),buttonTextAlign:all('.v6-primary-slot .action').map(node=>getComputedStyle(node).textAlign)};
    if(!audit.table.columnAlignment||!audit.table.detailsVisible||audit.table.hiddenDetails||audit.table.primaryActionCounts.some(n=>n>1)||audit.table.buttonHeights.some(n=>n!==28)||audit.table.buttonTextAlign.some(v=>v!=='center'))issues.push('CLI table alignment / compact actions / visible details');
  }
  if(dialog) {
    audit.dialog={native:dialog.tagName==='DIALOG',modal:dialog.getAttribute('aria-modal'),commandsReadOnly:all('[data-command]').every(node=>node.tagName==='CODE'&&!node.isContentEditable),methods:all('[data-method]').length,scriptWarning:Boolean(document.querySelector('[data-script-warning]')),hasCancel:/取消/.test(dialog.textContent),inputsExecutable:all('input[contenteditable],textarea[data-command]').length};
    if(!audit.dialog.native||audit.dialog.modal!=='true'||!audit.dialog.commandsReadOnly||audit.dialog.inputsExecutable)issues.push('Dialog / readonly registered command');
    if(kind==='update-confirm'&&!dialog.textContent.includes('brew upgrade anomalyco/tap/opencode'))issues.push('Homebrew update source');
    if(kind==='install-confirm'&&(audit.dialog.methods!==3||!audit.dialog.scriptWarning))issues.push('Script installation methods / warning');
    if(kind==='progress'&&(!dialog.textContent.includes('取消安装')||!dialog.querySelector('.v6-log')||dialog.textContent.includes('%')))issues.push('Progress log / cancellation / false percent');
  }
  if(kind.startsWith('hub')) {
    const steps=all('.v6-step'),flow=document.querySelector('.v6-flow'),grid=document.querySelector('.v6-grid');
    const expected=kind==='hub-long'||kind==='hub-picker'?14:kind==='hub-short'?2:kind==='hub-complete'?9:8;
    const counts=Object.fromEntries(['done','running','waiting','answered'].map(state=>[state,steps.filter(step=>step.dataset.state===state).length]));
    const turnLists={};for(const step of steps)(turnLists[step.dataset.session]||=[]).push(Number(step.dataset.turn));
    audit.flow={steps:steps.length,numbers:steps.map(step=>Number(step.dataset.step)),states:counts,sessionTurns:turnLists,masterCount:all('.v6-master').length,masterCli:document.querySelector('.v6-master-cli').textContent.trim(),sendArrows:all('.send[marker-end]').length,returnArrows:all('.receive[marker-end]').length,hasStart:Boolean(document.querySelector('.v6-begin')),endState:document.querySelector('.v6-end').dataset.endState,flowHeight:rect(flow).height,columns:getComputedStyle(document.querySelector('.v6-steps')).gridTemplateColumns.split(' ').length,questionPanels:all('.v5-attention').length,fullWidth:Math.abs(rect(flow).width-rect(grid).width)<.5,selectedRounds:all('.v6-selected-round').length,historyLists:all('.v5-history,.hub-history').length,diffButtons:all('button,a').filter(node=>/查看 diff/.test(node.textContent)).length,historyPicker:all('.v6-history-control').length,historyOpen:Boolean(document.querySelector('.v6-history-control[open]')),backToCurrent:Boolean(document.querySelector('.v6-round-back'))};
    if(steps.length!==expected||audit.flow.numbers.some((n,i)=>n!==i+1)||audit.flow.masterCount!==1||!audit.flow.masterCli.includes('Claude Code')||audit.flow.sendArrows!==expected||audit.flow.returnArrows!==expected||!audit.flow.hasStart)issues.push('Turn order / fixed master / directed paths');
    if(Object.values(turnLists).some(turns=>turns.some((n,i)=>n!==i+1)))issues.push('Session continuation identity');
    const running=kind==='hub-running';
    if(audit.flow.questionPanels!==(running?1:0)||audit.flow.fullWidth===running||audit.flow.endState!==(running?'waiting':'complete')||audit.flow.selectedRounds!==1||audit.flow.historyLists||audit.flow.diffButtons||audit.flow.historyPicker!==1)issues.push('Selected-round layout / problem visibility / completion');
    if(running&&(counts.done!==6||counts.running!==1||counts.waiting!==1))issues.push('Running sample state');
    if(kind==='hub-complete'&&(counts.answered!==1||counts.done!==8||!document.querySelector('.v6-step.answered[data-source-status="waiting_input"]')||!document.querySelector('.v6-step[data-session="A"][data-turn="4"]')))issues.push('Answered question must retain its turn and continue as T4');
    if(kind==='hub-short'&&(audit.flow.flowHeight!==400||audit.flow.columns!==2))issues.push('Short flow compact layout');
    if((kind==='hub-long'||kind==='hub-picker')&&audit.flow.columns!==4)issues.push('14-step layout');
    if(kind==='hub-picker'&&(!audit.flow.historyOpen||!audit.flow.backToCurrent))issues.push('History picker / return to current');
    audit.flow.cardOverflow=steps.filter(node=>node.scrollHeight>node.clientHeight+1||node.scrollWidth>node.clientWidth+1).map(node=>node.dataset.step);
    if(audit.flow.cardOverflow.length)issues.push('Step content overflow');
  }
  if(audit.outside.length||audit.horizontalOverflow)issues.push('Viewport overflow');
  if(audit.externalResources.length)issues.push('Network resources');
  if(runtimeErrors.length)issues.push('Runtime errors');
  const output=document.createElement('script');output.id='v6-render-audit';output.type='application/json';output.textContent=JSON.stringify(audit);document.body.append(output);
});
