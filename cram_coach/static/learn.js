import {t,el,box,text,row,stack,btn,input,select,modal,dialog,toast} from './ui.js'
import {tool,icon} from './components.js'
import {job} from './models.js'
import {markdown} from './markdown.js'

const sections={
  intuition:t('直观理解','Intuition'),definition:t('核心定义与规则','Definition & rules'),
  reasoning:t('逻辑拆解','Reasoning'),example:t('典型例题','Worked example'),
  mistakes:t('常见误区','Common mistakes'),checks:t('停下来想想','Pause and recall')
}
const levels=t(['未学','模糊待回炉','需巩固','已讲透'],['New','Revisit','Reinforce','Mastered'])
const survey=t(['完全不懂','有点印象','基本掌握'],['Unfamiliar','Some idea','Familiar'])
const muted=s=>text(s,'muted')
const link=(s,fn)=>btn(s,fn,'link')
const bar=(...children)=>box('bar',...children)
const digits=n=>String(n).padStart(2,'0')
const ref=p=>p.filename+' p.'+p.num
const fold=(label,...nodes)=>el('details','learn-fold',el('summary','',label),...nodes)
function stars(n){
  const mark=el('span','learn-stars','★'.repeat(n))
  mark.title=t('考频建议，非考试保证','Estimated exam priority')
  return mark
}
function picker(values,v,label,action){
  const field=select({...values},String(v))
  field.setAttribute('aria-label',label)
  field.onchange=async()=>{
    field.disabled=true
    try{await action(Number(field.value));v=field.value}
    catch(e){field.value=v;toast(e.message)}
    finally{field.disabled=false}
  }
  return field
}
function svg(tag,attrs){
  const node=document.createElementNS('http://www.w3.org/2000/svg',tag)
  for(const [key,v] of Object.entries(attrs))node.setAttribute(key,v)
  return node
}
function orbit(){
  const art=svg('svg',{viewBox:'0 0 290 180',class:'learn-orbit','aria-hidden':true})
  for(let i=0;i<26;i++){
    art.append(svg('ellipse',{cx:146,cy:90,rx:84,ry:35,transform:'rotate('+(i*5-72)+' 146 90)'}))
  }
  art.append(svg('ellipse',{cx:146,cy:90,rx:137,ry:38,transform:'rotate(-18 146 90)'}))
  for(const [cx,cy,r] of [[16,132,4],[276,48,4],[146,90,8]]){
    art.append(svg('circle',{cx,cy,r}))
  }
  return art
}

// Preview complete or still-open JSON strings, never the raw response envelope.
function streamPreview(target,task){
  let raw='',frame=0
  const paint=()=>{
    frame=0
    if(!target.isConnected)return
    if(task==='followup'){target.textContent=raw;return}
    const parts=[]
    for(const match of raw.matchAll(/"(intuition|definition|reasoning|example|mistakes)"\s*:\s*"((?:[^"\\]|\\.)*)/g)){
      const value=match[2].replace(/\\u[\da-f]{0,3}$/i,'')
      try{parts.push(sections[match[1]]+'\n'+JSON.parse('"'+value+'"'))}catch{break}
    }
    target.textContent=parts.join('\n\n')
  }
  return {
    write:delta=>{raw+=delta;if(!frame)frame=requestAnimationFrame(paint)},
    clear:()=>{cancelAnimationFrame(frame);target.replaceChildren()}
  }
}

function microcheck(check,md){
  const area=stack(md(check.question))
  const attempt=input('',t('先写下自己的理解','Recall it in your own words'),'area')
  attempt.setAttribute('aria-label',attempt.placeholder)
  const result=box('learn-hint')
  const reveal=link(t('查看答案','Reveal answer'),()=>{
    result.append(muted(t('参考答案','Reference')),md(check.answer))
    reveal.remove()
  })
  const hint=btn(t('先看提示','Show hint'),()=>{
    result.replaceChildren(muted(t('提示','Hint')),md(check.hint),reveal)
    actions.remove()
  })
  const compare=btn(t('核对回答','Check recall'),()=>{
    const normalize=s=>s.normalize('NFKC').replace(/\([^()]+ p\.\d+\)|[🟡⚠️\s。，,.！!]/gu,'').toLowerCase()
    if(!normalize(attempt.value))return toast(attempt.placeholder)
    if(normalize(attempt.value)===normalize(check.answer)){
      result.replaceChildren(muted(t('与参考答案一致','Matches the reference')),md(check.answer))
      actions.remove()
    }else{
      hint.click()
      result.prepend(muted(t('表述有差异。先试着根据提示补充，再自行核对。','The wording differs. Use the hint and compare your answer.')))
    }
  })
  const actions=row(compare,hint)
  area.append(attempt,actions,result)
  return fold(t('展开微测，先回忆再核对','Recall before checking'),area)
}

function renderCard(card,md){
  const body=box('learn-card')
  Object.keys(sections).forEach((key,i)=>{
    const title=el('h3','learn-section',el('span','',digits(i+1)),sections[key])
    const children=key==='checks'?card.checks.map(q=>microcheck(q,md)):[md(card[key])]
    body.append(el('section','learn-'+key,title,...children))
  })
  return body
}

function editor(data,save){
  const {card,pages}=data
  const body=stack(muted(t('核心定义请附原页引用，如 ','Cite the definition, e.g. ')+
    '('+ref(pages[0])+')'))
  const fields={}
  function field(parent,title,value){
    const node=input(value,'','area')
    node.maxLength=12000
    parent.append(el('label','',title,node))
    return node
  }
  for(const [k,title] of Object.entries(sections)){
    if(k!=='checks')fields[k]=field(body,title,card?.[k]||'')
  }
  const checks=[0,1].map(i=>{
    const check=card?.checks[i]||{}
    const panel=fold(sections.checks+' · '+(i+1)+(i?t('（可选）',' (optional)'):''))
    panel.open=!i||!!check.question
    body.append(panel)
    return {
      question:field(panel,t('微测题','Question'),check.question),
      hint:field(panel,t('提示','Hint'),check.hint),
      answer:field(panel,t('答案','Answer'),check.answer)
    }
  })
  const values=obj=>Object.fromEntries(Object.entries(obj).map(([k,n])=>[k,n.value.trim()]))
  body.classList.add('learn-edit')
  modal(t('编辑精讲卡','Edit lesson'),body,btn(t('保存精讲卡','Save lesson'),async()=>{
    const updated=values(fields)
    updated.checks=checks.map(values).filter((c,i)=>!i||Object.values(c).some(Boolean))
    try{await save(updated);dialog.close()}
    catch{toast(t('请补全六段内容，并核对原页引用。','Complete all sections and verify the citations.'))}
  },'primary'))
}

function sources(data,md,openPage){
  const content=box('learn-sources')
  for(const p of data.pages){
    const source=tool('page',ref(p)+' ↗',()=>openPage(p.id),'link')
    const body=p.body.trim()
    content.append(box('learn-source',bar(source,p.partial?muted(t('节选','Excerpt')):''),
      body?md(body):muted(t('打开原页查看','Open the original page'))))
  }
  return content
}

function chat(data,md,send,course){
  const history=box('learn-history')
  const show=messages=>history.replaceChildren(...messages.map(m=>
    m.role==='user'?text(m.content,'learn-user'):box('learn-reply',md(m.content))))
  show(data.messages)
  const key=JSON.stringify(['followup',course,data.concept.id])
  const field=input(localStorage.getItem(key),t('哪一步还不清楚？','What would you like to clarify?'),'area')
  field.setAttribute('aria-label',t('追问内容','Follow-up message'))
  field.maxLength=12000
  field.oninput=()=>localStorage.setItem(key,field.value)
  const output=box('learn-stream')
  const submit=btn(t('发送追问','Send follow-up'),async()=>{
    const message=field.value
    if(!message.trim())return toast(field.placeholder)
    const next=await send('followup',output,{message})
    if(!next)return
    show(next.messages)
    if(field.value===message&&localStorage.getItem(key)===message){
      field.value=''
      localStorage.removeItem(key)
    }
  },'primary')
  field.onkeydown=e=>{
    if(!e.isComposing&&e.keyCode!==229&&e.key==='Enter'&&(e.ctrlKey||e.metaKey)){
      e.preventDefault();submit.click()
    }
  }
  return box('learn-chat',el('h3','',t('继续追问','Ask a follow-up')),history,output,
    box('composer',field,bar(muted(t('自动附上本节原文与精讲卡','Includes this lesson and source pages')),submit)))
}

function table(headers,cls){
  const body=el('tbody')
  const header=el('tr','',...headers.map(x=>el('th','',x)))
  return [box('learn-table',el('table',cls,el('thead','',header),body)),body]
}
function mapView(nodes,open){
  const graph=box('learn-map')
  const byId=new Map(nodes.map(n=>[n.id,n]))
  const jump=n=>btn(n.title,()=>open(n),'learn-node')
  for(const node of nodes){
    const deps=node.prereqs.map(id=>jump(byId.get(id)))
    graph.append(box('learn-edge',box('learn-deps',...(deps.length?deps:[muted(t('起点','Start'))])),
      icon('arrow'),jump(node)))
  }
  return graph
}
function panorama(data,open,configure,more){
  const {concepts,plan,daily_hours}=data
  const [matrix,rows]=table(t(['章节','考点','考频','掌握度'],['Chapter','Topic','Priority','Mastery']),'learn-matrix')
  for(const n of concepts)rows.append(el('tr','',el('td','',n.chapter),el('td','',link(n.title,()=>open(n))),
    el('td','',stars(n.stars)),el('td','',levels[n.mastery])))
  const timeline=box('learn-time')
  const [calendar,dates]=table(t(['日期','掌握','强化','冲刺'],['Date','Learn','Review','Sprint']),'learn-plan')
  function extend(days){
    for(const day of days){
      dates.append(el('tr','',...[day.date,day.learn,day.reinforce,day.sprint].map(v=>el('td','',String(v)))))
    }
  }
  if(plan.length){
    extend(plan)
    timeline.append(calendar)
    if(data.plan_more)timeline.append(link(t('载入更多日期','More dates'),async function load(){
      const next=await more(dates.rows.length)
      extend(next.plan)
      if(!next.plan_more)timeline.lastChild.remove()
    }))
  }else timeline.append(muted(t('设置未来的考试日期即可分配每日时间。','Set an upcoming exam date to see the daily schedule.')))
  return box('learn-panorama stack',
    bar(el('h1','',t('课程全景','Course overview')),link(t('考试设置','Exam settings'),configure)),
    el('h2','',t('先修关系图','Prerequisite map')),mapView(concepts,open),
    el('h2','',t('考点矩阵','Concept matrix')),matrix,
    bar(el('h2','',t('每日计划','Daily plan')),muted(t('每天 ','Daily ')+daily_hours+t(' 小时 · 单位为分钟',' h · in minutes'))),
    box('learn-phases',el('span','',t('掌握','Learn')+' 50%'),el('span','',t('强化','Review')+' 30%'),el('span','',t('冲刺','Sprint')+' 20%')),
    timeline)
}

export async function learn({main,course,current,overview,call,openPage,practice,wizard,ledger,sheet,refresh}){
  const nodes=overview.concepts
  const byId=new Map(nodes.map(n=>[n.id,n]))
  const key=JSON.stringify(['learn',course])
  const configure=()=>wizard(true)
  const side=box('learn-side'),reader=box('learn-reader')
  const shell=box('learn-shell',side,reader)
  main.replaceChildren(shell)
  let selected=byId.get(Number(localStorage.getItem(key)))||nodes[0]
  let seq=0,weakOnly=false
  const weak=n=>n.mastery===1||n.mastery===2
  const summary=()=>call('panorama').then(data=>panorama(data,n=>open(byId.get(n.id)),configure,offset=>call('panorama',{offset})))
  const panoramaButton=btn(t('课程全景','Course overview'),async()=>{
    const request=++seq,view=await summary()
    if(request!==seq)return
    selected=null
    sidebar()
    reader.replaceChildren(view)
    scrollUp()
  },'learn-panorama-btn')
  panoramaButton.prepend(icon('chart'))
  function scrollUp(){
    if(shell.isConnected)reader.scrollIntoView({block:'start'})
  }
  async function archive(){
    const result=await call('archive')
    modal(t('归档的精讲与笔记','Archived lessons and notes'),...result.concepts.map(n=>
      btn(n.title,async()=>{
        const old=await call('concept',{id:n.id,archived:true})
        const md=s=>markdown(s,old.pages,openPage)
        modal(n.title,muted(n.chapter),...(old.card?[renderCard(old.card,md)]:[]),
          text(old.note,'learn-user'),...old.messages.map(m=>stack(muted(m.role==='user'?t('我','Me'):'AI'),md(m.content))))
      })),...(result.concepts.length?[]:[muted(t('暂无归档内容','No archived lessons'))]))
  }
  function outline(items){
    const list=box('learn-list')
    let chapter,group
    for(const n of items){
      if(chapter!==n.chapter){
        group=fold(n.chapter)
        group.open=true
        list.append(group)
        chapter=n.chapter
      }
      const entry=btn(el('span','',n.title),()=>open(n),'learn-topic')
      entry.prepend(el('span','learn-dot level-'+n.mastery))
      const tags=row(stars(n.stars))
      if(n.has_card){
        const saved=icon('book')
        tags.prepend(saved)
        tags.title=t('已有精讲卡','Saved lesson')
      }
      entry.append(tags)
      entry.title=n.title+' · '+levels[n.mastery]
      entry.setAttribute('aria-current',String(selected===n))
      group.append(entry)
    }
    return list
  }
  function sidebar(){
    const visible=nodes.filter(n=>!weakOnly||weak(n))
    const core=visible.filter(n=>!overview.emergency||n.core)
    const extra=visible.filter(n=>overview.emergency&&!n.core)
    const tree=box('learn-tree',outline(core))
    if(extra.length){
      const more=fold(t('低频扩展','Extensions')+' · '+extra.length,outline(extra))
      more.open=extra.includes(selected)
      tree.append(more)
    }
    if(!visible.length)tree.append(muted(t('没有待回炉的考点。','Nothing due for review.')))
    const filter=link(t('重点复习','Review')+' '+nodes.filter(weak).length,()=>{weakOnly=!weakOnly;sidebar()})
    filter.setAttribute('aria-pressed',String(weakOnly))
    const merge=tool('pin',t('AI 归并考点','Organize with AI'),async()=>{
      const result=await job('merge',course,{})
      if(result?.data&&shell.isConnected)await refresh()
    },'learn-merge')
    panoramaButton.setAttribute('aria-pressed',String(!selected))
    const top=bar(el('h2','',course),panoramaButton)
    const meta=bar(muted((current.exam||t('未设置日期','No exam date'))+' · '+overview.daily_hours+t(' 小时/天',' h/day')),
      link(t('考试设置','Exam settings'),configure))
    const extras=bar(link(t('导入台账','Ledger'),ledger),link(t('小抄','Sheet'),sheet),link(t('归档','Archive'),archive))
    const body=fold(t('考点大纲','Outline')+' · '+nodes.length,
      bar(muted(t('先修优先','Prerequisites first')),filter),tree,merge,extras)
    body.open=!matchMedia('(max-width:800px)').matches||weakOnly
    merge.disabled=!nodes.length
    const previous=side.querySelector('.learn-tree')?.scrollTop||0
    side.replaceChildren(top,meta,body)
    tree.scrollTop=previous
  }
  async function open(n,priority=[],scroll=true){
    const request=++seq,id=n.id,params={id,pages:priority}
    const data=await call('concept',params)
    if(request!==seq)return
    selected=n
    localStorage.setItem(key,String(id))
    sidebar()
    const md=s=>markdown(s,data.pages,openPage)
    const live=box('learn-stream')
    const send=async(task,target,extra={})=>{
      const stream=streamPreview(target,task)
      try{
        const result=await job(task,course,{...params,...extra},stream.write)
        return result?.data
      }finally{stream.clear()}
    }
    const body=box('learn-body')
    const commands=box('learn-actions')
    const source=sources(data,md,openPage)
    const updateCard=card=>{
      data.card=card
      const teach=btn(card?t('重新生成','Regenerate'):t('生成精讲','Generate lesson'),async()=>{
        const result=await send('teach',live)
        if(result)updateCard(result.card)
      },card?'link':'primary')
      const offline=link(t('复制离线提示词','Copy offline prompt'),()=>job('teach',course,{...params,offline:true}))
      const edit=link(t('编辑精讲卡','Edit lesson'),()=>editor(data,async card=>{
        const updated=await call('note',{...params,card})
        updateCard(updated.card)
      }))
      commands.replaceChildren(teach,offline,edit)
      if(card){
        const rethink=btn(t('还是不懂，换个角度重讲','Explain another way'),async()=>{
          const result=await send('rethink',live)
          if(result)updateCard(result.card)
        },'primary')
        commands.prepend(rethink)
        body.replaceChildren(renderCard(card,md),fold(t('核对关联原文','Review sources'),source))
      }else body.replaceChildren(bar(el('h2','',t('关联原文','Source pages')),muted(t('点击页码核对','Select a page to verify'))),source)
    }
    updateCard(data.card)
    const first=data.pages[0]
    const heading=box('learn-heading',
      row(text(t('考点 ','Topic ')+digits(nodes.indexOf(n)+1),'eyebrow'),stars(n.stars)),
      el('h1',/^[\da-z =+×*()÷./-]+$/i.test(n.title)?'learn-equation':'',n.title),
      muted((first.title&&first.title!==n.title?first.title:n.chapter)+' · '+data.pages.length+t(' 页',' pages')),orbit())
    const setLevel=(action,field)=>async value=>{
      await call(action,{id,[field]:value})
      if(reader.isConnected&&seq===request)await refresh()
    }
    const surveyField=picker(survey,n.assessment,t('学情自评','Familiarity'),setLevel('assess','assessment'))
    const top=box('learn-intro',heading,bar(commands,row(muted(t('学情自评','Familiarity')),surveyField)))
    if(overview.emergency)top.prepend(text(t('紧急冲刺精讲 · 优先复习最高星级考点与先修知识','Sprint · Focus on top-priority topics and prerequisites'),'learn-sprint'))
    if(n.prereqs.length)top.append(row(muted(t('先修','Prerequisites')),...n.prereqs.map(p=>link(byId.get(p).title,()=>open(byId.get(p))))))
    if(data.truncated){
      const chosen=new Set(priority)
      const controls=data.pages.map(p=>{
        const check=input('','','checkbox')
        check.checked=chosen.has(p.id)
        check.onchange=()=>check.checked?chosen.add(p.id):chosen.delete(p.id)
        return el('label','learn-check',check,ref(p),p.partial?t('（节选）',' (excerpt)'):'')
      })
      top.append(fold(t('本节关联页较多，已优先抽取核心页 · 勾选补充页','Long section · Prioritize additional pages'),
        ...controls,btn(t('应用优先页','Update selection'),()=>open(n,[...chosen]))))
    }
    const mastery=picker(levels,n.mastery,t('掌握度','Mastery'),setLevel('mastery','mastery'))
    const hasQuestions=data.questions.length>0
    const start=btn(hasQuestions?t('练本节配套题 · 开始练习 →','Start →'):t('生成配套题并练习','Generate practice'),async()=>{
      if(!hasQuestions&&!await job('generate',course,params))return
      if(seq===request&&reader.isConnected)await practice(id)
    },'primary')
    const next=nodes[nodes.indexOf(n)+1]
    const drills=box('learn-drills',bar(row(t('掌握度','Mastery'),mastery),row(start,...(next?[link(t('下一节 →','Next topic →'),()=>open(next))]:[]))))
    const draft=JSON.stringify(['note',course,id])
    const note=input(localStorage.getItem(draft)??data.note,t('用自己的话记下关键一步','Capture a key step in your own words'),'area')
    note.maxLength=30000
    note.setAttribute('aria-label',t('个人笔记','My notes'))
    note.oninput=()=>localStorage.setItem(draft,note.value)
    const save=link(t('保存笔记','Save notes'),async()=>{
      const value=note.value
      await call('note',{id,note:value})
      if(localStorage.getItem(draft)===value)localStorage.removeItem(draft)
      toast(t('笔记已保存','Notes saved'))
    })
    const notes=box('learn-notes',bar(el('h3','',t('个人笔记','My notes')),save),note)
    reader.replaceChildren(top,live,body,drills,chat(data,md,send,course),notes)
    if(scroll)scrollUp()
  }
  if(selected)await open(selected,[],false)
  else{
    sidebar()
    reader.append(muted(t('还没有可用的课件页，请检查导入台账。','No pages available. Check the import ledger.')))
  }
}
