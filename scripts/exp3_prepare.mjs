import fs from 'node:fs'
import path from 'node:path'
import {parse} from 'csv-parse/sync'
import {check, digest, readCorpus, readExclusions, verifyHoldout, decode, wavInput} from '../server/src/experiments/corpus.ts'

const [root, pilot, target] = process.argv.slice(2)
const {data,csvHash}=readCorpus(root,'onevoice','synthetic')
check(data.length===1200 && csvHash==='07b8d8d87ed278806072a94aca77894f6a221f82ac80d48c8a3aef8c966524e2','Unpinned metadata')
const exclude=readExclusions([pilot])
check(exclude.size===8 && data.slice().sort((a,b)=>digest('1203'+a.id).localeCompare(digest('1203'+b.id))).slice(0,8).every(x=>exclude.has(x.id)),'Pilot mismatch')
const rows=parse(fs.readFileSync(path.join(root,'metadata.csv')),{columns:true,bom:true,trim:true,skip_empty_lines:true})
const cat=new Map(rows.map(r=>['OV-'+digest(r.file_name.replace(/^\.\//,'')).slice(0,16),r.primary_cat]))
check(new Set(cat.values()).size===240 && data.every(x=>cat.get(x.id)),'Invalid scenario IDs')
const blocked=new Set([...exclude].map(id=>cat.get(id)))
const selected=[]
for(const x of data.sort((a,b)=>digest('exp3-v1/'+a.id).localeCompare(digest('exp3-v1/'+b.id)))){
  if(blocked.has(cat.get(x.id))) continue
  blocked.add(cat.get(x.id))
  selected.push(x)
  if(selected.length===120)break
}
check(selected.length===120,'Insufficient scenarios')
const evidence=verifyHoldout(data,selected,exclude)
check(evidence.selectionHash==="4c915641b7b9d3d4b780f66371c24f77db2d18bd9edee1b73ba838b687220f50","Changed selection")
const calls=selected.map(x=>{
  const pcm=decode(wavInput(x))
  fs.writeFileSync(path.join(target,x.id+'.pcm'),pcm,{mode:0o600})
  return {id:x.id,pcm:digest(pcm),truth:x.truth}
})
const lock={csvHash,...evidence,calls,scenarioOverlap:0,policy:'p2-v1',role:'contrast',seed:'exp3-v1',threshold:1,bootstrap:10000}
fs.writeFileSync(path.join(target,'plan.json'),JSON.stringify(lock))
console.log('[EXP3] locked 120 unique primary_cat, excluded 8 pilot IDs and scenarios, PCM checked',evidence.selectionHash)
