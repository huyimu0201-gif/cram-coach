import {t,el,box,text,row,stack,btn,modal,input,select,api,dialog,toast,code} from './ui.js'
export async function settings(){
  const cfg=await api('settings')
  const fields={}
  const names={light:t('轻量任务','Light tasks'),core:t('核心任务','Core tasks'),core_model:t('核心模型','Core model'),light_model:t('轻量模型','Light model'),base_url:'OpenAI API',local_url:t('本地 API','Local API'),timeout:t('超时秒数','Timeout (s)')}
  for(const [k,v] of Object.entries(cfg)){
    fields[k]=['light','core'].includes(k)?select({offline:t('离线桥接','Offline bridge'),openai:'OpenAI compatible',local:'Local HTTP',codex:'Codex',agy:'agy',cli:'Custom CLI'},v):input(v,'',k==='timeout'?'number':'text')
  }
  const save=async()=>{
    const values=Object.fromEntries(Object.entries(fields).map(([k,n])=>[k,n.value]))
    values.timeout=Number(values.timeout)
    await api('save',{values})
  }
  modal(t('模型与终端','Models & CLI'),text(t('仅在点击请求时发送当前练习。请核实服务地址。密钥仅从环境或本机配置读取。','Requests send the current exercise. Verify endpoints. Keys are read from the environment or local config.'),'muted'),
    ...Object.keys(fields).map(k=>el('label','',names[k],fields[k])),
    row(btn(t('保存','Save'),async()=>{await save();dialog.close();toast('✓')},'primary'),btn(t('检测本机 CLI','Detect CLI'),()=>job('doctor')),btn(t('保存并测试核心','Save & test core'),async()=>{await save();await job('test')}),btn(t('保存并测试轻量','Save & test light'),async()=>{await save();await job('test_light')})))
}
export async function job(task,course){
  const {job:key}=await api('start',{task,course})
  const timer=text('0 s'),start=Date.now()
  const cancel=async()=>{await api('cancel',{job:key})}
  const area=stack(row(box('orb'),timer,btn(t('取消','Cancel'),()=>dialog.close())))
  modal(t('助手','Assistant'),area)
  try{
    while(dialog.open&&area.isConnected){
      const out=await api('poll',{job:key})
      timer.textContent=Math.floor((Date.now()-start)/1000)+' s'
      if(out.state==='cancelled')return
      if(out.state!=='done'){await new Promise(r=>setTimeout(r,350));continue}
      const v=out.result
      if(v.error){area.replaceChildren(text(v.error));return}
      if(task==='doctor'){
        area.replaceChildren(...Object.entries(v).map(([k,x])=>text(k+' '+(x.available?'✓':'—')+' '+x.flags.join(' '),'note')),text(t('仅核对参数，登录态请用连接测试确认。','Flags only. Test the connection to check authentication.')))
        return
      }
      if(task.startsWith('test')){
        area.replaceChildren(text(v.warning|| (v.provider==='offline'?t('离线模式，无外部连接','Offline, no external connection'):v.text)))
        return
      }
      const bridge=()=>{
        const prompt=input(v.prompt,'','area')
        prompt.readOnly=true
        const pasted=input('',t('粘贴外部回复，仅在此窗口展示','Paste a reply for this window only'),'area')
        area.replaceChildren(text(v.warning||t('离线桥接 · 复制前请检查资料','Offline bridge · Check before copying'),'heat'),prompt,
          row(btn(t('复制提示词','Copy prompt'),async()=>{await navigator.clipboard.writeText(v.prompt);toast('✓')})),pasted,btn(t('查看回复','Show reply'),()=>area.append(code('⚠️ '+pasted.value))))
      }
      if(v.provider==='offline'&&!v.warning)bridge()
      else area.replaceChildren(text(v.provider,'eyebrow'),code(v.warning||v.text),btn(t('转离线桥接','Use offline bridge'),bridge))
      return
    }
    await cancel()
  }catch(e){area.replaceChildren(text(e.message))}
}