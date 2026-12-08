// Local design geometry and selection. No product endpoints or CLI execution.
const models=new Map([...document.querySelectorAll('.vr-node')].map(node=>[Number(node.dataset.step),JSON.parse(node.dataset.model)]));
const $canvas=()=>document.querySelector('.vr-canvas');
function put(node,x,y){node.style.left=`${x}px`;node.style.top=`${y}px`;}
function box(node){const base=$canvas().getBoundingClientRect(),r=node.getBoundingClientRect();return{x:r.left-base.left-1,y:r.top-base.top-1,w:r.width,h:r.height,cx:r.left-base.left-1+r.width/2,cy:r.top-base.top-1+r.height/2};}
const C=(s,c1,c2,e)=>`M${s[0]} ${s[1]} C${c1[0]} ${c1[1]} ${c2[0]} ${c2[1]} ${e[0]} ${e[1]}`;
function route(d,kind,step,window){
  const send=kind==='vr-send',terminal=document.querySelector(`.vr-node[data-step="${step.number}"]`).classList.contains('is-terminal');
  const passed=step.state==='done',current=step.state==='running'&&send,waiting=step.state==='waiting'&&send;
  const progress=passed||current?'is-traversed':waiting?'is-waiting':'is-future';
  const actor={A:'var(--v5-green)',B:'var(--v5-orange)',C:'var(--primary)'}[step.session];
  return `<path class="${kind} ${progress} ${current?'is-current':''} ${terminal?'is-terminal':''}" data-step-path="${step.number}" data-path-kind="${kind}" data-progress="${progress}" data-provider="${step.provider}" data-window="${[...window].sort((a,b)=>a-b).join(',')}" style="--route-color:${actor}" marker-end="url(#vr-arrow-branch-${step.session})" d="${d}"/>`;
}
function markerDefs(){return `<defs><marker id="vr-arrow-trunk" markerWidth="12" markerHeight="11" refX="10.5" refY="5.5" orient="auto" markerUnits="userSpaceOnUse"><path d="M0 0 L11 5.5 L0 11 L3.5 5.5 Z" style="fill:var(--vr-trunk);stroke:none"/></marker>${[['A','var(--v5-green)'],['B','var(--v5-orange)'],['C','var(--primary)']].map(([name,color])=>`<marker id="vr-arrow-branch-${name}" markerWidth="5" markerHeight="5" refX="4.5" refY="2.5" orient="auto" markerUnits="userSpaceOnUse"><path d="M0 0 L5 2.5 L0 5 Z" style="fill:${color};stroke:none"/></marker>`).join('')}</defs>`;}
function draw(){
  const flow=$canvas(),nodes=[...flow.querySelectorAll('.vr-node')],w=flow.clientWidth;
  const long=flow.classList.contains('is-long'),short=flow.classList.contains('is-short');
  const main=flow.querySelector('.vr-main'),end=flow.querySelector('[data-boundary="end"]');
  put(main,20,80);
  put(end,short?w-228:long?w-226:20,short?128:long?542:394);
  const rows=long?[nodes.slice(0,4),nodes.slice(4,9),nodes.slice(9)]:short?[nodes]:[nodes.slice(0,4),nodes.slice(4)];
  const ys=long?[170,350,534]:[170,438],paths=[];
  for(let row=0;row<rows.length;row++){
    const list=rows[row],direction=row%2===0?1:-1,left=short?290:row===0?260:long?36:260,right=short?w-280:long?w-22:w-52;
    const start=direction===1?left:right,finish=direction===1?right:left,delta=(finish-start)/list.length,y=ys[row];
    if(row===0)paths.push(`<path class="vr-spine is-traversed" data-root-lead d="${C([box(main).x+box(main).w,y],[start-16,y],[start-8,y],[start,y])}"/>`);
    for(let index=0;index<list.length;index++){
      const node=list[index],step=models.get(Number(node.dataset.step)),upper=long||index%2===0;
      const ax=start+index*delta,bx=ax+delta,mx=(ax+bx)/2;
      const cy=long?[94,278,462][row]:row===0?(upper?94:234):(upper?362:502);
      put(node,mx-node.offsetWidth/2,cy-node.offsetHeight/2);node.dataset.row=row;node.dataset.direction=String(direction);
      const r=box(node),edge=upper?r.y+r.h:r.y,sign=upper?1:-1;
      // Ordered control points keep both paths inside this step's horizontal slot.
      const taggedBelow=!upper&&(step.state==='waiting'||node.classList.contains('is-terminal'));
      const sendX=mx+(taggedBelow?(direction===1?(step.state==='waiting'?15:20):35):-direction*12),backX=mx+(taggedBelow?(direction===1?35:15):direction*12);
      const send=taggedBelow?C([ax,y],[ax+delta*.2,y],[sendX,y],[sendX,y+4])+` C${sendX} ${y+8} ${sendX} ${edge-4} ${sendX} ${edge}`:C([ax,y],[ax+delta*.23,y],[sendX,edge+sign*17],[sendX,edge]);
      const back=C([backX,edge],[backX,edge+sign*17],[bx-delta*.23,y],[bx,y]);
      paths.push(route(send,'vr-send',step,[ax,bx]),route(back,'vr-back-path',step,[ax,bx]));
      const segment=(from,to,progress,extra='')=>`<path class="vr-spine ${progress}" data-row="${row}" data-direction="${direction}" data-spine-step="${step.number}" data-progress="${progress}" d="${C([from,y],[from+(to-from)*.33,y],[from+(to-from)*.67,y],[to,y])}" ${extra}/>`;
      if(step.state==='running')paths.push(segment(ax,mx,'is-traversed','data-current-lead'),segment(mx,bx,'is-future'),`<circle class="vr-current-anchor" cx="${mx}" cy="${y}" r="6.5"/>`);
      else paths.push(segment(ax,bx,step.state==='done'?'is-traversed':'is-future'));
      if(index===0){const cue=mx+direction*5;paths.push(`<path class="vr-direction-cue ${step.state==='done'?'is-traversed':'is-future'}" data-row-direction="${direction}" marker-end="url(#vr-arrow-trunk)" d="${C([cue-direction*11,y],[cue-direction*8,y],[cue-direction*3,y],[cue,y])}"/>`);}
      paths.push(`<circle class="vr-anchor ${step.state==='done'||step.state==='running'?'is-traversed':'is-future'}" cx="${ax}" cy="${y}" r="4.5"/>`);
    }
    if(row<rows.length-1){
      const nextY=ys[row+1],outer=direction===1?w-8:12,radius=Math.min(18,Math.abs(outer-finish)),midY=(y+nextY)/2;
      const wrap=C([finish,y],[finish+(outer-finish)*.5523,y],[outer,y+radius*.4477],[outer,y+radius])+` C${outer} ${midY} ${outer} ${midY} ${outer} ${nextY-radius} C${outer} ${nextY-radius*.4477} ${finish+(outer-finish)*.5523} ${nextY} ${finish} ${nextY}`;
      const passed=list.every(node=>node.dataset.state==='done');
      paths.push(`<path class="vr-wrap ${passed?'is-traversed':'is-future'}" data-row-wrap="${row}" data-turn-side="${direction===1?'right':'left'}" d="${wrap}"/>`);
    }else{
      const e=box(end),future=flow.dataset.running==='true';
      const d=direction===-1?C([finish,y],[finish-25,y],[e.x+e.w+25,e.cy],[e.x+e.w,e.cy]):short?C([finish,y],[finish+20,y],[e.x-20,e.cy],[e.x,e.cy]):C([finish,y],[w-6,y],[w-6,e.cy],[e.x+e.w,e.cy]);
      paths.push(`<path class="vr-boundary-path ${future?'future':''}" data-end-direction="${direction}" marker-end="url(#vr-arrow-trunk)" d="${d}"/>`);
    }
  }
  const svg=flow.querySelector('.vr-svg');svg.setAttribute('viewBox',`0 0 ${w} ${flow.clientHeight}`);svg.innerHTML=markerDefs()+paths.join('');
}
function selectStep(number){
  const model=models.get(Number(number));
  for(const node of document.querySelectorAll('.vr-node')){const selected=Number(node.dataset.step)===model.number;node.classList.toggle('is-selected',selected);node.setAttribute('aria-pressed',String(selected));}
  const inspector=document.querySelector('.vr-inspector');inspector.dataset.selected=model.number;inspector.classList.toggle('is-running',model.state==='running');
  const values={number:`步骤 ${String(model.number).padStart(2,'0')}`,identity:`${model.provider} · ${model.session}·T${model.turn}`,title:model.title,summary:model.state==='running'?'正在调整协议映射与错误处理，已完成前一轮审核反馈的定位。':model.state==='waiting'?'问题已回主会话，等待用户决定验收范围。':model.preview+'，执行结果已回收至主会话。',duration:model.time,usage:`${model.tokens>=1000?(model.tokens/1000).toFixed(2)+'M':model.tokens+'K'} tokens`,started:model.started,state:model.state==='running'?'运行中':model.state==='waiting'?'待确认':'已完成',context:model.state==='running'?'实时步骤 · 自动权限 · 等待回执':model.state==='waiting'?'问题已回主会话 · 待决定后续接':'已回主会话 · 当前 turn 的执行记录',record:`会话 ${model.session} · turn ${model.turn} · ${model.provider}`};
  for(const [key,value]of Object.entries(values))inspector.querySelector(`[data-inspector="${key}"]`).textContent=value;
  draw();
}
window.addEventListener('load',draw);window.addEventListener('resize',draw);
document.querySelectorAll('.vr-node').forEach(node=>node.addEventListener('click',()=>selectStep(node.dataset.step)));
document.querySelectorAll('[data-select-step]').forEach(node=>node.addEventListener('click',()=>selectStep(node.dataset.selectStep)));
document.querySelectorAll('.v5-option').forEach(button=>button.addEventListener('click',()=>document.querySelectorAll('.v5-option').forEach(option=>{const selected=option===button;option.classList.toggle('selected',selected);option.setAttribute('aria-pressed',String(selected));if(option.textContent.startsWith('其它'))option.textContent=selected?'其它 ✓':'其它';})));
document.addEventListener('click',event=>{for(const menu of document.querySelectorAll('.v5-more,.vr-history'))if(menu.open&&!menu.contains(event.target))menu.open=false;});
document.addEventListener('keydown',event=>{if(event.key==='Escape'){const menu=event.target.closest('.v5-more[open],.vr-history[open]');if(menu){event.preventDefault();menu.open=false;menu.querySelector('summary').focus();}}});
