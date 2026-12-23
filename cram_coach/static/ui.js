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
  const hide=()=>{clearTimeout(timer);n.hidden=true}
  const resume=()=>{clearTimeout(timer);timer=setTimeout(hide,3800)}
  n.replaceChildren(text(s),btn('✕',hide,'dismiss'))
  n.hidden=false
  n.onpointerenter=n.onfocusin=()=>clearTimeout(timer)
  n.onpointerleave=n.onfocusout=resume
  resume()
}
dialog.addEventListener('close',()=>{
  const notice=dialog.querySelector('aside')
  if(notice){notice.hidden=true;document.body.append(notice)}
})
export function btn(title,action,cls=''){
  const b=el('button',cls,title)
  b.onclick=async()=>{
    b.disabled=true
    try{await action()}catch(e){toast(e.message)}finally{b.disabled=false}
  }
  return b
}
export function modal(title,...items){
  dialog.className=''
  dialog.setAttribute('aria-label',title)
  const n=$('aside')
  if(n){n.hidden=true;document.body.append(n)}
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
const previous=new Map()
export function number(value,suffix='',key){
  const node=el('b','num')
  const before=previous.get(key)
  if(key)previous.set(key,value)
  const animate=typeof before==='number'&&typeof value==='number'&&before!==value&&!matchMedia('(prefers-reduced-motion:reduce)').matches
  const old=String(before),now=String(value)
  node.setAttribute('aria-label',now+suffix)
  for(const [i,digit] of [...now].entries()){
    const current=el('span','digit',digit)
    const slot=el('span','slot',current)
    const last=old[old.length-now.length+i]
    if(animate&&digit!==last){
      const delta=value>before?1:-1
      const slide=(item,a,b)=>item.animate([{transform:'translateY('+a+'%)'},{transform:'translateY('+b+'%)'}],{duration:310,easing:'cubic-bezier(.22,.7,.2,1)',fill:'both'})
      slide(current,delta*100,0)
      if(last){
        const prior=el('span','digit',last)
        slot.append(prior)
        slide(prior,0,-delta*100).onfinish=()=>prior.remove()
      }
    }
    node.append(slot)
  }
  if(suffix)node.append(el('span','unit',suffix))
  return node
}
