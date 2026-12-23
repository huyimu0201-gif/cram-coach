export const $=s=>document.querySelector(s)
export const lang=localStorage.lang||'zh'
export const t=(zh,en)=>lang==='zh'?zh:en
export function el(tag,cls='',...children){
  const node=document.createElement(tag)
  if(cls) node.className=cls
  node.append(...children)
  return node
}
export const box=(cls,...nodes)=>el('div',cls,...nodes)
export const text=(s,cls='')=>el('p',cls,String(s??''))
export const row=(...items)=>box('row',...items)
export const stack=(...items)=>box('stack',...items)
export const dialog=$('dialog')
let timer
export function toast(s){
  const n=$('aside')
  ;(dialog.open?dialog:document.body).append(n)
  n.textContent=s;n.hidden=false
  clearTimeout(timer);timer=setTimeout(()=>n.hidden=true,3500)
}
export function btn(title,action,cls=''){
  const b=el('button',cls,title)
  b.onclick=async()=>{
    b.disabled=true
    try{await action()}catch(e){toast(e.message)}finally{b.disabled=false}
  }
  return b
}
export function modal(title,...items){
  const n=$('aside')
  if(n)document.body.append(n)
  dialog.replaceChildren(stack(box('bar',el('h2','',title),btn('✕',()=>dialog.close(),'link')),...items))
  if(!dialog.open)dialog.showModal()
}
export function input(value='',placeholder='',type='text'){
  const i=el(type==='area'?'textarea':'input')
  if(type!=='area')i.type=type
  i.value=value||'';i.placeholder=placeholder
  return i
}
export function select(items,value){
  const s=el('select')
  for(const [k,v] of Object.entries(items))s.add(new Option(v,k,false,k===value))
  return s
}
export function code(s){
  const node=stack()
  s.split('```').forEach((p,i)=>{if(p.trim())node.append(el(i%2?'pre':'div','note',p.trim()))})
  return node
}
export async function api(action,params={}){
  const response=await fetch('/api',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,lang,...params})})
  if(response.headers.get('Content-Type').startsWith('image/'))return await response.blob()
  const out=await response.json()
  if(!response.ok)throw Error(out.error||t('请求失败','Request failed'))
  return out
}
export function number(v,suffix=''){
  const n=el('b','num',v+suffix)
  if(typeof v==='number'&&!matchMedia('(prefers-reduced-motion:reduce)').matches){
    const start=performance.now()
    function tick(now){
      const x=Math.min(1,Math.max(0,(now-start)/340))
      n.textContent=Math.round(v*(1-(1-x)**3))+suffix
      if(x<1)requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  }
  return n
}