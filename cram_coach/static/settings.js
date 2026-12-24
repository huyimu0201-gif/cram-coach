import {api, box, btn, dialog, el, input, modal, select, t, text, toast} from './ui.js'
import {job} from './models.js'

const labels = {
  offline:t('离线桥接','Offline bridge'), doubao:t('豆包 CLI','Doubao CLI'),
  claude:'Claude Code', codex:'Codex', agy:'Antigravity (agy)', cli:t('自定义 CLI','Custom CLI'),
  openai:t('兼容 API','Compatible API'), local:t('本机 Ollama','Local Ollama')
}
const terminal = {
  doubao:['https://www.npmjs.com/package/@bytedance/doubao-cli',
    'npm install -g @bytedance/doubao-cli','doubao auth login','doubao auth status --verify'],
  claude:['https://code.claude.com/docs/en/setup',
    'winget install Anthropic.ClaudeCode','claude auth login','claude auth status'],
  codex:['https://developers.openai.com/codex/cli/',
    'npm install -g @openai/codex','codex login','codex login status'],
  agy:['https://antigravity.google/docs/getting-started/',
    'irm https://antigravity.google/cli/install.ps1 -OutFile install.ps1',
    '.\\install.ps1','agy login\nagy --help'],
  cli:[null,null,'[cli]\ncommand = "my-trusted-model"\nargs = []\ninput_mode = "stdin"\nstrip_ansi = true\nenv_passthrough = []\ntimeout = 180',null]
}
const services = {
  openai:['OpenAI','https://platform.openai.com/api-keys','https://api.openai.com/v1'],
  deepseek:['DeepSeek','https://api-docs.deepseek.com/','https://api.deepseek.com'],
  gemini:['Gemini','https://ai.google.dev/gemini-api/docs/openai','https://generativelanguage.googleapis.com/v1beta/openai/'],
  gateway:[t('自定义中转站','Custom gateway'),null,'']
}
const group = id => id in terminal ? 'terminal' : id
const note = s => text(s,'hub-note')
const label = (title,control) => el('label','hub-field',title,control)
const pair = (...items) => box('hub-pair',...items)
const bar = (...items) => box('hub-bar',...items)
const headline = s => el('h3','hub-title',s)
const security = id => ['doubao','cli'].includes(id)
  ? el('span','hub-level limited',t('仅目录隔离','Directory only'))
  : el('span','hub-level',t('只读沙箱','Read-only sandbox'))

function link(url,title){
  const a=el('a','hub-link',title+' ↗')
  a.href=url
  a.target='_blank'
  a.rel='noopener noreferrer'
  return a
}
function step(title,command){
  const line=el('li','',el('span','',title))
  if(command){
    const copy=btn(t('复制','Copy'),async()=>{
      await navigator.clipboard.writeText(command)
      toast(t('已复制','Copied'))
    },'hub-copy')
    copy.title=t('复制','Copy')+' · '+title
    line.append(box('hub-command',el('code','',command),copy))
  }
  return line
}
function diagnostic(){
  const list=box('hub-report')
  list.setAttribute('role','status')
  const check=btn(t('一键诊断','Run diagnostics'),async()=>{
    list.replaceChildren(note(t('正在核对终端参数与豆包登录状态…','Checking CLI flags and Doubao sign-in…')))
    const report=await job('doctor')
    if(!report){
      list.replaceChildren(note(t('诊断未完成，可重试。','Diagnostics did not finish. Try again.')))
      return
    }
    list.replaceChildren(...Object.entries(report).map(([id,info])=>{
      const state=!info.available ? t('不可用','Unavailable') :
        id==='doubao' ? (info.verified?t('登录已验证','Verified'):t('请检查登录','Check login')) :
        t('参数可用','Flags verified')
      const item=bar(el('b','',labels[id]),security(id),el('span',info.available?'ready':'',state))
      item.title=info.flags.join(' ')
      return item
    }))
  },'hub-check')
  return box('hub-health',bar(box('',headline(t('终端状态','CLI status')),
    note(t('检测四个 CLI 和豆包登录状态，不发送课件。','Check four CLIs and Doubao sign-in. No course data is sent.'))),check),list)
}

function guide(fields,apply){
  const tabs=box('hub-tabs'), content=box('hub-guide-body')
  const groups={terminal:t('终端 CLI','CLI'),openai:'API Key',local:'Ollama',offline:t('离线','Offline')}
  const cliPicker=select(Object.fromEntries(Object.keys(terminal).map(id=>[id,labels[id]])),
    fields.core.value in terminal?fields.core.value:'doubao')
  const apiPicker=select(Object.fromEntries(Object.entries(services).map(([id,s])=>[id,s[0]])),
    Object.keys(services).find(id=>services[id][2]===fields.base_url.value)||'gateway')
  cliPicker.setAttribute('aria-label',t('终端向导','CLI guide'))
  apiPicker.setAttribute('aria-label',t('API 服务商','API provider'))
  function show(key){
    for(const b of tabs.children)b.setAttribute('aria-pressed',String(b.dataset.key===key))
    const steps=el('ol','hub-steps')
    const top=bar()
    let route=key,url,base,description
    if(key==='terminal'){
      route=cliPicker.value
      const [site,install,login,verify]=terminal[route]
      url=site
      top.append(cliPicker,security(route))
      if(route==='cli'){
        steps.append(step(t('按厂商说明安装并登录可信的命令行工具。','Install a trusted CLI and sign in.')),
          step(t('在数据目录的 config.toml 添加以下内容，替换命令名。','Add this to config.toml in the data folder and change the command name.'),login),
          step(t('选择自定义 CLI，保存并测试。','Select Custom CLI, then save and test.')))
      }else{
        if(route!=='agy')steps.classList.add('short')
        steps.append(step(route==='agy'?t('下载脚本','Download script'):t('安装','Install'),install),
          step(route==='agy'?t('检查脚本后运行','Review the script before running'):t('登录','Sign in'),login),
          step(route==='agy'?t('登录并验证','Sign in and verify'):t('验证','Verify'),verify))
      }
      description=t('Windows 示例。终端工具可能联网，工作目录只读不限制其他目录。','Windows examples. CLIs may go online. A read-only working folder does not restrict access elsewhere.')
    }else if(key==='openai'){
      const [,site,endpoint]=services[apiPicker.value]
      url=site
      base=endpoint
      top.append(apiPicker)
      steps.append(step(t('在可信服务商处创建 API Key。','Create an API key with a trusted provider.')),
        step(endpoint?t('填写服务地址','Use this base URL'):t('输入中转站的 HTTPS 地址。','Enter the HTTPS base URL for your gateway.'),endpoint),
        step(t('填写模型名和密钥，保存并测试。','Enter the model name and key, then save and test.')))
      description=t('自动追加 /chat/completions。核心与轻量任务共用 API 地址和密钥。','The client adds /chat/completions. Both tasks share one API URL and key.')
    }else if(key==='local'){
      url='https://ollama.com/download'
      top.append(headline(t('本机运行','Run locally')))
      steps.append(step(t('下载并启动 Ollama 客户端。','Download and launch Ollama.')),
        step(t('拉取示例模型','Pull a sample model'),'ollama pull qwen3:4b'),
        step(t('确认已安装的模型名','Check the installed model name'),'ollama list'))
      description=t('默认连接本机 11434 端口，选择已下载的模型。','Uses port 11434 on this device by default. Choose a downloaded model.')
    }else{
      top.append(headline(t('无需账号与密钥','No account or key needed')))
      steps.append(step(t('选择离线桥接并保存。','Choose Offline bridge and save.')),
        step(t('在精讲或刷题页复制带原文的提示词。','Copy the prompt and source excerpts in Learn or Practice.')),
        step(t('检查内容后再决定是否发给外部模型。','Review the content before sharing it with any model.')))
      description=t('材料保留在本机。你可以随时阅读原页、练习和记笔记。','Your notes and materials stay local. Read, practise and take notes at any time.')
    }
    if(url)top.append(link(url,t('官网','Official site')))
    const choose=btn(t('用于核心任务','Use for core tasks'),()=>apply(route,base),'hub-apply')
    content.replaceChildren(top,steps,note(description),choose)
  }
  for(const [key,name] of Object.entries(groups)){
    const b=btn(name,()=>show(key))
    b.dataset.key=key
    tabs.append(b)
  }
  cliPicker.onchange=()=>show('terminal')
  apiPicker.onchange=()=>show('openai')
  show(fields.core.value==='offline'?'terminal':group(fields.core.value))
  return box('hub-guide',box('',headline(t('三步接入','Connect in three steps')),
    note(t('已有账号选终端，有密钥选 API。资料留在本机可用 Ollama 或离线桥接。',
      'Use a CLI with your account or an API with your key. Choose Ollama or offline to keep materials local.'))),tabs,content)
}

export async function settings(){
  let cfg=await api('settings')
  const fields={}
  for(const id of ['core','light','core_model','light_model','base_url','local_url','timeout','context_limit']){
    fields[id]=['core','light'].includes(id)?select(labels,cfg[id]):
      input(cfg[id],'',['timeout','context_limit'].includes(id)?'number':'text')
  }
  for(const [id,limit] of Object.entries({timeout:900,context_limit:200000})){
    Object.assign(fields[id],{min:1,max:limit,required:true,step:1})
  }
  const key=input('','','password')
  key.autocomplete='new-password'
  key.spellcheck=false
  key.maxLength=4096
  const forget=input('','','checkbox')
  const clear=el('label','hub-clear',forget,t('删除本地密钥','Delete local key'))
  const result=note('')
  result.setAttribute('role','status')
  const advanced=el('details','hub-endpoints',
    el('summary','',t('服务地址与超时','Endpoints & timeout')),
    box('hub-config',label(t('兼容 API 地址','API base URL'),fields.base_url),
      label('API Key',key),clear,
      note(t('密钥写入本机配置文件，绑定保存时的地址。文件仅限当前用户访问，内容未加密。','Keys are bound to the saved URL in a private, unencrypted local file.')),
      label(t('本地 API 地址','Local API URL'),fields.local_url),
      pair(label(t('超时秒数','Timeout (s)'),fields.timeout),label(t('精讲正文字符上限','Lesson character limit'),fields.context_limit))))
  function refreshKey(){
    const saved=cfg.has_api_key && fields.base_url.value===cfg.base_url
    key.placeholder=saved?t('已配置 · 留空保留','Configured · blank to keep'):t('请输入密钥','Enter key')
    clear.hidden=!cfg.has_api_key
    key.disabled=forget.checked
  }
  function clearTyped(){
    key.value=''
    forget.checked=false
    refreshKey()
  }
  fields.base_url.oninput=clearTyped
  forget.onchange=()=>{key.value='';refreshKey()}
  refreshKey()
  async function save(){
    const values={}
    for(const [name,node] of Object.entries(fields)){
      if(!node.checkValidity()){
        advanced.open=true
        node.reportValidity()
        throw Error(t('请检查设置范围。','Check the allowed range.'))
      }
      values[name]=node.type==='number'?node.valueAsNumber:node.value.trim()
    }
    const api_key=forget.checked?'':key.value||undefined
    key.value=''
    cfg=await api('save',{values,api_key})
    for(const [name,node] of Object.entries(fields))node.value=cfg[name]
    clearTyped()
    document.dispatchEvent(new Event('settings-saved'))
  }
  function route(id,title,description){
    const model=fields[id+'_model']
    const badge=box('hub-route-level')
    function update(){
      const value=fields[id].value
      badge.replaceChildren(...(value in terminal?[security(value)]:[]))
      model.disabled=value==='offline'
      model.placeholder=value==='local'?'qwen3:4b':value==='openai'?t('填写模型名','Model ID'):t('默认模型','Default model')
    }
    fields[id].onchange=()=>{
      fields[id+'_model'].value=''
      if(['openai','local'].includes(fields[id].value))advanced.open=true
      update()
    }
    update()
    const state=note('')
    state.setAttribute('role','status')
    const test=btn(t('保存并测试','Save & test'),async()=>{
      await save()
      state.textContent=t('正在测试…','Testing…')
      const output=await job(id==='core'?'test':'test_light')
      state.textContent=!output?t('测试未完成','Test incomplete'):output.warning ||
        (output.provider==='offline'?t('离线模式，未连接外部服务。','Offline. No external connection.'):t('已收到模型回复','Model responded')+' · '+labels[output.provider])
    },'hub-test')
    return box('hub-route',bar(headline(title),badge,test),note(description),
      pair(label(t('服务','Provider'),fields[id]),label(id==='core'?t('核心模型','Core model'):t('轻量模型','Light model'),model)),state)
  }
  function apply(id,base){
    fields.core.value=id
    fields.core.onchange()
    if(id==='openai'){
      fields.base_url.value=base
      clearTyped()
    }
    if(id==='local')fields.core_model.value='qwen3:4b'
    result.textContent=t('核心任务已选择','Selected for core')+' '+labels[id]+t('，保存后生效。','. Save to apply.')
    const target=id==='openai'&&!base?fields.base_url:id==='openai'?fields.core_model:fields.core
    target.focus({preventScroll:true})
    target.scrollIntoView({block:'center'})
  }
  advanced.open=['core','light'].some(id=>['openai','local'].includes(fields[id].value))
  const body=box('hub-body',diagnostic(),guide(fields,apply),
    route('core',t('核心任务','Core tasks'),t('精讲、追问、归并考点和生成练习','Lessons, follow-ups, topic merging and exercises')),
    route('light',t('轻量任务','Light tasks'),t('诊断题与采分点拆解','Diagnostics and marking rubrics')),
    advanced)
  const done=btn(t('保存','Save'),async()=>{
    await save()
    dialog.close()
    toast(t('模型设置已保存','Settings saved'))
  },'primary')
  result.textContent=t('仅在主动请求时发送学习资料。','Course data is sent only on request.')
  modal(t('模型与终端','Models & CLI'),body,box('hub-footer',result,done))
  dialog.className='providers drawer'
  dialog.addEventListener('close',()=>{key.value=''},{once:true})
}
