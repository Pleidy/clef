// Design-only geometry / interaction checks. Does not call a product endpoint.
const designErrors=[];
window.addEventListener('error',event=>designErrors.push(event.message));
window.addEventListener('load',()=>{
  const all=selector=>[...document.querySelectorAll(selector)],rect=node=>node.getBoundingClientRect();
  const canvas=document.querySelector('.vr-canvas'),nodes=all('.vr-node'),paths=all('.vr-svg > path');
  const running=canvas.dataset.running==='true',long=canvas.classList.contains('is-long'),short=canvas.classList.contains('is-short');
  const masterProvider=document.querySelector('.vr-content').dataset.masterProvider;
  const concerns=[],audit={viewport:[innerWidth,innerHeight],colorScheme:matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light',kind:'hub-refined',direction:canvas.dataset.direction,mode:canvas.dataset.mode,concerns};
  const near=(a,b)=>Math.abs(a-b)<.6;
  const overlapping=(a,b,pad=0)=>a.left+pad<b.right&&a.right-pad>b.left&&a.top+pad<b.bottom&&a.bottom-pad>b.top;
  const visible=node=>rect(node).width>0&&rect(node).height>0;
  const checked=[canvas,...nodes,...all('.vr-main,.vr-boundary,.vr-node-badge,.vr-inspector,.vr-question,.vr-history[open] .v6-history-popover')];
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
      for(const r of range.getClientRects())if(r.width&&r.height)textRects.push({rect:r,text:text.textContent.trim(),node:element.closest('.vr-node')?.dataset.step||'canvas',floating:Boolean(element.closest('[data-floating]'))});
    }
  }
  audit.textOutsideNodes=[];
  for(const item of textRects.filter(item=>item.node!=='canvas'&&!item.floating)){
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
  const progressBefore=svg.innerHTML;
  const other=nodes.find(node=>Number(node.dataset.step)!==selected);other.click();
  const progressStable=svg.innerHTML===progressBefore;
  const changed=inspector.dataset.selected===other.dataset.step&&inspector.querySelector('[data-inspector="number"]').textContent.includes(other.dataset.step.padStart(2,'0'))&&other.getAttribute('aria-pressed')==='true';
  nodes.find(node=>Number(node.dataset.step)===selected).click();
  const menu=document.querySelector('.vr-inspector .v5-more');menu.open=true;document.querySelector('.vr-round-kicker').click();
  audit.interaction={selectionChanged:changed,selectionRestored:Number(inspector.dataset.selected)===selected,menuOutsideClose:!menu.open,keyboardNodes:nodes.every(node=>node.tagName==='BUTTON'&&Boolean(node.getAttribute('aria-label'))),historyNative:history.tagName==='DETAILS',progressStableWhileInspecting:progressStable};
  history.open=historyWasOpen;
  const expected=long?14:short?2:8,f=audit.flow;
  audit.nodeInfo=nodes.map(node=>({step:Number(node.dataset.step),width:rect(node).width,provider:node.querySelector('.vr-provider-name').textContent,title:node.querySelector('.vr-node-title').textContent,tooltip:node.querySelector('.vr-node-title').title,titleFont:parseFloat(getComputedStyle(node.querySelector('.vr-node-title')).fontSize),providerFont:parseFloat(getComputedStyle(node.querySelector('.vr-provider-name')).fontSize),metricsFont:parseFloat(getComputedStyle(node.querySelector('.vr-node-meta')).fontSize),tokens:node.querySelector('.vr-tokens').textContent,session:node.querySelector('.vr-session').textContent,row:Number(node.dataset.row)}));
  const validProviders=['Codex','Antigravity','Claude Code','OpenCode','pi','dsh'];
  if(audit.nodeInfo.some(info=>info.width!==190||!validProviders.includes(info.provider)||info.title.length<5||info.title.length>15||info.title!==info.tooltip||info.titleFont<=info.providerFont||info.metricsFont<10.5||!info.tokens.endsWith(' tokens')))concerns.push('Full CLI / title / token hierarchy');
  audit.serpentineRows=[...new Set(nodes.map(node=>node.dataset.row))].map(row=>{
    const list=nodes.filter(node=>node.dataset.row===row),direction=Number(row)%2===0?1:-1;
    return{row:Number(row),direction:direction===1?'right':'left',steps:list.map(node=>Number(node.dataset.step)),visualOrder:[...list].sort((a,b)=>rect(a).left-rect(b).left).map(node=>Number(node.dataset.step)),ordered:list.every((node,i)=>(i===0||direction*(rect(node).left-rect(list[i-1]).left)>0)&&Number(node.dataset.direction)===direction),singleBand:!long||list.every(node=>near(rect(node).top,rect(list[0]).top))};
  });
  if(audit.serpentineRows.some(row=>!row.ordered||!row.singleBand))concerns.push('Serpentine step order / aligned rows');
  const title=nodes[0].querySelector('.vr-node-title'),originalTitle=title.textContent;
  title.textContent=originalTitle.repeat(4);
  audit.titleTruncation={ellipsis:getComputedStyle(title).textOverflow==='ellipsis',singleLine:getComputedStyle(title).whiteSpace==='nowrap',overflowClipped:getComputedStyle(title).overflow==='hidden',longTextActuallyOverflows:title.scrollWidth>title.clientWidth,tooltipPresent:Boolean(title.title)};
  title.textContent=originalTitle;
  if(Object.values(audit.titleTruncation).some(value=>!value))concerns.push('Title ellipsis / full tooltip');
  const arcs=paths.filter(path=>path.dataset.stepPath);
  const samples=arcs.map(path=>{const length=path.getTotalLength(),points=[];for(let d=0;d<length;d+=1.5)points.push(path.getPointAtLength(d));points.push(path.getPointAtLength(length));return{path,points,first:points[0],last:points.at(-1)};});
  const cross=(a,b,c)=>(b.x-a.x)*(c.y-a.y)-(b.y-a.y)*(c.x-a.x);
  const distance=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y);
  const intersects=(a,b,c,d)=>{if(Math.max(a.x,b.x)<Math.min(c.x,d.x)||Math.max(c.x,d.x)<Math.min(a.x,b.x)||Math.max(a.y,b.y)<Math.min(c.y,d.y)||Math.max(c.y,d.y)<Math.min(a.y,b.y))return false;return cross(a,b,c)*cross(a,b,d)<-1e-7&&cross(c,d,a)*cross(c,d,b)<-1e-7;};
  audit.crossStepArcIntersections=[];audit.arcSlotOverflow=[];
  for(const arc of samples){const [left,right]=arc.path.dataset.window.split(',').map(Number);if(arc.points.some(point=>point.x<left-.1||point.x>right+.1))audit.arcSlotOverflow.push(arc.path.dataset.stepPath);}
  for(let i=0;i<samples.length;i++)for(let j=i+1;j<samples.length;j++){
    const a=samples[i],b=samples[j];if(a.path.dataset.stepPath===b.path.dataset.stepPath)continue;
    let hit=false;
    for(let k=1;k<a.points.length&&!hit;k++)for(let l=1;l<b.points.length;l++){
      if(intersects(a.points[k-1],a.points[k],b.points[l-1],b.points[l])){hit=true;break;}
      // A shared dispatch / return anchor is intentional; other near-touching paths are not.
      if(distance(a.points[k],b.points[l])<.65&&!([a.first,a.last].some(p=>distance(p,a.points[k])<3)&&[b.first,b.last].some(p=>distance(p,b.points[l])<3))){hit=true;break;}
    }
    if(hit)audit.crossStepArcIntersections.push([a.path.dataset.stepPath,b.path.dataset.stepPath]);
  }
  if(audit.crossStepArcIntersections.length||audit.arcSlotOverflow.length)concerns.push('Step arcs cross another step');
  const trunkPaths=all('.vr-spine,.vr-wrap,.vr-boundary-path,.vr-direction-cue'),branchPaths=all('.vr-send,.vr-back-path');
  const mainStroke=getComputedStyle(trunkPaths[0]).stroke;
  audit.lineHierarchy={trunkWidths:[...new Set(trunkPaths.map(path=>Number.parseFloat(getComputedStyle(path).strokeWidth)))],trunkColor:mainStroke,trunkUniformColor:trunkPaths.every(path=>getComputedStyle(path).stroke===mainStroke),branchWidths:[...new Set(branchPaths.map(path=>Number.parseFloat(getComputedStyle(path).strokeWidth)))],providerColors:branchPaths.filter(path=>path.classList.contains('vr-send')).map(path=>({step:Number(path.dataset.stepPath),provider:path.dataset.provider,color:getComputedStyle(path).stroke,opacity:getComputedStyle(path).opacity})),branchColorsMatchNodes:branchPaths.every(path=>getComputedStyle(path).stroke===getComputedStyle(nodes.find(node=>node.dataset.step===path.dataset.stepPath),'::before').backgroundColor),providerMarkers:branchPaths.every(path=>path.getAttribute('marker-end').includes('branch-'+nodes.find(node=>node.dataset.step===path.dataset.stepPath).dataset.session)),anchorRadii:all('.vr-anchor').map(node=>Number(node.getAttribute('r'))),directionCues:all('.vr-direction-cue').length,futureSpineOpacity:all('.vr-spine.is-future').map(path=>Number(getComputedStyle(path).opacity)),futureSpineDashed:all('.vr-spine.is-future').every(path=>getComputedStyle(path).strokeDasharray!=='none')};
  const h=audit.lineHierarchy;
  if(h.trunkWidths.some(width=>width<4||width>5)||!h.trunkUniformColor||h.branchWidths.some(width=>width<1||width>1.8)||!h.branchColorsMatchNodes||!h.providerMarkers||h.anchorRadii.some(r=>r<4)||h.directionCues!==audit.serpentineRows.length||h.futureSpineOpacity.some(opacity=>opacity>.35)||!h.futureSpineDashed)concerns.push('Master provider trunk / matching thin provider branches / direction cues');
  audit.compactUTurns=all('.vr-wrap').map(path=>{const r=path.getBBox(),len=path.getTotalLength(),from=path.getPointAtLength(0),to=path.getPointAtLength(len);return{row:Number(path.dataset.rowWrap),side:path.dataset.turnSide,width:r.width,x:r.x,sameEdge:near(from.x,to.x),down:to.y>from.y};});
  if(audit.compactUTurns.length!==audit.serpentineRows.length-1||audit.compactUTurns.some(turn=>turn.width>56||!turn.sameEdge||!turn.down||turn.side!==(turn.row%2===0?'right':'left')||(turn.side==='right'?turn.x<canvas.clientWidth*.9:turn.x+turn.width>canvas.clientWidth*.1)))concerns.push('Compact alternating U turns without return buses');
  const lastRow=audit.serpentineRows.at(-1),endRect=rect(document.querySelector('[data-boundary="end"]'));
  audit.endAtFinalSide=lastRow.direction==='left'?endRect.right<Math.min(...nodes.filter(node=>Number(node.dataset.row)===lastRow.row).map(node=>rect(node).left)):endRect.left>rect(canvas).left+rect(canvas).width*.6;
  if(!audit.endAtFinalSide)concerns.push('Terminal at final end of serpentine trunk');
  audit.masterProviderIcon=Boolean(document.querySelector('.vr-main-cli .v5-mark.'+({'Claude Code':'orange',Codex:'blue',Antigravity:'green'}[masterProvider])));
  if(!audit.masterProviderIcon)concerns.push('Main session CLI icon');
  const main=document.querySelector('.vr-main'),end=document.querySelector('[data-boundary="end"]'),current=document.querySelector('.vr-node.running'),last=nodes.at(-1);
  audit.visualProgress={readout:document.querySelector('[data-current-progress]').textContent.trim(),currentBadge:all('.vr-node-badge.current').map(node=>node.closest('.vr-node').dataset.step),waitingBadges:all('.vr-node-badge.attention').map(node=>node.closest('.vr-node').dataset.step),lastBadges:all('.vr-node-badge.finished').map(node=>node.closest('.vr-node').dataset.step),pulse:all('.vr-pulse').length,traversedSpines:all('.vr-spine.is-traversed').length,futureSpines:all('.vr-spine.is-future').length,solidCompletedArcs:all('.vr-node.done').every(node=>all('.vr-svg [data-step-path="'+node.dataset.step+'"]').every(path=>path.classList.contains('is-traversed')&&getComputedStyle(path).strokeDasharray==='none')),currentSend:all('.vr-send.is-current').length,unreturnedArcs:all('.vr-back-path.is-future').length,masterLogo:Boolean(main.querySelector('img.v5-logo')),masterHeading:main.querySelector('h3').textContent.trim(),masterSize:[rect(main).width,rect(main).height],masterPosition:[main.style.left,main.style.top],startIntegrated:main.contains(document.querySelector('[data-boundary="start"]')),startTime:main.querySelector('[data-boundary="start"] time').textContent,endSize:[rect(end).width,rect(end).height],endBorder:getComputedStyle(end).borderTopStyle,endBackground:getComputedStyle(end).backgroundColor,endText:end.textContent,terminalHighlight:!running&&last.classList.contains('is-terminal'),lastAlignedWithEnd:!long||Math.abs((rect(end).left+rect(end).right)/2-(rect(last).left+rect(last).right)/2)<12};
  const v=audit.visualProgress;
  if(!v.masterLogo||v.masterHeading!=='主会话'||v.masterSize[0]<=190||v.masterSize[1]<=88||!v.startIntegrated||!v.startTime||v.endSize[0]<115||v.endSize[1]<48||!v.lastAlignedWithEnd)concerns.push('Clear master start / completion card');
  if(!v.solidCompletedArcs||!v.traversedSpines)concerns.push('Solid completed progress');
  if(running&&(v.currentBadge.join()!=='7'||v.waitingBadges.join()!=='8'||v.pulse!==1||v.currentSend!==1||v.futureSpines<1||v.unreturnedArcs!==2||!v.readout.includes('07 / 08')||v.endBorder!=='dashed'||!v.endText.includes('等待 07 / 08')))concerns.push('Current / attention labels and incomplete progress');
  if(!running&&(v.currentBadge.length||v.waitingBadges.length||v.futureSpines||v.lastBadges.join()!==String(expected)||!v.terminalHighlight||!v.readout.includes('全程完成')||!v.endText.includes('全部结果已回收')))concerns.push('Completed last step / terminal emphasis');
  const mainLabel=document.querySelector('.vr-main-cli span[data-line-safe]'),trunkMarker=document.querySelector('#vr-arrow-trunk path');
  const sameCli=branchPaths.filter(path=>path.dataset.provider===masterProvider);
  const sameColor=value=>value===mainStroke;
  audit.providerPalette={masterProvider,expectedProvider:running?'Claude Code':long?'Codex':'Antigravity',masterLabel:mainLabel.textContent.trim(),trunkColor:mainStroke,masterLabelColor:getComputedStyle(mainLabel).color,startColor:getComputedStyle(document.querySelector('.vr-main-start strong')).color,portColor:getComputedStyle(main,'::after').backgroundColor,trunkArrowColor:getComputedStyle(trunkMarker).fill,anchorColors:all('.vr-anchor,.vr-current-anchor').map(node=>getComputedStyle(node).fill),nodeBarMatchesBranches:h.branchColorsMatchNodes,sameCliBranches:sameCli.length,sameCliWidths:sameCli.map(path=>parseFloat(getComputedStyle(path).strokeWidth)),completeGreenAndLabeled:running||Boolean(end.querySelector('strong i')?.textContent.includes('✓')&&end.textContent.includes('完结')&&end.textContent.includes('全部结果已回收')&&getComputedStyle(end).backgroundColor===getComputedStyle(document.querySelector('.vr-round-state.done')).color),greenMasterEndDistinct:masterProvider!=='Antigravity'||Boolean(end.querySelector('strong i')?.textContent.includes('✓')&&end.querySelector('time')&&end.textContent.includes('全部结果已回收'))};
  const palette=audit.providerPalette;
  if(palette.masterProvider!==palette.expectedProvider||!sameColor(palette.masterLabelColor)||!sameColor(palette.startColor)||!sameColor(palette.portColor)||!sameColor(palette.trunkArrowColor)||palette.anchorColors.some(color=>!sameColor(color))||!palette.nodeBarMatchesBranches||palette.sameCliWidths.some(width=>width>1.8)||!palette.completeGreenAndLabeled||!palette.greenMasterEndDistinct)concerns.push('Master / child provider palette and green completion semantics');
  if(f.steps!==expected||f.numbers.some((n,i)=>n!==i+1)||f.masterCount!==1||!f.masterCli.includes(masterProvider)||f.sendArrows!==expected||f.returnArrows!==expected||!f.smoothPathsOnly||!f.hasStart)concerns.push('Numbered turns / fixed master / directed Bezier paths');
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
