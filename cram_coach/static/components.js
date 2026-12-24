import {t,el,box,text,btn,input,dialog,modal,toast} from './ui.js'

const paths={
  palette:'M12 2a10 10 0 1 0 0 20c4 0 2-4 2-5 0-4 8 0 8-6 0-5-4-9-10-9ZM7 10h1m3-4h1m4 2h1M6 14h1',
  search:'M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0M16 16l6 6',
  add:'M12 4v16M4 12h16',
  model:'M4 7h6m4 0h6M4 17h11m4 0h1M10 4v6M16 14v6',
  moon:'M20 15A9 9 0 0 1 9 4a9 9 0 1 0 11 11Z',
  sun:'M17 12a5 5 0 1 1-10 0 5 5 0 0 1 10 0M12 1v2m0 18v2M1 12h2m18 0h2M4 4l2 2m12 12 2 2M4 20l2-2M18 6l2-2',
  book:'M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14',
  page:'M6 2h8l5 5v15H5V2h1M14 2v6h5M9 12h6m-6 4h4',
  pin:'M6 3h12v18l-6-4-6 4Z',
  date:'M3 5h18v16H3ZM7 2v6m10-6v6M3 10h18M8 15h2m4 0h2',
  chart:'M4 19V9m7 10V4m7 15v-7',
  retry:'M4 10a8 8 0 1 1 2 8M4 4v6h6',
  print:'M6 8V3h12v5M6 17H2V8h20v9h-4M6 14h12v7H6Z',
  arrow:'M4 12h16m-7-7 7 7-7 7',
  check:'M4 12l5 5L20 6',
  focus:'M3 9V3h6m6 0h6v6M3 15v6h6m6 0h6v-6',
  back:'M3 9h6V3m6 0v6h6M3 15h6v6m6 0v-6h6'
}
export function icon(name){
  const ns='http://www.w3.org/2000/svg'
  const svg=document.createElementNS(ns,'svg'),path=document.createElementNS(ns,'path')
  svg.setAttribute('viewBox','0 0 24 24')
  svg.setAttribute('aria-hidden','true')
  svg.classList.add('glyph')
  path.setAttribute('d',paths[name])
  svg.append(path)
  return svg
}
export function tool(name,title,action,cls=''){
  const node=btn(title,action,cls)
  node.prepend(icon(name))
  return node
}
const shortcut=/Mac|iPhone|iPad/.test(navigator.platform)?'⌘':'Ctrl'
export const keycap=key=>el('kbd','',key)
export const searchHint=()=>keycap(shortcut+' K')

export function composer(predict,submit,key){
  const hint=predict?t('不用公式，用一句话描述你的预判。','Predict in words, without formulas.'):t('写出你的答案和关键步骤','Your answer and reasoning')
  const field=input(localStorage.getItem(key)||'',hint,'area')
  field.oninput=()=>localStorage.setItem(key,field.value)
  field.setAttribute('aria-label',hint)
  field.maxLength=12000
  const send=btn(predict?t('提交预判，解锁推导','Unlock reasoning'):t('提交批改','Check answer'),async()=>{
    if(!field.value.trim()||(predict&&/[=＝×÷*/^∑√≈≤≥<>$]/.test(field.value))){
      field.focus()
      return toast(hint)
    }
    await submit(field.value)
    localStorage.removeItem(key)
  },'primary')
  send.append(icon('arrow'))
  field.onkeydown=e=>{
    if(!e.isComposing&&e.keyCode!==229&&e.key==='Enter'&&(e.ctrlKey||e.metaKey)){
      e.preventDefault()
      send.click()
    }
  }
  return box('composer',field,box('bar',keycap(shortcut+' ↵'),send))
}

export function commands({courses,anchors,load,openPage,search}){
  const title=t('快速查找','Quick find')
  const field=input('',t('搜索课程、锚点或讲义…','Find a course, anchor or page…'))
  const list=box('matches')
  list.id='matches'
  list.setAttribute('role','listbox')
  list.setAttribute('aria-label',title)
  for(const [k,v] of Object.entries({role:'combobox','aria-label':title,'aria-expanded':'true','aria-controls':list.id,'aria-autocomplete':'list'}))field.setAttribute(k,v)
  const counter=el('small')
  const hints=box('row',keycap('↑ ↓'),t('选择','Select'),keycap('↵'),t('打开','Open'),keycap('Esc'),t('关闭','Close'))
  modal(title,box('row finder',icon('search'),field),list,box('bar hints',hints,counter))
  dialog.className='palette'
  let items=[],selected=-1,seq=0,pending
  function choose(index,scroll=true){
    if(!items.length)return
    items[selected]?.setAttribute('aria-selected','false')
    selected=(index+items.length)%items.length
    const item=items[selected]
    item.setAttribute('aria-selected','true')
    field.setAttribute('aria-activedescendant',item.id)
    if(scroll)item.scrollIntoView({block:'nearest'})
  }
  function group(title,name,values,draw,action){
    if(!values.length)return
    const section=box('match-group',text(title,'muted'))
    section.setAttribute('role','group')
    section.setAttribute('aria-label',title)
    for(const v of values){
      const index=items.length
      const item=tool(name,draw(v),()=>action(v))
      item.id='match-'+index
      item.tabIndex=-1
      item.setAttribute('role','option')
      item.setAttribute('aria-selected','false')
      item.onpointermove=()=>choose(index,false)
      item.onmousedown=e=>e.preventDefault()
      items.push(item)
      section.append(item)
    }
    list.append(section)
    counter.textContent=items.length
    if(selected<0)choose(0,false)
  }
  field.oninput=()=>{
    const n=++seq,q=field.value.trim().toLowerCase()
    clearTimeout(pending)
    list.replaceChildren()
    items=[];selected=-1;list.scrollTop=0
    field.removeAttribute('aria-activedescendant')
    counter.textContent=''
    const match=x=>x.toLowerCase().includes(q)
    group(t('课程','Courses'),'book',courses.filter(c=>match(c.name)),c=>c.name,c=>{dialog.close();return load(c.name)})
    group(t('锚点','Anchors'),'pin',anchors.filter(a=>match(a.anchor)).slice(0,12),a=>a.anchor+' · p.'+a.num,a=>openPage(a.id,q))
    const empty=()=>list.append(text(t('没有匹配结果','No results'),'empty'))
    if(!q||!courses.length){if(!items.length)empty();return}
    counter.textContent='…'
    pending=setTimeout(async()=>{
      if(!field.isConnected||!dialog.open)return
      try{
        const {results}=await search(q)
        if(n===seq)group(t('讲义','Pages'),'page',results,x=>box('hit',text(x.cite),text(x.excerpt,'muted')),x=>openPage(x.id,q))
      }catch(e){
        if(n!==seq)return
        counter.textContent=items.length
        if(!items.length)empty()
      }
    },140)
  }
  field.onkeydown=e=>{
    if(e.isComposing||e.keyCode===229)return
    const index={ArrowDown:selected+1,ArrowUp:selected-1,Home:0,End:items.length-1}[e.key]
    if(typeof index==='number'){e.preventDefault();choose(index)}
    if(e.key==='Enter'){e.preventDefault();items[selected]?.click()}
  }
  field.oninput()
  field.focus()
}
