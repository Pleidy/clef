// Design-only geometry / interaction checks. Does not call a product endpoint.
const designErrors=[];
window.addEventListener('error',event=>designErrors.push(event.message));
window.addEventListener('load',()=>{
  const all=selector=>[...document.querySelectorAll(selector)],rect=node=>node.getBoundingClientRect();
  const canvas=document.querySelector('.vr-canvas'),nodes=all('.vr-node'),paths=all('.vr-svg > path');
  const running=canvas.dataset.running==='true',long=canvas.classList.contains('is-long'),short=canvas.classList.contains('is-short');
  const concerns=[],audit={viewport:[innerWidth,innerHeight],colorScheme:matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light',kind:'hub-redesign',direction:canvas.dataset.direction,mode:canvas.dataset.mode,concerns};
  const near=(a,b)=>Math.abs(a-b)<.6;
  const overlapping=(a,b,pad=0)=>a.left+pad<b.right&&a.right-pad>b.left&&a.top+pad<b.bottom&&a.bottom-pad>b.top;
  const visible=node=>rect(node).width>0&&rect(node).height>0;
  const checked=[canvas,...nodes,...all('.vr-main,.vr-boundary,.vr-inspector,.vr-question,.vr-history[open] .v6-history-popover')];
  audit.outside=checked.filter(visible).filter(node=>{const b=rect(node);return b.left<0||b.top<0||b.right>innerWidth+.5||b.bottom>innerHeight+.5;}).map(node=>node.className);
  audit.horizontalOverflow=document.documentElement.scrollWidth>innerWidth;
  audit.nodeOverlaps=[];
  const graphNodes=[...nodes,...all('.vr-main,.vr-boundary')];
  for(let i=0;i<graphNodes.length;i++)for(let j=i+1;j<graphNodes.length;j++)if(overlapping(rect(graphNodes[i]),rect(graphNodes[j]),1))audit.nodeOverlaps.push([graphNodes[i].dataset.step||graphNodes[i].className,graphNodes[j].dataset.step||graphNodes[j].className]);
  audit.nodeOverflow=nodes.filter(node=>node.scrollWidth>node.clientWidth+1||node.scrollHeight>node.clientHeight+1).map(node=>node.dataset.step);
  const textRects=[];
  for(const element of all('.vr-canvas [data-line-safe],.vr-canvas-head')){
    if(!visible(element))continue;
    const walker=document.createTreeWalker(element,NodeFilter.SHOW_TEXT);let text;
    while((text=walker.nextNode())){
      if(!text.textContent.trim())continue;
      const range=document.createRange();range.selectNodeContents(text);
      for(const r of range.getClientRects())if(r.width&&r.height)textRects.push({rect:r,text:text.textContent.trim(),node:element.closest('.vr-node')?.dataset.step||'canvas'});
    }
  }
  audit.textOutsideNodes=[];
  for(const item of textRects.filter(item=>item.node!=='canvas')){
    const node=nodes.find(n=>n.dataset.step===item.node),r=rect(node),t=item.rect;
    if(t.left<r.left+3||t.right>r.right-3||t.top<r.top+2||t.bottom>r.bottom-2)audit.textOutsideNodes.push({step:item.node,text:item.text});
  }
  audit.textOverlaps=[];
  for(let i=0;i<textRects.length;i++)for(let j=i+1;j<textRects.length;j++)if(overlapping(textRects[i].rect,textRects[j].rect,1))audit.textOverlaps.push([textRects[i].text,textRects[j].text]);
  const svg=canvas.querySelector('.vr-svg'),matrix=svg.getScreenCTM();
  audit.lineTextIntersections=[];audit.pathOutside=[];
  for(const path of paths){
    const length=path.getTotalLength(),hits=new Set();
    for(let d=0;d<=length;d+=1.5){
      const point=path.getPointAtLength(d),screen=new DOMPoint(point.x,point.y).matrixTransform(matrix);
      if(point.x<-.5||point.y<-.5||point.x>canvas.clientWidth+.5||point.y>canvas.clientHeight+.5){audit.pathOutside.push(path.dataset.stepPath||path.classList[0]);break;}
      for(const item of textRects){const r=item.rect;if(screen.x>r.left-.8&&screen.x<r.right+.8&&screen.y>r.top-.8&&screen.y<r.bottom+.8)hits.add(`${item.node}: ${item.text}`);}
    }
    if(hits.size)audit.lineTextIntersections.push({step:path.dataset.stepPath||'boundary',path:path.dataset.pathKind||path.classList[0],text:[...hits]});
  }
  const states=Object.fromEntries(['done','running','waiting'].map(state=>[state,nodes.filter(node=>node.dataset.state===state).length]));
  const turns={};for(const node of nodes)(turns[node.dataset.session]||=[]).push(Number(node.dataset.turn));
  const selected=running?7:nodes.length,inspector=document.querySelector('.vr-inspector'),history=document.querySelector('.vr-history'),historyWasOpen=history.open;
  audit.flow={steps:nodes.length,numbers:nodes.map(node=>Number(node.dataset.step)),states,sessionTurns:turns,masterCount:all('[data-main]').length,masterCli:document.querySelector('.vr-main-cli').textContent.trim(),sendArrows:all('.vr-send[marker-end]').length,returnArrows:all('.vr-back-path[marker-end]').length,smoothPathsOnly:paths.every(path=>path.getAttribute('d').includes('C')&&!/[HLQVSA]/i.test(path.getAttribute('d').replaceAll('M','').replaceAll('C',''))),hasStart:Boolean(document.querySelector('[data-boundary="start"]')),endState:document.querySelector('[data-boundary="end"]').dataset.endState,selected:Number(inspector.dataset.selected),inspectorCount:all('.vr-inspector').length,nodeActions:nodes.reduce((n,node)=>n+node.querySelectorAll('button,a,summary').length,0),questionPanels:all('.vr-question').length,fullWidth:near(rect(canvas).width,rect(document.querySelector('.vr-workspace')).width),selectedRounds:all('.vr-round').length,historyPicker:all('.vr-history').length,historyOpen:history.open,backToCurrent:Boolean(document.querySelector('.vr-back')),oldHistoryLists:all('.v5-history,.hub-history').length,diffButtons:all('button,a').filter(node=>/查看 diff/i.test(node.textContent)).length,canvasPixels:[rect(canvas).width,rect(canvas).height]};
  const other=nodes.find(node=>Number(node.dataset.step)!==selected);other.click();
  const changed=inspector.dataset.selected===other.dataset.step&&inspector.querySelector('[data-inspector="number"]').textContent.includes(other.dataset.step.padStart(2,'0'))&&other.getAttribute('aria-pressed')==='true';
  nodes.find(node=>Number(node.dataset.step)===selected).click();
  const menu=document.querySelector('.vr-inspector .v5-more');menu.open=true;document.querySelector('.vr-round-kicker').click();
  audit.interaction={selectionChanged:changed,selectionRestored:Number(inspector.dataset.selected)===selected,menuOutsideClose:!menu.open,keyboardNodes:nodes.every(node=>node.tagName==='BUTTON'&&Boolean(node.getAttribute('aria-label'))),historyNative:history.tagName==='DETAILS'};
  history.open=historyWasOpen;
  const expected=long?14:short?2:8,f=audit.flow;
  if(f.steps!==expected||f.numbers.some((n,i)=>n!==i+1)||f.masterCount!==1||!f.masterCli.includes('Claude Code')||f.sendArrows!==expected||f.returnArrows!==expected||!f.smoothPathsOnly||!f.hasStart)concerns.push('Numbered turns / fixed master / directed Bezier paths');
  if(Object.values(turns).some(turns=>turns.some((n,i)=>n!==i+1)))concerns.push('Stable session / turn identity');
  if(f.questionPanels!==(running?1:0)||f.fullWidth===running||f.endState!==(running?'waiting':'complete')||f.selectedRounds!==1||f.historyPicker!==1||f.oldHistoryLists||f.diffButtons)concerns.push('One round / history / pending questions / completion');
  if(f.selected!==selected||f.inspectorCount!==1||f.nodeActions||Object.values(audit.interaction).some(value=>!value))concerns.push('Central inspector / accessible selection / menus');
  if(running&&(states.done!==6||states.running!==1||states.waiting!==1))concerns.push('Running sample states');
  if(document.body.dataset.name==='03e-hub-history-picker'&&(!f.historyOpen||!f.backToCurrent))concerns.push('Expanded history / return to current');
  if(audit.outside.length||audit.horizontalOverflow||audit.nodeOverflow.length||audit.textOutsideNodes.length||audit.pathOutside.length)concerns.push('Clipping / content overflow');
  if(audit.nodeOverlaps.length||audit.textOverlaps.length)concerns.push('Node / text overlap');
  if(audit.lineTextIntersections.length)concerns.push('Flow paths cross text');
  audit.externalResources=performance.getEntriesByType('resource').map(r=>r.name).filter(name=>/^https?:/.test(name));audit.runtimeErrors=designErrors;
  if(audit.externalResources.length||designErrors.length)concerns.push('Network / runtime error');
  const output=document.createElement('script');output.id='v6-render-audit';output.type='application/json';output.textContent=JSON.stringify(audit);document.body.append(output);
});
