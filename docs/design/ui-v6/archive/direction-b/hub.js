// Static design interaction and geometry only. No API calls or running CLI tasks.
const models = new Map([...document.querySelectorAll('.vr-node')].map(node=>[Number(node.dataset.step),JSON.parse(node.dataset.model)]));
const $canvas=()=>document.querySelector('.vr-canvas');
function put(node,x,y){node.style.left=`${x}px`;node.style.top=`${y}px`;}
function box(node){const base=$canvas().getBoundingClientRect(),r=node.getBoundingClientRect();return{x:r.left-base.left-1,y:r.top-base.top-1,w:r.width,h:r.height,cx:r.left-base.left-1+r.width/2,cy:r.top-base.top-1+r.height/2};}
const C=(s,c1,c2,e)=>`M${s[0]} ${s[1]} C${c1[0]} ${c1[1]} ${c2[0]} ${c2[1]} ${e[0]} ${e[1]}`;
const actor=step=>({A:'var(--v5-green)',B:'var(--v5-orange)',C:'var(--primary)'})[step.session];
function route(d,kind,step,extra='') {
  const n=document.querySelector(`.vr-node[data-step="${step.number}"]`),focus=n.classList.contains('is-selected');
  return `<path class="${kind} ${focus?'is-focused':''} ${step.state==='waiting'?'is-waiting':''} ${kind==='vr-back-path'&&step.state!=='done'?'pending':''}" data-step-path="${step.number}" data-path-kind="${kind}" style="--route-color:${actor(step)}" marker-end="url(#vr-arrow-${focus?'focus':kind==='vr-send'?'send':'back'})" d="${d}" ${extra}/>`;
}
function markerDefs(){return `<defs>${[['send','var(--primary)'],['back','var(--fg-faint)'],['focus','var(--primary)'],['end','var(--v5-green)']].map(([name,color])=>`<marker id="vr-arrow-${name}" markerWidth="5" markerHeight="5" refX="4.5" refY="2.5" orient="auto" markerUnits="userSpaceOnUse"><path d="M0 0 L5 2.5 L0 5 Z" style="fill:${color};stroke:none"/></marker>`).join('')}</defs>`;}
function drawA(flow,nodes,w,h) {
  const long=flow.classList.contains('is-long'),short=flow.classList.contains('is-short');
  const master=flow.querySelector('.vr-main'),begin=flow.querySelector('[data-boundary="start"]'),end=flow.querySelector('[data-boundary="end"]');
  put(master,24,158);put(begin,25,123);
  put(end,long?34:flow.dataset.running==='true'?w-100:w-152,long?419:191);
  const start=174,right=long?w-64:short?w-180:w-114,rows=long?2:1;
  const paths=[];
  let spine=`M154 200 C161 200 167 200 ${start} 200`;
  for(let row=0;row<rows;row++) {
    const list=long?nodes.slice(row*7,row*7+7):nodes;
    const direction=row===0?1:-1,from=row===0?start:right,to=row===0?right:start,delta=(to-from)/list.length;
    const baseY=row===0?200:428;
    for(let index=0;index<list.length;index++) {
      const node=list[index],step=models.get(Number(node.dataset.step)),number=step.number;
      const ax=from+index*delta,bx=ax+delta,mx=(ax+bx)/2,upper=number%2===1;
      const cy=row===0?(upper?110:long?270:278):(upper?338:506);
      put(node,mx-node.offsetWidth/2,cy-node.offsetHeight/2);
      const r=box(node),edgeY=upper?r.y+r.h:r.y,sign=upper?1:-1;
      const controlY=upper?Math.max(edgeY+12,baseY-28):Math.min(edgeY-12,baseY+28);
      const send=C([ax,baseY],[ax+delta*.28,controlY],[mx+direction*26,edgeY+sign*24],[mx-direction*7,edgeY]);
      const back=C([mx+direction*7,edgeY],[mx-direction*26,edgeY+sign*24],[bx-delta*.28,controlY],[bx,baseY]);
      paths.push(route(send,'vr-send',step),route(back,'vr-back-path',step));
      paths.push(`<circle class="vr-anchor" cx="${ax}" cy="${baseY}" r="2"/>`);
      spine+=` C${ax+delta*.33} ${baseY+1} ${ax+delta*.67} ${baseY-1} ${bx} ${baseY}`;
    }
    if(row===0&&long)spine+=` C${w-6} 200 ${w-6} 428 ${right} 428`;
  }
  const target=long?[150,428]:[box(end).x-6,200],last=long?[start,428]:[right,200];
  spine+=` C${last[0]+(long?-7:5)} ${last[1]} ${target[0]+(long?7:-5)} ${target[1]} ${target[0]} ${target[1]}`;
  return `<path class="vr-spine" marker-end="url(#vr-arrow-${flow.dataset.running==='true'?'back':'end'})" d="${spine}"/>`+paths.join('');
}
function polar(cx,cy,rx,ry,deg){const a=deg*Math.PI/180;return[cx+rx*Math.cos(a),cy+ry*Math.sin(a)];}
function petal(n,root,step) {
  const dx=n.cx-root.cx,dy=n.cy-root.cy,angle=Math.atan2(dy,dx),off=.065;
  const source=[root.cx+80*Math.cos(angle+off),root.cy+86*Math.sin(angle+off)];
  const target=[root.cx+80*Math.cos(angle-off),root.cy+86*Math.sin(angle-off)];
  const vertical=Math.abs(dy)/(n.h/2)>Math.abs(dx)/(n.w/2);
  if(vertical){
    const y=dy<0?n.y+n.h:n.y,sign=dy<0?1:-1;
    return route(C(source,[source[0]+(n.cx-source[0])*.3,source[1]+(y-source[1])*.25],[n.cx+20,y+sign*18],[n.cx-7,y]),'vr-send',step)+route(C([n.cx+7,y],[n.cx-20,y+sign*18],[target[0]+(n.cx-target[0])*.3,target[1]+(y-target[1])*.25],target),'vr-back-path',step);
  }
  const x=dx>0?n.x:n.x+n.w,sign=dx>0?-1:1;
  return route(C(source,[source[0]+(x-source[0])*.3,source[1]+8],[x+sign*18,n.cy+20],[x,n.cy-6]),'vr-send',step)+route(C([x,n.cy+6],[x+sign*18,n.cy-20],[target[0]+(x-target[0])*.3,target[1]-8],target),'vr-back-path',step);
}
function outerPetal(n,root,step,index) {
  const {cx,cy}=root;
  const eLeft=[n.x,n.cy-5],eLeftBack=[n.x,n.cy+5],eRight=[n.x+n.w,n.cy-5],eRightBack=[n.x+n.w,n.cy+5];
  let send,back;
  if(index===0){send=C([cx-7,cy-86],[cx-5,cy-185],[n.x-90,n.cy-20],eLeft);back=C(eLeftBack,[n.x-73,n.cy-1],[cx+15,cy-165],[cx+7,cy-86]);}
  if(index===1){send=C([cx+72,cy-38],[cx+150,cy-58],[n.x-70,n.cy-9],eLeft);back=C(eLeftBack,[n.x-70,n.cy+12],[cx+150,cy-45],[cx+75,cy-26]);}
  if(index===2){send=C([cx+72,cy+38],[cx+150,cy+58],[n.x-70,n.cy-9],eLeft);back=C(eLeftBack,[n.x-70,n.cy+12],[cx+150,cy+60],[cx+75,cy+26]);}
  if(index===3){send=C([cx-7,cy+86],[cx-5,cy+185],[n.x-90,n.cy+20],eLeft);back=C(eLeftBack,[n.x-70,n.cy+12],[cx+15,cy+165],[cx+7,cy+86]);}
  if(index===4){send=C([cx+7,cy+86],[cx+5,cy+185],[n.x+n.w+90,n.cy+20],eRight);back=C(eRightBack,[n.x+n.w+70,n.cy+12],[cx-15,cy+165],[cx-7,cy+86]);}
  if(index===5){send=C([cx-72,cy+38],[cx-150,cy+58],[n.x+n.w+70,n.cy-9],eRight);back=C(eRightBack,[n.x+n.w+70,n.cy+12],[cx-150,cy+60],[cx-75,cy+26]);}
  if(index===6){send=C([cx-72,cy-38],[cx-150,cy-58],[n.x+n.w+70,n.cy-9],eRight);back=C(eRightBack,[n.x+n.w+70,n.cy+12],[cx-150,cy-45],[cx-75,cy-26]);}
  if(index===7){send=C([cx+7,cy-86],[cx+5,cy-185],[n.x+n.w+90,n.cy-20],eRight);back=C(eRightBack,[n.x+n.w+73,n.cy-1],[cx-15,cy-165],[cx-7,cy-86]);}
  return route(send,'vr-send',step)+route(back,'vr-back-path',step);
}
function drawB(flow,nodes,w,h) {
  const long=flow.classList.contains('is-long'),short=flow.classList.contains('is-short'),cx=w/2,cy=h/2;
  const main=flow.querySelector('.vr-main'),begin=flow.querySelector('[data-boundary="start"]'),end=flow.querySelector('[data-boundary="end"]');
  put(main,cx-(long?70:80),cy-(long?60:74));
  if(short){put(begin,cx-300,48);put(end,cx+200,h-70);}
  else{put(begin,cx+(long?160:66),31);put(end,cx-(long?290:190),31);}
  const rx=long?420:253,ry=long?175:168;
  nodes.forEach((node,index)=>{
    let p;
    if(short)p=index===0?[cx-252,cy-80]:[cx+252,cy+80];
    else if(long&&index>=8)p=polar(cx,cy,230,105,-60+(index-8)*60);
    else p=polar(cx,cy,rx,ry,-60+index*(300/7));
    put(node,p[0]-node.offsetWidth/2,p[1]-node.offsetHeight/2);
  });
  const root={cx,cy},paths=[];
  for(let i=0;i<nodes.length;i++){
    const n=box(nodes[i]),step=models.get(Number(nodes[i].dataset.step));
    paths.push(long&&i<8?outerPetal(n,root,step,i):petal(n,root,step));
  }
  const start=box(begin),endBox=box(end),first=box(nodes[0]),future=flow.dataset.running==='true';
  const startPath=C([start.cx,start.y+start.h],[start.cx,start.y+start.h+10],[first.cx,first.y-12],[first.cx,first.y]);
  const endPath=short?C([cx,cy+86],[cx,cy+150],[endBox.x-40,endBox.cy],[endBox.x,endBox.cy]):C([cx,cy-86],[cx,cy-160],[endBox.x+endBox.w+45,endBox.cy-8],[endBox.x+endBox.w,endBox.cy]);
  paths.push(`<path class="vr-boundary-path" marker-end="url(#vr-arrow-end)" d="${startPath}"/>`,`<path class="vr-boundary-path ${future?'future':''}" marker-end="url(#vr-arrow-${future?'back':'end'})" d="${endPath}"/>`);
  return paths.join('');
}
function draw(){
  const flow=$canvas();if(!flow)return;
  const nodes=[...flow.querySelectorAll('.vr-node')],w=flow.clientWidth,h=flow.clientHeight;
  const svg=flow.querySelector('.vr-svg');
  const paths=flow.dataset.direction==='A'?drawA(flow,nodes,w,h):drawB(flow,nodes,w,h);
  svg.setAttribute('viewBox',`0 0 ${w} ${h}`);svg.innerHTML=markerDefs()+paths;
}
function selectStep(number){
  const model=models.get(Number(number));if(!model)return;
  for(const node of document.querySelectorAll('.vr-node')){const chosen=Number(node.dataset.step)===model.number;node.classList.toggle('is-selected',chosen);node.setAttribute('aria-pressed',String(chosen));}
  const inspector=document.querySelector('.vr-inspector');inspector.dataset.selected=model.number;inspector.classList.toggle('is-running',model.state==='running');
  const values={number:`步骤 ${String(model.number).padStart(2,'0')}`,identity:`${model.provider} · ${model.session}·T${model.turn}`,title:model.phase,summary:model.state==='running'?'正在调整协议映射与错误处理，已完成前一轮审核反馈的定位。':model.state==='waiting'?'问题已回主会话，等待用户决定验收范围。':model.preview+'，执行结果已回收至主会话。',duration:model.time,usage:`${model.tokens>=1000?(model.tokens/1000).toFixed(2)+'M':model.tokens+'K'} tokens`,started:model.started,state:model.state==='running'?'运行中':model.state==='waiting'?'待确认':'已完成',context:model.state==='running'?'实时步骤 · 自动权限 · 等待回执':model.state==='waiting'?'问题已回主会话 · 待决定后续接':'已回主会话 · 当前 turn 的执行记录',record:`会话 ${model.session} · turn ${model.turn} · ${model.provider}`};
  for(const [key,value]of Object.entries(values))inspector.querySelector(`[data-inspector="${key}"]`).textContent=value;
  draw();
}
window.addEventListener('load',draw);window.addEventListener('resize',draw);
document.querySelectorAll('.vr-node').forEach(node=>node.addEventListener('click',()=>selectStep(node.dataset.step)));
document.querySelectorAll('[data-select-step]').forEach(node=>node.addEventListener('click',()=>selectStep(node.dataset.selectStep)));
document.querySelectorAll('.v5-option').forEach(button=>button.addEventListener('click',()=>document.querySelectorAll('.v5-option').forEach(option=>{const chosen=option===button;option.classList.toggle('selected',chosen);option.setAttribute('aria-pressed',String(chosen));if(option.textContent.startsWith('其它'))option.textContent=chosen?'其它 ✓':'其它';})));
document.addEventListener('click',event=>{for(const menu of document.querySelectorAll('.v5-more,.vr-history'))if(menu.open&&!menu.contains(event.target))menu.open=false;});
document.addEventListener('keydown',event=>{if(event.key==='Escape'){const menu=event.target.closest('.v5-more[open],.vr-history[open]');if(menu){event.preventDefault();menu.open=false;menu.querySelector('summary').focus();}}});
