// Layout and the three requested prototype interactions; no npm dependencies.
import {spawn} from 'node:child_process';
import {mkdir, rm, writeFile} from 'node:fs/promises';
import {resolve, dirname} from 'node:path';
import {pathToFileURL, fileURLToPath} from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const profile = resolve(root, '.chrome-tmp');
await mkdir(profile);
const browser = spawn(process.argv[2], ['--headless', '--single-process', '--in-process-gpu', '--no-sandbox', '--disable-gpu', '--disable-background-networking', '--no-first-run', `--user-data-dir=${profile}`, '--force-device-scale-factor=2', '--remote-debugging-pipe'], {stdio:['ignore','ignore','pipe','pipe','pipe']});
let sequence = 0, buffer = '';
const pending = new Map(), waiters = [];
browser.stderr.on('data', () => {});
browser.stdio[4].on('data', chunk => {
  buffer += chunk.toString();
  let index;
  while ((index = buffer.indexOf('\0')) >= 0) {
    const raw = buffer.slice(0, index);
    buffer = buffer.slice(index + 1);
    if (!raw) continue;
    const message = JSON.parse(raw);
    if (message.id) {
      const promise = pending.get(message.id);
      pending.delete(message.id);
      message.error ? promise?.reject(new Error(JSON.stringify(message.error))) : promise?.accept(message.result);
    } else {
      const i = waiters.findIndex(w => w.method === message.method && w.sessionId === message.sessionId);
      if (i >= 0) waiters.splice(i, 1)[0].accept(message.params);
    }
  }
});
function send(method, params = {}, sessionId) {
  return new Promise((accept, reject) => {
    const id = ++sequence;
    pending.set(id, {accept, reject});
    browser.stdio[3].write(JSON.stringify({id, method, params, ...(sessionId ? {sessionId} : {})}) + '\0');
  });
}
function event(method, sessionId) { return new Promise(accept => waiters.push({method, sessionId, accept})); }
function assert(value, message) { if (!value) throw new Error(message); }

try {
  const {targetId} = await send('Target.createTarget', {url:'about:blank'});
  const {sessionId} = await send('Target.attachToTarget', {targetId, flatten:true});
  await send('Page.enable', {}, sessionId);
  const evaluate = async expression => {
    const response = await send('Runtime.evaluate', {expression, awaitPromise:true, returnByValue:true}, sessionId);
    if (response.exceptionDetails) throw new Error(JSON.stringify(response.exceptionDetails));
    return response.result.value;
  };
  const results = [];
  for (const [name, width, height] of [['01-hub-attention',1440,1100], ['02-hub-running',1440,1000], ['03b-hub-history-expanded',1440,900], ['03c-hub-narrow',1180,1100]]) {
    await send('Emulation.setDeviceMetricsOverride', {width,height,deviceScaleFactor:2,mobile:false}, sessionId);
    const loaded = event('Page.loadEventFired', sessionId);
    await send('Page.navigate', {url:pathToFileURL(resolve(root,`mockups/${name}.html`)).href}, sessionId);
    await loaded;
    const layout = await evaluate(`document.fonts.ready.then(() => {
      const critical = [...document.querySelectorAll('.attention-card,.flow-card,.flow-group,.history-round,.expanded-history-title,.board-footer')];
      const outside = critical.filter(el => { const b=el.getBoundingClientRect(); return b.left<0 || b.right>innerWidth+1 || b.bottom>innerHeight+1; }).map(el => el.textContent.trim().slice(0,100));
      const textOverflow = [...document.querySelectorAll('.flow-card-title,.node-action,.mini-session')].filter(el => el.scrollWidth>el.clientWidth+1).map(el => ({text:el.textContent.trim(),scroll:el.scrollWidth,width:el.clientWidth}));
      return {viewport:[innerWidth,innerHeight],dpr:devicePixelRatio,mainWidth:document.querySelector('.v3-main').clientWidth,scrollWidth:document.documentElement.scrollWidth,flowReady:document.documentElement.dataset.flowReady,flows:[...document.querySelectorAll('.flow-diagram')].map(el => ({kind:el.dataset.flow,direction:getComputedStyle(el).getPropertyValue('--flow-direction').trim(),height:el.getBoundingClientRect().height,connectors:el.querySelectorAll('.flow-lines g > path').length})),attentionCount:document.querySelectorAll('.attention-card').length,highRiskCount:document.querySelectorAll('.attention-card .risk').length,attentionIncludesMasterConfirmation:document.querySelector('.attention-items')?.textContent.includes('待主会话确认')||false,summary:document.querySelector('.summary-stats').textContent,groupTaskCount:document.querySelector('[data-flow="current"] .flow-tasks')?.children.length,gridColumns:document.querySelector('.flow-tasks')?getComputedStyle(document.querySelector('.flow-tasks')).gridTemplateColumns:null,historyZoom:document.querySelector('.history-graph-scale')?getComputedStyle(document.querySelector('.history-graph-scale')).zoom:null,singleSessionHasGroup:document.querySelector('.single-flow')?!!document.querySelector('.single-flow .flow-group'):null,cardWidths:[...document.querySelectorAll('[data-flow="current"] .flow-card')].map(el=>el.getBoundingClientRect().width),backgrounds:[...document.querySelectorAll('.flow-card')].map(el=>getComputedStyle(el).backgroundColor),leftBorders:[...document.querySelectorAll('[data-flow="current"] .flow-card:not(.state-future)')].map(el=>({width:getComputedStyle(el).borderLeftWidth,color:getComputedStyle(el).borderLeftColor})),nestedRows:document.querySelectorAll('.mini-session').length,outside,textOverflow};
    })`);
    assert(layout.dpr===2 && layout.scrollWidth===width && layout.flowReady==='true', `${name}: viewport mismatch`);
    assert(!layout.outside.length && !layout.textOverflow.length, `${name}: overflow ${JSON.stringify(layout)}`);
    assert(layout.flows.every(flow => flow.connectors>0), `${name}: missing connectors`);
    assert(layout.backgrounds.every(color => color==='rgb(255, 255, 255)'), `${name}: nonwhite card`);
    assert(layout.leftBorders.every(border => border.width==='3px'), `${name}: incorrect provider stripe`);
    if (name==='01-hub-attention') {
      assert(layout.attentionCount===3 && layout.highRiskCount===2 && !layout.attentionIncludesMasterConfirmation, 'Cross-round attention aggregation mismatch');
      const navigation = await evaluate(`(() => {document.querySelector('#current-b2 .node-title').click();return {hash:location.hash,target:document.querySelector('#attention-b2').matches(':target')};})()`);
      assert(navigation.hash==='#attention-b2' && navigation.target, 'Waiting card navigation failed');
      layout.questionNavigation = navigation;
    }
    if (name==='02-hub-running') {
      assert(layout.attentionCount===0 && layout.summary.includes('运行 3') && layout.summary.includes('排队 1') && layout.summary.includes('派发 5/16'), 'Running summary mismatch');
      const interaction = await evaluate(`(() => {const toggle=document.querySelector('.nested-toggle'),children=document.querySelector('.nested-children'),group=document.querySelector('.flow-group');const initialHeight=group.offsetHeight;toggle.click();const collapsed={hidden:children.hidden,expanded:toggle.getAttribute('aria-expanded'),height:group.offsetHeight};toggle.click();document.querySelector('.wait-dependency').click();return {rows:children.children.length,initialHeight,collapsed,restoredHeight:group.offsetHeight,expanded:toggle.getAttribute('aria-expanded'),dependencyHash:location.hash,dependencyHighlighted:document.querySelector('#current-b1').matches(':target'),outline:getComputedStyle(document.querySelector('#current-b1')).outlineStyle};})()`);
      assert(interaction.rows===2 && interaction.collapsed.hidden && interaction.collapsed.expanded==='false' && interaction.collapsed.height<interaction.initialHeight && interaction.expanded==='true' && interaction.restoredHeight===interaction.initialHeight, 'Nested rows toggle failed');
      assert(interaction.dependencyHash==='#current-b1' && interaction.dependencyHighlighted && interaction.outline==='solid', 'Queue dependency highlight failed');
      layout.interactions = interaction;
    }
    if (name==='03b-hub-history-expanded') assert(layout.historyZoom==='0.85' && layout.singleSessionHasGroup===false, 'History zoom or single-session layout mismatch');
    if (name==='03c-hub-narrow') assert(layout.mainWidth===920 && layout.flows[0].direction==='vertical' && layout.gridColumns.split(' ').length===2, 'Narrow layout mismatch');
    results.push({file:name+'.html', ...layout});
    console.log(JSON.stringify({name, ...layout}));
  }
  await writeFile(resolve(root,'layout-review.json'), JSON.stringify({revision:'v3-flow',checks:results},null,2)+'\n');
} finally {
  browser.kill('SIGTERM');
  await new Promise(accept => browser.once('exit', accept));
  await rm(profile, {recursive:true});
}
