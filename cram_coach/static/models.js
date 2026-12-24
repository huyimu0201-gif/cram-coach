import {$,t,el,box,text,row,btn,modal,input,api,dialog,toast} from './ui.js'
import {markdown} from './markdown.js'

let running=false,collapse
const phases=t({
  merge:'归并考点', teach:'生成精讲',rethink:'换个角度讲解',followup:'回答追问',generate:'编写配套题',
  grade:'复核批改',doctor:'诊断终端',test:'测试核心服务',test_light:'测试轻量服务'
},{
  merge:'Mapping topics',teach:'Teaching',rethink:'Rethinking',followup:'Answering',generate:'Writing exercises',
  grade:'Reviewing',doctor:'Checking tools',test:'Testing core',test_light:'Testing light'
})
function watch(key,receive){
  return new Promise((resolve,reject)=>{
    const stream=new EventSource('/events/'+key)
    stream.onmessage=e=>{
      try {
        const msg=JSON.parse(e.data)
        if(msg.delta) receive(msg.delta)
        if(msg.state==='done'||msg.state==='cancelled'){
          stream.close()
          resolve(msg.result||null)
        }
      }catch(err){stream.close();reject(err)}
    }
    stream.onerror=()=>{
      stream.close()
      reject(Error(t('连接已中断','Connection interrupted')))
    }
  })
}
function bridge(v){
  const prompt=input(v.prompt,'','area')
  prompt.readOnly=true
  const pasted=input('',t('粘贴外部回复，仅在此窗口展示','Paste a reply to preview'),'area')
  const preview=box('bridge-preview')
  modal(t('离线桥接','Offline bridge'),
    text(v.warning||t('复制前请检查资料。','Check the material before sharing.'),'heat'),prompt,
    row(btn(t('复制提示词','Copy prompt'),async()=>{await navigator.clipboard.writeText(v.prompt);toast('✓')},'primary')),
    pasted,btn(t('查看回复','Preview'),()=>preview.replaceChildren(markdown('⚠️ '+pasted.value))),preview)
  dialog.className='drawer bridge'
}
export async function job(task,course,params={},onDelta=()=>{}){
  if(running){toast(t('已有任务运行中','A task is in progress'));return null}
  const island=$('#island'), live=$('#live')
  const diagnostic=task==='doctor'||task.startsWith('test')
  const study=['teach','rethink','merge','followup','generate'].includes(task)
  const start=Date.now(),clock=text('0 s','timer')
  let key,stopping=false,fallback=false,bad=false
  const stop=async offline=>{
    fallback=offline
    stopping=true
    if(key)await api('cancel',{job:key})
  }
  const place=()=>{(dialog.open?dialog:island).append(live)}
  running=true
  clearTimeout(collapse)
  island.dataset.state='thinking'
  document.body.classList.add('working')
  place()
  const observer=new MutationObserver(place)
  observer.observe(dialog,{attributes:true,attributeFilter:['open']})
  live.replaceChildren(box('orb'),text(phases[task]||t('正在处理','Working')),clock,
    btn(t('取消','Cancel'),()=>stop(false)),
    ...(!diagnostic&&!params.offline&&task!=='bridge'?[btn(t('转离线桥接','Use offline bridge'),()=>stop(true),'link')]:[]))
  const timer=setInterval(()=>{clock.textContent=Math.floor((Date.now()-start)/1000)+' s'},500)
  async function run(options){
    key=(await api('start',{task,course,...options})).job
    if(stopping)await api('cancel',{job:key})
    return watch(key,part=>{
      if(stopping)return
      island.dataset.state='streaming'
      onDelta(part)
    })
  }
  try{
    let value=await run(params)
    if(!value&&fallback){
      stopping=false
      value=await run({...params,offline:true})
    }
    if(!value){toast(t('已取消','Cancelled'));return null}
    if(value.error)throw Error(value.error)
    if(diagnostic)return value
    if(value.provider==='offline'){
      bad=!!value.warning
      if(params.offline&&!bad){
        try{await navigator.clipboard.writeText(value.prompt);toast(t('提示词已复制','Prompt copied'));return null}
        catch{/* Browser clipboard unavailable. Offer selection and copy. */}
      }
      bridge(value)
      return null
    }
    if(!study)modal(t('助手','Assistant'),markdown(value.text),btn(t('转离线桥接','Offline bridge'),()=>bridge(value)))
    else toast(t('已保存','Saved'))
    return value
  }catch(err){
    bad=true
    if(key)await api('cancel',{job:key}).catch(()=>{})
    toast(err.message)
    return null
  }finally{
    running=false
    observer.disconnect()
    clearInterval(timer)
    live.replaceChildren()
    island.append(live)
    document.body.classList.remove('working')
    island.dataset.state=bad?'error':stopping?'idle':'done'
    collapse=setTimeout(()=>{island.dataset.state='idle'},1450)
  }
}
