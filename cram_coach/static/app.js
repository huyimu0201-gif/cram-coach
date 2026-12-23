import {$,lang,t,el,box,text,row,stack,btn,modal,input,select,api,toast,number,dialog,code} from './ui.js'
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
  $('#tools').replaceChildren(
    btn(t('⌕  搜索课程与锚点   Ctrl K','⌕  Search   Ctrl K'),palette),
    btn(t('＋ 导入','＋ Import'),()=>wizard()),
    btn(t('模型设置','Providers'),settings),
    btn(lang==='zh'?'EN':'中文',()=>{localStorage.lang=t('en','zh');location.reload()}),
    btn(document.documentElement.classList.contains('dark')?'☀':'☾',()=>{
      localStorage.theme=document.documentElement.classList.toggle('dark')?'dark':'light';toolbar()
    }))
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
}
function draw(){
  const s=state
  const picker=select(Object.fromEntries(courses.map(x=>[x.name,x.name])),course)
  picker.onchange=()=>load(picker.value).catch(e=>toast(e.message))
  const header=box('bar',row(picker,btn(t('考试设置','Exam settings'),()=>wizard(true),'link')),
    row(text(s.sprint?t('极速冲刺','Sprint'):t('距考试','Exam in'),'muted'),number(s.days??'—',t(' 天',' d')),text(t('平均分','Mean'),'muted'),number(s.score,'%'),btn(t('错题 ','Mistakes ')+s.mistakes,heat),btn(t('小抄 ↗','Sheet ↗'),sheet)))
  const left=el('article'),right=el('article','pad')
  const stages=box('stack',box('bar',el('h2','',t('练习向导','Study guide')),text((s.step||0)+' / 6','eyebrow')))
  const list=box('')
  steps.forEach((name,i)=>{
    const n=i+1,active=n===(s.step||1)
    const details=stack(el('h3','',name))
    const item=box('step '+(active?'active':n<s.step?'done':''),box('circle',n<s.step?'✓':String(n)),details)
    if(active)details.append(...controls(s))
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
  main.replaceChildren(header,box('bar strip',text(s.status),btn(t('导入台账','Import ledger'),ledger,'link')),box('grid',left,right))
  source(left,s)
}
function controls(s){
  const next=title=>row(btn(title,()=>move(),'primary'))
  if(!s.step)return [text(t('先读题，圈出已知条件和求解目标。','Identify what is given and what you need to find.')),next(t('开始练习 →','Start →'))]
  if(s.step===1)return [text(t('先找出已知条件和要求的量，暂时不用套公式。','Find the given facts and the target before choosing a formula.')),next(t('查看关键词 →','Map keywords →'))]
  if(s.step===2)return [row(...s.keywords.map(k=>box('chip',k))),next(t('写下预判 →','Make a prediction →'))]
  if(s.step===3||s.step===4){
    const predict=s.step===3
    const area=input('',predict?t('不用公式，用一句话描述你的预判。','Predict in words, without formulas.'):t('写出你的答案和关键步骤','Your answer and reasoning'),'area')
    return [...s.derivation.map(x=>text(x,'note')),area,row(btn(predict?t('提交预判，解锁推导','Unlock reasoning'):t('提交批改','Check answer'),async()=>{
      if(!area.value.trim())return toast(area.placeholder)
      if(predict&&/[=＝×÷*/^∑√≈≤≥<>$]/.test(area.value))return toast(area.placeholder)
      await move(predict?'submit-intuition':'grade',predict?{intuition:area.value}:{answer:area.value})
    },'primary'))]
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
  left.replaceChildren(box('tabs',...[t('原题','Question'),t('核对原页','Source'),t('锚点表','Anchors')].map((title,i)=>btn(title,()=>{tab=i;source(left,s)},tab===i?'on':''))),content)
  if(tab===2){
    content.append(...info.anchors.map(a=>btn(a.anchor+' · p.'+a.num,()=>openPage(a.id))))
    return
  }
  if(!s.step){
    content.append(text(t('当前课程','CURRENT COURSE'),'eyebrow'),el('h1','',course),text([modes[current.mode],current.weights].filter(Boolean).join(' · '),'muted'),text(t('核心锚点','Key anchors'),'eyebrow'),...info.anchors.slice(0,4).map(a=>text(a.anchor,'note')))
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
  const field=input('',t('搜索课程、锚点或讲义…','Find a course, anchor or page…')),list=stack()
  modal(t('快速查找','Quick find'),field,list)
  let seq=0
  field.oninput=async()=>{
    const n=++seq,q=field.value.trim(),match=x=>x.toLowerCase().includes(q.toLowerCase())
    list.replaceChildren(...courses.filter(c=>match(c.name)).map(c=>btn(c.name,()=>{dialog.close();return load(c.name)})),
      ...(info?.anchors||[]).filter(a=>match(a.anchor)).slice(0,10).map(a=>btn(a.anchor,()=>openPage(a.id,q))))
    if(q&&course){
      try{
        const r=await call('search',{query:q})
        if(n===seq)list.append(...r.results.map(x=>btn(x.cite+' '+x.excerpt,()=>openPage(x.id,q))))
      }catch(e){if(!list.childElementCount&&n===seq)list.append(text(e.message))}
    }
  }
  field.onkeydown=e=>{if(e.key==='Enter')list.querySelector('button')?.click()}
  field.oninput();field.focus()
}
document.addEventListener('keydown',e=>{if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='k'){e.preventDefault();palette()}})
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