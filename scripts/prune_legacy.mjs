import fs from 'node:fs';import path from 'node:path';
const targets=['src/data/mockData.ts','src/components/ui/emotion.ts','src/pages/CallPreviewPage.tsx'];
const walk=d=>fs.readdirSync(d,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(path.join(d,e.name)):[path.join(d,e.name)]);
const blockers=[];for(const file of walk('src')){if(!/\.[cm]?[jt]sx?$/.test(file)||targets.includes(file.replaceAll('\\','/')))continue;const source=fs.readFileSync(file,'utf8');if(/(?:from\s*|import\s*\(\s*|require\s*\(\s*)['"][^'"]*(?:\/mockData|\/emotion|\/CallPreviewPage)(?:\.[cm]?[jt]sx?)?['"]/.test(source))blockers.push(file)}
if(blockers.length){console.error('Legacy imports remain:',blockers);process.exitCode=1}else{for(const file of targets){if(fs.existsSync(file)){fs.unlinkSync(file);console.log('Removed',file)}}}
