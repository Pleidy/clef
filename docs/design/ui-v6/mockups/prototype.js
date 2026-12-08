// Presentation only: deterministic SVG geometry, local method selection and menus.
function drawFlow() {
  const flow = document.querySelector('.v6-flow');
  if (!flow) return;
  const svg = flow.querySelector('.v6-routes'), base = flow.getBoundingClientRect();
  const box = node => { const r=node.getBoundingClientRect();return {x:r.left-base.left-1,y:r.top-base.top-1,w:r.width,h:r.height,cx:r.left-base.left-1+r.width/2,cy:r.top-base.top-1+r.height/2}; };
  const master=box(flow.querySelector('.v6-master')), end=box(flow.querySelector('.v6-end'));
  const nodes=[...flow.querySelectorAll('.v6-step')].map(node=>({node,...box(node)}));
  const dispatchX=master.x+master.w+46, returnX=master.x+master.w+22;
  const portOut=master.cy-18, portBack=master.cy+18;
  const yTop=Math.min(portBack,...nodes.map(n=>n.y-14));
  const yBottom=Math.max(portBack,...nodes.map(n=>n.y-14));
  const returnPad=flow.classList.contains('long')?7:12;
  const returnTop=Math.min(portOut,...nodes.map(n=>n.y+n.h+returnPad));
  const returnBottom=Math.max(portOut,...nodes.map(n=>n.y+n.h+returnPad));
  const defs=`<defs><marker id="v6-arrow-send" markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto" markerUnits="userSpaceOnUse"><path d="M0 0 L6 3 L0 6 Z" style="fill:var(--primary);stroke:none"/></marker><marker id="v6-arrow-return" markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto" markerUnits="userSpaceOnUse"><path d="M0 0 L6 3 L0 6 Z" style="fill:var(--fg-faint);stroke:none"/></marker><marker id="v6-arrow-finish" markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto" markerUnits="userSpaceOnUse"><path d="M0 0 L6 3 L0 6 Z" style="fill:var(--v5-green);stroke:none"/></marker></defs>`;
  const paths=[
    `<path class="dispatch-bus" d="M${master.x+master.w} ${portOut} C${dispatchX-12} ${portOut} ${returnX-4} ${portBack} ${dispatchX} ${portBack} M${dispatchX} ${yTop} V${yBottom}"/>`,
    `<path class="return-bus" marker-end="url(#v6-arrow-return)" d="M${returnX} ${returnTop} V${returnBottom} M${returnX} ${portOut} C${returnX+8} ${portOut} ${master.x+master.w+12} ${portBack} ${master.x+master.w} ${portBack}"/>`,
  ];
  for(const n of nodes) {
    const ySend=n.y-14, yReceive=n.y+n.h+returnPad;
    paths.push(`<path class="send ${n.node.dataset.state}" data-to-step="${n.node.dataset.step}" marker-end="url(#v6-arrow-send)" d="M${dispatchX} ${ySend} H${n.cx-6} Q${n.cx} ${ySend} ${n.cx} ${ySend+6} V${n.y-1}"/>`);
    paths.push(`<path class="receive ${['done','answered'].includes(n.node.dataset.state)?'':'pending'}" data-from-step="${n.node.dataset.step}" marker-end="url(#v6-arrow-return)" d="M${n.cx} ${n.y+n.h} V${yReceive-4} Q${n.cx} ${yReceive} ${n.cx-4} ${yReceive} H${returnX}"/>`);
  }
  const future=flow.querySelector('.v6-end').dataset.endState==='waiting';
  const finishY=Math.max(end.y+end.h,...nodes.map(n=>n.y+n.h))+26;
  const finishPath=flow.classList.contains('short')?`M${master.cx} ${master.y+master.h} V${end.cy-8} Q${master.cx} ${end.cy} ${master.cx+8} ${end.cy} H${end.x}`:`M${master.cx} ${master.y+master.h} V${finishY-8} Q${master.cx} ${finishY} ${master.cx+8} ${finishY} H${end.cx-8} Q${end.cx} ${finishY} ${end.cx} ${finishY-8} V${end.y+end.h+1}`;
  paths.push(`<path class="finish ${future?'future':''}" marker-end="url(#${future?'v6-arrow-return':'v6-arrow-finish'})" d="${finishPath}"/>`);
  svg.setAttribute('viewBox',`0 0 ${flow.clientWidth} ${flow.clientHeight}`);
  svg.innerHTML=defs+paths.join('');
}
window.addEventListener('load',drawFlow);
window.addEventListener('resize',drawFlow);

const methods={
  script:{command:'curl -fsSL https://opencode.ai/install | bash',source:'官方 V1 脚本',location:'用户安装目录 · ~/.opencode/bin',prerequisite:'需要网络 · curl / bash 检测通过'},
  homebrew:{command:'brew install anomalyco/tap/opencode',source:'Homebrew（V1 tap）',location:'当前 Homebrew 目录 · /opt/homebrew',prerequisite:'需要网络 · brew 检测通过'},
  npm:{command:'npm install -g opencode-ai',source:'npm（V1）',location:'当前 npm 全局安装目录',prerequisite:'需要网络 · npm 检测通过'},
};
document.querySelectorAll('[data-method]').forEach(button=>button.addEventListener('click',()=>{
  const method=methods[button.dataset.method];
  document.querySelectorAll('[data-method]').forEach(option=>{const chosen=option===button;option.classList.toggle('selected',chosen);option.setAttribute('aria-pressed',String(chosen));});
  for(const [selector,key] of [['[data-command]','command'],['[data-source]','source'],['[data-location]','location'],['[data-prerequisite]','prerequisite']]) document.querySelector(selector).textContent=method[key];
  document.querySelector('[data-script-warning]').hidden=button.dataset.method!=='script';
}));
document.querySelectorAll('.v5-option').forEach(button=>button.addEventListener('click',()=>{
  document.querySelectorAll('.v5-option').forEach(option=>{const chosen=option===button;option.classList.toggle('selected',chosen);option.setAttribute('aria-pressed',String(chosen));if(option.textContent.startsWith('其它'))option.textContent=chosen?'其它 ✓':'其它';});
}));
document.addEventListener('click',event=>{
  for(const menu of document.querySelectorAll('.v5-more,.v6-history-control')) if(menu.open&&!menu.contains(event.target))menu.open=false;
});
document.addEventListener('keydown',event=>{
  if(event.key!=='Escape')return;
  const menu=event.target.closest('.v5-more[open],.v6-history-control[open]');
  if(menu){event.preventDefault();menu.open=false;menu.querySelector('summary').focus();}
});
