import {t, el, box, btn, toast, modal} from './ui.js'

// Only construct known elements. Source text and model replies never become HTML.
const inlineToken = /\\[\\`*$_~|]|`[^`\n]+`|\$\$(?:\\[\s\S]|[^\\$])+\$\$|\$(?:\\[^\n]|[^\\$\n])+\$|\((?:[^()\n]|\([^()\n]*\)){1,512} p\.\d+\)|\*\*[^*\n]+\*\*|~~[^~\n]+~~|\*[^*\n]+\*|🟡|⚠️?/gu
const fence = /^ {0,3}(`{3,}|~{3,})\s*(.*)$/
const heading = /^ {0,3}(#{1,6})\s+(.+)$/
const item = /^(\s*)([-+*]|\d{1,9}[.)])\s+(.+)$/
const quote = /^ {0,3}>\s?/
const delimiter = /^:?-{3,}:?$/

function formula(token){
  const displayMode = token.startsWith('$$')
  const n = displayMode ? 2 : 1
  const node = el('span', displayMode ? 'md-math md-display' : 'md-math')
  try {
    // Render directly into the DOM and keep macro definitions local to this expression.
    window.katex.render(token.slice(n, -n), node, {
      displayMode, trust: false, throwOnError: true, strict: 'ignore',
      maxExpand: 500, maxSize: 20, macros: {}
    })
  } catch {
    node.replaceChildren(el('code','md-raw',token))
    node.title = t('保留公式原文','Original formula')
  }
  return node
}

function codeBlock(language, source){
  const code = el('code','',source)
  const copy = btn(t('复制代码','Copy code'), async()=>{
    try {
      await navigator.clipboard.writeText(source)
      toast(t('已复制代码','Code copied'))
    } catch {
      const range = document.createRange()
      range.selectNodeContents(code)
      const selection = window.getSelection()
      selection.removeAllRanges()
      selection.addRange(range)
      toast(t('已选中代码，请手动复制','Code selected. Copy manually.'))
    }
  },'md-copy')
  copy.type = 'button'
  return box('md-code',
    box('md-code-head',el('span','',language || t('代码','Code')),copy),
    el('pre','',code))
}

function cells(line){
  const row = line.trim().replace(/^\|/,'').replace(/(?<!\\)\|$/,'')
  // An escaped pipe, or one inside inline code or math, belongs to the cell.
  const parts=[]
  let start=0
  for(const m of row.matchAll(/\\.|`[^`]*`|\$\$[^$]*\$\$|\$[^$]*\$|\|/g)){
    if(m[0]!=='|') continue
    parts.push(row.slice(start,m.index).trim())
    start=m.index+1
  }
  parts.push(row.slice(start).trim())
  return parts
}

function tableStart(lines,i){
  if(!lines[i].includes('|') || !lines[i+1]?.includes('|')) return false
  const parts = cells(lines[i+1])
  return parts.every(s=>delimiter.test(s)) && parts.length===cells(lines[i]).length
}

export function markdown(str, pages=[], openPage){
  const root = box('markdown')
  const sources = new Map()
  for(const page of pages){
    const cite='('+page.filename+' p.'+page.num+')'
    if(!sources.has(cite))sources.set(cite,[])
    sources.get(cite).push(page)
  }
  function verify(matches){
    if(matches.length===1)return openPage(matches[0].id)
    modal(t('同名原页 · 选择要核对的版本','Matching sources · Select a version'),
      ...matches.map(p=>btn('#'+p.id+' · '+(p.title||p.filename)+' — '+(p.body||'').slice(0,85),()=>openPage(p.id))))
  }

  function inline(node,value,depth=0){
    let start=0
    for(const m of value.matchAll(inlineToken)){
      if(m.index>start) node.append(value.slice(start,m.index))
      const token=m[0]
      start=m.index+token.length
      if(token.startsWith('\\')) node.append(token.slice(1))
      else if(token.startsWith('`')) node.append(el('code','md-raw',token.slice(1,-1)))
      else if(token.startsWith('$')) node.append(formula(token))
      else if(token.startsWith('(')){
        const matches=sources.get(token)
        if(matches && openPage){
          const link=btn(token,()=>verify(matches),'md-cite')
          link.type='button'
          link.title=t('核对原页','Verify source')
          node.append(link)
        } else {
          const cite=el('span',matches?'md-cite':'md-unverified',token)
          if(!matches) cite.title=t('未找到关联原页','No linked page')
          node.append(cite)
        }
      } else if(token==='🟡' || token.startsWith('⚠')){
        const extra=token==='🟡'
        const mark=el('span',extra?'md-extra':'md-guess',token)
        mark.title=extra?t('资料外补充','Supplement'):t('AI 推断，需核实','Inference, verify independently')
        mark.setAttribute('aria-label',mark.title)
        mark.setAttribute('role','img')
        node.append(mark)
      } else if(depth<3){
        const n=token.startsWith('*') && !token.startsWith('**')?1:2
        const tag=token.startsWith('~')?'del':n===2?'strong':'em'
        node.append(inline(el(tag),token.slice(n,-n),depth+1))
      } else node.append(token)
    }
    if(start<value.length) node.append(value.slice(start))
    return node
  }

  function prose(node,value){
    const arrow = /(?:→|->)\s*(?=[✓✔✅])/u.exec(value)
    if(arrow && value.slice(0,arrow.index).includes('❌')){
      node.append(inline(el('span','md-wrong'),value.slice(0,arrow.index).trimEnd()),
        inline(el('span','md-right'),value.slice(arrow.index)))
    } else {
      if(/^(?:⚠️?\s*)?❌/u.test(value)) node.classList.add('md-wrong')
      if(/^(?:→\s*)?[✓✔✅]/u.test(value)) node.classList.add('md-right')
      inline(node,value)
    }
    return node
  }

  const lines=String(str??'').replace(/\r\n?/g,'\n').split('\n')
  let i=0
  function list(first,depth=0){
    const ordered=/^\d/.test(first[2]), indent=first[1].length
    const node=el(ordered?'ol':'ul')
    if(ordered) node.start=parseInt(first[2],10)
    while(i<lines.length){
      const next=item.exec(lines[i])
      if(!next || next[1].length<indent) break
      if(next[1].length>indent){
        if(depth>=8) break
        node.lastElementChild.append(list(next,depth+1))
      } else {
        if(ordered!==/^\d/.test(next[2])) break
        node.append(prose(el('li'),next[3]))
        i++
      }
    }
    return node
  }

  while(i<lines.length){
    const line=lines[i]
    const block=fence.exec(line), title=heading.exec(line), bullet=item.exec(line)
    if(!line.trim()){i++;continue}
    if(block){
      i++
      const start=i
      while(i<lines.length){
        const marker=lines[i].trim()
        if(marker.startsWith(block[1]) && /^(?:`+|~+)$/.test(marker)) break
        i++
      }
      root.append(codeBlock(block[2],lines.slice(start,i).join('\n')))
      i++
    } else if(title){
      root.append(inline(el('h'+title[1].length),title[2]))
      i++
    } else if(tableStart(lines,i)){
      const head=el('tr'), body=el('tbody')
      const labels=cells(line)
      for(const label of labels) head.append(inline(el('th'),label))
      i+=2
      while(i<lines.length && lines[i].includes('|') && !fence.test(lines[i])){
        const row=el('tr')
        for(const value of cells(lines[i++])) row.append(prose(el('td'),value))
        body.append(row)
      }
      root.append(box('md-table',el('table','',el('thead','',head),body)))
    } else if(bullet){
      root.append(list(bullet))
    } else if(quote.test(line)){
      const node=el('blockquote')
      while(i<lines.length && quote.test(lines[i])) node.append(prose(el('p'),lines[i++].replace(quote,'')))
      root.append(node)
    } else if(/^ {0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)){
      root.append(el('hr'))
      i++
    } else {
      const start=i++
      if((line.match(/(?<!\\)\$\$/g)?.length||0)%2){
        // Join display formulas across lines without interpreting TeX as Markdown.
        let end=i
        while(end<lines.length && !fence.test(lines[end]) && !/(?<!\\)\$\$/.test(lines[end])) end++
        if(end<lines.length && !fence.test(lines[end])) i=end+1
      }
      root.append(prose(el('p'),lines.slice(start,i).join('\n')))
    }
  }
  return root
}
