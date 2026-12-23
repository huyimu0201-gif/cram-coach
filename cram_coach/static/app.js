import {commands,composer,icon,tool,searchHint} from './components.js'
import {$,lang,t,el,box,text,row,stack,btn,modal,input,select,api,toast,number,dialog} from './ui.js'
import {settings,job} from './models.js'
let course=localStorage.course||'',courses=[],info,state,current,tab=0
const main=$('main')
const call=(action,p={})=>api(action,{course,...p})
document.documentElement.lang=lang
document.documentElement.classList.toggle('dark',localStorage.theme==='dark')
const label=(s,node)=>el('label','',s,node)
const modes={closed:t('闭卷','Closed book'),open:t('开卷','Open book')}
const steps=t(['读题与已知条件','关键词映射','第一眼预判','逐步推导','批改与回验','考场表述'],['Read the question','Map keywords','First intuition','Derive step by step','Grade & compare','Exam wording'])
function toolbar(){
  const dark=document.documentElement.classList.contains('dark')
  const theme=btn(icon(dark?'sun':'moon'),()=>{
    localStorage.theme=document.documentElement.classList.toggle('dark')?'dark':'light'
    toolbar()
  })
  theme.title=dark?t('切换浅色','Light mode'):t('切换深色','Dark mode')
  theme.setAttribute('aria-label',theme.title)
  const find=tool('search',t('搜索课程与锚点','Find courses & anchors'),palette,'search')
  find.append(searchHint())
  find.setAttribute('aria-label',t('搜索课程与锚点','Find courses & anchors'))
  $('#tools').replaceChildren(find,tool('add',t('导入','Import'),()=>wizard()),
    tool('model',t('模型设置','Providers'),settings),
    btn(lang==='zh'?'EN':'中文',()=>{localStorage.lang=t('en','zh');location.reload()}),theme)
}
async function demo(){
  await api('demo')
  await load('Orbit')
}
function wizard(edit=false){
  const c=edit?current:{}
  const name=input(c.name,t('课程名','Course')),path=input('',t('本机资料文件夹完整路径','Absolute source folder'))
  name.disabled=edit
  const tpl=select({stem_formula:t('公式与定理','Formulas'),domain_anchor:t('规则与流程','Rules & procedures')},c.template)
  const exam=input(c.exam,'','date'),mode=select(modes,c.mode),weights=input(c.weights,t('如 期末 70%','e.g. Final 70%'))
  const save=btn(edit?t('保存','Save'):t('只读导入','Import read-only'),async()=>{
    const r=await api(edit?'setup':'ingest',{course:name.value,path:path.value,template:tpl.value,exam:exam.value,mode:mode.value,weights:weights.value})
    dialog.close();await load(name.value)
    if(!edit)toast(t('已导入 ','Imported ')+r.pages+t(' 页，',' pages, ')+r.questions+t(' 题',' questions'))
  },'primary')
  modal(edit?t('考试设置','Exam settings'):t('建立课程','Add course'),name,...(edit?[]:[path]),label(t('锚点模板','Template'),tpl),row(label(t('考试日期','Exam date'),exam),mode),label(t('考核权重','Weights'),weights),row(save,...(edit?[]:[btn(t('载入示例','Load demos'),async()=>{dialog.close();await demo()})])))
}
async function load(next=course){
  courses=(await api('courses')).courses
  current=courses.find(x=>x.name===next)||courses[0]
  toolbar()
  if(!current){
    const pic=el('img');pic.src='landscape.svg';pic.alt=''
    main.replaceChildren(box('intro',box('pad stack',text('CRAM COACH   /   01','eyebrow'),
      el('h1','',t('从一道题开始。','Start with one question.')),
      text(t('导入讲义或题库，先写下直觉，再逐步推导。每次练习都能回到原页核对。','Import your notes, make a prediction, then follow the reasoning back to the source.')),
      row(btn(t('体验示例课程  →','Try the demo  →'),demo,'primary'),btn(t('导入资料','Import files'),()=>wizard())),
      text(t('仅存本机  ·  离线可用','Stored locally  ·  Works offline'),'muted')),pic))
    return
  }
  course=localStorage.course=current.name
  info=await call('info')
  state=await call('status')
  tab=0
  draw()
}
async function move(action='next',params={}){
  state=await call(action,params)
  tab=0;draw()
  if([3,4].includes(state.step))$('.composer textarea').focus({preventScroll:true})
  const currentStep=$('.step.active')
  if(currentStep.getBoundingClientRect().bottom>innerHeight||currentStep.getBoundingClientRect().top<0)currentStep.scrollIntoView({block:'nearest'})
}
function draw(){
  const s=state
  const picker=select(Object.fromEntries(courses.map(x=>[x.name,x.name])),course)
  picker.onchange=()=>load(picker.value).catch(e=>toast(e.message))
  picker.setAttribute('aria-label',t('切换课程','Switch course'))
  const infoLine=[modes[current.mode],current.exam,current.weights].filter(Boolean).join('  ·  ')
  const stat=(name,title,value)=>box('stat',box('row',icon(name),text(title)),value)
  const header=box('summary',
    box('course',box('row',picker,btn(t('考试设置','Exam settings'),()=>wizard(true),'link')),text(infoLine)),
    box('stats',stat('date',s.sprint?t('极速冲刺','Sprint'):t('距考试','Exam in'),number(s.days??'—',t(' 天',' d'),'days')),
      stat('chart',t('平均分','Mean'),number(s.score,'%','mean')),
      btn(stat('retry',t('错题','Mistakes'),number(s.mistakes,'','errors')),heat,'mistakes')),
    tool('print',t('小抄','Sheet'),sheet,'sheet'))
  const left=el('article','paper'),right=el('article','pad guide')
  const focus=btn('',()=>{
    document.body.classList.toggle('focus')
    updateFocus()
  },'link')
  function updateFocus(){
    const on=document.body.classList.contains('focus')
    focus.replaceChildren(icon(on?'back':'focus'),on?t('退出专注','Exit focus'):t('专注','Focus'))
    focus.setAttribute('aria-pressed',on)
  }
  updateFocus()
  const track=box('track',...steps.map((_,i)=>box(i<s.step?'filled':'')))
  const stages=box('stack',box('bar',row(el('h2','',t('练习向导','Study guide')),text((s.step||0)+' / 6','eyebrow')),focus),track)
  const list=box('')
  steps.forEach((name,i)=>{
    const n=i+1,active=n===(s.step||1)
    const details=stack(el('h3','',name))
    const item=box('step '+(active?'active':n<s.step?'done':''),box('circle',n<s.step?icon('check'):String(n)),details)
    if(active){item.setAttribute('aria-current','step');details.append(...controls(s))}
    else if(n===3&&s.step>3)details.append(text(s.intuition,'muted'))
    else if(n===2&&s.step>2)details.append(text(s.keywords.join(' · '),'muted'))
    list.append(item)
  })
  stages.append(list)
  if(s.step>=4){
    const task=select({explain:t('辅助讲解','Explain'),diagnose:t('诊断题','Diagnose'),...(s.step>=5?{rubric:t('采分点','Rubric'),grade:t('复核','Review'),variant:t('变式建议','Variant idea')}:{})})
    stages.append(row(task,btn(t('请求模型','Ask model'),()=>job(task.value,course)),btn(t('离线桥接','Offline bridge'),()=>job('bridge',course),'link')))
  }
  right.append(stages)
  main.replaceChildren(header,box('bar strip',text(s.status),tool('page',t('导入台账','Import ledger'),ledger,'link')),box('grid',left,right))
  source(left,s)
}
function controls(s){
  const next=title=>row(btn(title,()=>move(),'primary'))
  if(!s.step)return [text(t('先读题，圈出已知条件和求解目标。','Identify what is given and what you need to find.')),next(t('开始练习 →','Start →'))]
  if(s.step===1)return [text(t('先找出已知条件和要求的量，暂时不用套公式。','Find the given facts and the target before choosing a formula.')),next(t('查看关键词 →','Map keywords →'))]
  if(s.step===2)return [row(...s.keywords.map(k=>box('chip',k))),next(t('写下预判 →','Make a prediction →'))]
  if(s.step===3||s.step===4){
    const predict=s.step===3
    return [...s.derivation.map(x=>text(x,'note')),composer(predict,value=>
      move(predict?'submit-intuition':'grade',predict?{intuition:value}:{answer:value}))]
  }
  const extra=[]
  if(!s.label.includes('AI-adapted'))extra.push(btn(t('单条件变式','One change'),()=>move('variant')))
  if(s.step===6)return [text(s.exam_sentence||s.review,'note'),row(btn(t('下一题 →','Next question →'),()=>move(),'primary'),...extra)]
  const tag=input(s.mistake_tag)
  return [row(number(s.graded_score??'—','%'),text(s.review)),...s.feedback.map(x=>text(x,x.startsWith('✗')?'heat':'note')),
    ...(s.mistake_tag?[row(tag,btn(t('更新错因','Update tag'),()=>move('tag',{tag:tag.value})))]:[]),
    row(btn(t('考场表述 →','Exam wording →'),()=>move(),'primary'),...extra)]
}
function source(left,s){
  const content=box('pad stack')
  const tabs=[t('原题','Question'),t('核对原页','Source'),t('锚点表','Anchors')].map((title,i)=>{
    const button=tool(['book','page','pin'][i],title,()=>{tab=i;source(left,s)},tab===i?'on':'')
    button.setAttribute('aria-pressed',tab===i)
    if(i===1&&!s.step)button.disabled=true
    return button
  })
  left.replaceChildren(box('tabs',...tabs),content)
  if(tab===2){
    content.classList.add('anchors')
    content.append(...info.anchors.map(a=>tool('pin',a.anchor+' · p.'+a.num,()=>openPage(a.id))))
    if(!info.anchors.length)content.append(text(t('暂无锚点','No anchors yet'),'empty'))
    return
  }
  if(!s.step){
    const art=el('img')
    art.src='landscape.svg';art.alt=''
    content.append(box('cover',art,box('stack',text(t('当前课程','CURRENT COURSE'),'eyebrow'),el('h1','',course),text(modes[current.mode],'muted'))),
      text(t('核心锚点','Key anchors'),'eyebrow'),...info.anchors.slice(0,4).map(a=>tool('pin',a.anchor,()=>openPage(a.id),'anchor')))
    return
  }
  if(tab===1){showPage(content,s.page_id).catch(e=>toast(e.message));return}
  content.append(text(s.chapter,'eyebrow'),text(s.stem,/^\d+ *[+*/×÷-]/.test(s.stem)?'formula':'stem'))
  if(s.label)content.append(text(s.label,'heat'))
  if(s.options)content.append(...s.options.split('\n').map(x=>text(x,'note')))
  content.append(row(btn(s.cite,()=>{tab=1;source(left,s)},'link')))
  if(s.anchor)content.append(text(t('本题锚点','Anchor'),'eyebrow'),text(s.anchor,'note'))
  photo(content,s.page_id).catch(()=>{})
}
async function photo(node,id){
  const blob=await call('preview',{id})
  if(!blob)return
  const img=el('img'),url=URL.createObjectURL(blob)
  img.onload=img.onerror=()=>URL.revokeObjectURL(url);img.src=url
  node.append(img)
}
async function showPage(node,id,query=''){
  const p=await call('page',{id})
  node.append(text(p.filename+' · p.'+p.num+(p.ocr?' · OCR':''),'muted'))
  await photo(node,id)
  const pre=el('pre')
  const term=query||p.anchor
  const pos=p.body.toLowerCase().indexOf(term.toLowerCase())
  if(pos<0||!term)pre.textContent=p.body
  else pre.append(p.body.slice(0,pos),el('mark','',p.body.slice(pos,pos+term.length)),p.body.slice(pos+term.length))
  node.append(pre)
  pre.querySelector('mark')?.scrollIntoView({block:'nearest'})
}
function openPage(id,q){
  const node=stack();modal(t('原页','Source'),node);return showPage(node,id,q)
}
function palette(){
  commands({courses,anchors:info?.anchors||[],load,openPage,search:query=>call('search',{query})})
}
document.addEventListener('keydown',e=>{if(!dialog.open&&(e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='k'){e.preventDefault();palette()}})
async function ledger(){
  const {issues}=await call('issues')
  modal(t('导入台账','Import ledger'),text(JSON.stringify(info.issues)),el('pre','',issues.map(x=>x.reason+'  '+x.path).join('\n')||'✓'))
}
function heat(){
  const entries=Object.entries(state.heat).sort((a,b)=>b[1]-a[1])
  modal(t('错因热力图','Mistake heatmap'),entries.length?row(...entries.map(([k,v])=>box('heat '+(v>1?'hot':''),k+' × '+v))):text(t('暂无错题','No mistakes yet')))
}
async function sheet(){
  const mode=select(modes,current.mode),pre=el('pre')
  mode.onchange=async()=>{pre.textContent=(await call('cheatsheet',{mode:mode.value})).content}
  await mode.onchange()
  const download=async format=>{
    const {content}=await call('cheatsheet',{mode:mode.value,format})
    const a=el('a');a.download='sheet.'+format;a.href=URL.createObjectURL(new Blob([content],{type:'text/plain;charset=utf-8'}));a.click()
    setTimeout(()=>URL.revokeObjectURL(a.href),3000)
  }
  modal(t('小抄预览','Sheet preview'),mode,pre,row(btn('Markdown',()=>download('md')),btn('HTML',()=>download('html')),btn(t('打印','Print'),()=>{$('#print').textContent=pre.textContent;dialog.close();window.print()},'primary')))
}
load().catch(e=>toast(e.message))