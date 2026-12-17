import examples from './examples.js'
import {parseCoQTextWithProvenance} from './extractor/pdfjs-worker.js'
import {evaluateCoQAgainstSpec,getSpecDefinition} from './specs.js'
import {refutasVbn,inverseRefutasVbn,flashPointIndex,inverseFlashPointIndex} from './blending.js'

const $ = id => document.getElementById(id)
const put = (id,text) => $(id).textContent=text
const round = x => Number(x.toFixed(3))
let source, revision=0, report
const digest = async bytes => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),x=>x.toString(16).padStart(2,'0')).join('')

async function extract(bytes){
  const pdf=await import('./pdf.min.mjs')
  pdf.GlobalWorkerOptions.workerSrc='./pdf.worker.min.mjs'
  const task=pdf.getDocument({data:bytes,isEvalSupported:false,disableFontFace:true})
  try{
    const doc=await task.promise
    if(doc.numPages>40) throw Error()
    const lines=[]
    for(let i=1;i<=doc.numPages;i++){
      const page=await doc.getPage(i)
      const {items}=await page.getTextContent()
      let y
      for(const item of items){
        if(!item.str?.trim()) continue
        if(y===undefined || Math.abs(item.transform[5]-y)>3) lines.push('')
        lines[lines.length-1]+=' '+item.str
        y=item.transform[5]
        if(item.hasEOL) y=undefined
      }
    }
    return lines.join('\n')
  }finally{await task.destroy()}
}

function reset(message){
  report=null
  $('export').disabled=true
  document.querySelector('tbody').replaceChildren()
  $('model').hidden=true
  put('summary',message)
  $('summary').className=''
  put('badge','No result')
  put('notes','')
}
async function load(index,file){
  const token=++revision
  source=null
  reset('Reading locally…')
  ;['diesel','bunker'].forEach((id,i)=>$(id).classList.toggle('active',i===index))
  put('source',file?'LOCAL FILE':'SAMPLE DATA')
  put('name',file?.name || ['Atlantic Horizon','Pacific Meridian'][index])
  if(!file){
    $('spec').selectedIndex=index
    $('date').value='2026-12-17'
    $('port').selectedIndex=0
  }else $('date').value=new Date().toISOString().slice(0,10)
  try{
    if(file && (!file.size || file.size>15*1024*1024 || !/\.(txt|pdf)$/i.test(file.name))) throw Error()
    const bytes=file?new Uint8Array(await file.arrayBuffer()):new TextEncoder().encode(examples[index])
    const hash=await digest(bytes)
    const raw=file?.name.toLowerCase().endsWith('.pdf')?await extract(bytes):new TextDecoder().decode(bytes)
    if(token!==revision)return
    if(!raw.trim() || raw.length>500000) throw Error()
    source={raw,hash,index}
    render()
  }catch{
    if(token===revision)reset('Not analysed. Choose a readable text PDF (up to 40 pages) or TXT under 15 MB. Scans and encrypted files are unsupported.')
  }
}
function render(){
  const edition=$('spec').value,date=$('date').value
  const port=edition==='EN_590_2022'?$('port').value:undefined
  $('destination').hidden=!port
  $('slider').value=edition==='ISO_8217_2024'?3:35
  if(!source)return
  reset('Enter a valid check date.')
  if(!date)return
  try{
    const {definition}=getSpecDefinition(edition,{port,date})
    const {properties}=parseCoQTextWithProvenance({rawText:source.raw,fileName:$('name').textContent,
      referenceTempC:definition.referenceTempC,sourcePdfSha256:source.hash})
    const temperature=source.raw.match(/viscosity[^\n]*?(?:@|at)\s*(-?\d+)\s*°?C/i)
    if(!temperature || Number(temperature[1])!==definition.referenceTempC)delete properties.kinematic_viscosity_cst
    const result=evaluateCoQAgainstSpec(properties,{edition,port,date,rawText:source.raw})
    const rows=result.propertyVerdicts.filter(v=>properties[v.property]!==undefined)
    const missing=definition.limits.filter(l=>properties[l.property]===undefined).map(l=>l.label)
    if(edition==='ASTM_D1655' && (properties.smoke_point_mm===undefined ||
       (properties.smoke_point_mm<25 && properties.naphthalenes_vol_pct===undefined)))missing.push('Smoke / naphthalenes rule')
    put('notes',[...result.warnings,...result.tamperFlags.map(f=>f.message),'SHA-256 '+source.hash,source.raw].join('\n\n'))
    if(!rows.length){put('summary','Not analysed. No matching measurements for this specification.');return}
    const failed=rows.filter(v=>v.verdict!=='PASS')
    const issues=failed.map(v=>v.label+' '+round(v.measured)+' '+v.unit+' (limit '+limit(v)+')')
    put('badge',failed.length?failed.length+' flagged':missing.length?'Incomplete':'Review')
    $('badge').className=failed.length?'bad':'warn'
    $('summary').className=failed.length?'bad':''
    put('summary',[result.grade,...issues,missing.length?'Missing or unconfirmed: '+missing.join(', '):'',
      source.index<0?'Check units, methods and parsed values against the original.':''].filter(Boolean).join(' · '))
    for(const v of [...failed,...rows.filter(v=>v.verdict==='PASS')]){
      const tr=document.querySelector('tbody').insertRow()
      for(const val of [v.label,round(v.measured)+' '+v.unit,limit(v)])tr.insertCell().textContent=val
      const badge=document.createElement('b')
      const pass=v.verdict==='PASS', marginal=v.verdict.startsWith('MARGINAL')
      badge.className=pass?'':marginal?'warn':'bad'
      badge.textContent=pass?'Pass':marginal?'Review':'Fail'
      tr.insertCell().append(badge)
    }
    report={source:$('name').textContent,sample:source.index>=0,sha256:source.hash,edition,port,date,grade:result.grade,
      missing,rows,warnings:result.warnings,flags:result.tamperFlags,scope:'Screening only. Verify against original.'}
    $('export').disabled=false
    draw()
  }catch{reset('Not analysed. Check the measurements and selected specification.')}
}
function limit(v){
  return v.min==null?'≤ '+v.max:v.max==null?'≥ '+v.min:v.min+'–'+v.max
}
function draw(){
  const marine=report.edition==='ISO_8217_2024'
  const row=report.rows.find(v=>v.property===(marine?'kinematic_viscosity_cst':'flash_point_c'))
  if(!row || row.measured<=0.2 || row.measured>10000)return
  $('model').hidden=false
  const target=marine?row.max:row.min, unit=marine?' cSt':' °C'
  const encode=marine?refutasVbn:flashPointIndex, decode=marine?inverseRefutasVbn:inverseFlashPointIndex
  const model=p=>decode(encode(row.measured)*(1-p/100)+encode(marine?3:40)*p/100)
  const p=+$('slider').value, value=model(p), ok=marine?value<=target:value>=target
  put('recipe',marine?'Viscosity at 50°C · 3 cSt cutter':'Flash point · 40°C cutter')
  put('fraction',marine?'Cutter by mass':'Cutter by volume')
  put('percent',p+'%')
  document.querySelector('output').textContent=value.toFixed(1)+unit
  put('flag',ok?'Within limit':marine?'Above limit':'Below limit')
  $('flag').className=ok?'':'bad'
  put('caution',(marine?'Refutas':'Wickey–Chittenden')+' estimate for one property. Other limits and compatibility need separate checks.')
  const lo=Math.min(target,model(50),model(0))-1, hi=Math.max(target,model(0),model(50))+1
  const x=i=>39+5.7*i,y=v=>12+112*(hi-v)/(hi-lo)
  const path=Array.from({length:51},(_,i)=>x(i)+','+y(model(i))).join(' ')
  $('plot').innerHTML=`<g font-size="11" fill="#536782">
    ${[0,10,20,30,40,50].map(i=>`<path stroke="#e5ebf5" d="M${x(i)} 6V130"/><text x="${x(i)}" y="149" text-anchor="middle">${i}%</text>`).join('')}
    <polygon points="39,130 ${path} 324,130" fill="#286aff14"/>
    <path d="M38 ${y(target)}H325" stroke="#cd5523" stroke-dasharray="5 4"/>
    <text x="0" y="${y(target)+4}" fill="#ad441a">${target}</text>
    <polyline points="${path}" fill="none" stroke="#215be9" stroke-width="3"/>
    <path d="M${x(p)} ${y(value)}V130" stroke="#215be9"/>
    <circle cx="${x(p)}" cy="${y(value)}" r="6" fill="#215be9" stroke="white" stroke-width="2"/></g>`
  report.simulation={model:$('caution').textContent,cutter:$('recipe').textContent,basis:$('fraction').textContent,percent:p,value,unit}
}
$('slider').oninput=draw
for(const id of ['spec','date','port'])$(id).onchange=render
$('diesel').onclick=()=>load(0)
$('bunker').onclick=()=>load(1)
$('upload').onclick=()=>$('file').click()
$('file').onchange=()=>{if($('file').files.length)load(-1,$('file').files[0]);$('file').value=''}
$('export').onclick=()=>{
  const a=document.createElement('a')
  a.href=URL.createObjectURL(new Blob([JSON.stringify(report,null,2)],{type:'application/json'}))
  a.download='spec-match-'+report.sha256.slice(0,12)+'.json'
  a.click()
  setTimeout(()=>URL.revokeObjectURL(a.href),5000)
}
for(const [button,id,title] of [['watch','film','Spec-Match in action'],['architecture','system','Inside the desk'],['verify','hash','Verify file']]){
  $(button).onclick=()=>{
    for(const panel of ['film','system','hash'])$(panel).hidden=panel!==id
    put('title',title)
    $('popup').showModal()
    if(id==='film')document.querySelector('video').play()
    if(id==='hash'){
      $('expected').value=source?.index===-1?source.hash:''
      $('compare').value=''
      put('outcome','')
    }
  }
}
$('close').onclick=()=>$('popup').close()
$('popup').onclose=()=>document.querySelector('video').pause()
$('check').onclick=async()=>{
  const file=$('compare').files[0],expected=$('expected').value.trim().toLowerCase()
  if(!file || file.size>15*1024*1024 || !/^[\da-f]{64}$/.test(expected))return put('outcome','Select a file up to 15 MB and enter a 64-character SHA-256 digest.')
  const actual=await digest(await file.arrayBuffer())
  if(file===$('compare').files[0] && expected===$('expected').value.trim().toLowerCase())put('outcome',(actual===expected?'Identical bytes':'Different bytes')+' · '+actual)
}
$('compare').onchange=$('expected').oninput=()=>put('outcome','')
load(0)
