import { randomBytes, createHash, scryptSync, timingSafeEqual } from 'node:crypto'
import type { Express, Request, Response, NextFunction } from 'express'
import type { DB } from './db'
import type { Config } from './config'

export interface AuthUser { id:number; username:string; displayName:string; role:'admin'|'qa_reviewer' }
type UserRow=AuthUser & {password_hash:string;display_name:string}
const TTL=8*60*60*1000
const COOKIE='isemo_session'
const hashToken=(token:string)=>createHash('sha256').update(token).digest('hex')
export function hashPassword(password:string,salt=randomBytes(16).toString('hex')):string {
  return `${salt}:${scryptSync(password,Buffer.from(salt,'hex'),64).toString('hex')}`
}
export function verifyPassword(password:string,stored:string):boolean {
  if(!/^[a-f0-9]{32}:[a-f0-9]{128}$/.test(stored)||Buffer.byteLength(password)>512)return false
  const [salt,hash]=stored.split(':');return timingSafeEqual(Buffer.from(hash,'hex'),Buffer.from(hashPassword(password,salt).split(':')[1],'hex'))
}
function publicUser(row:UserRow):AuthUser{return {id:row.id,username:row.username,displayName:row.display_name,role:row.role}}
function readCookie(req:Request):string|null {
  const values=(req.headers.cookie??'').split(';').map(s=>s.trim()).filter(s=>s.startsWith(COOKIE+'='))
  const token=values.length===1?values[0].slice(COOKIE.length+1):''
  return /^[a-f0-9]{64}$/.test(token)?token:null
}
export function initializeAuth(db:DB,config:Config):void {
  if(config.authDisabled){if(process.env.NODE_ENV==='production')throw new Error('Auth cannot be disabled in production');return}
  const existing=db.prepare('SELECT username,role FROM users').all() as Array<{username:string;role:string}>
  if(existing.length){
    if(!existing.some(u=>u.username==='admin'&&u.role==='admin')||!existing.some(u=>u.username==='qa_reviewer'&&u.role==='qa_reviewer'))throw new Error('Existing auth database is incomplete; operator must repair explicitly.')
    return
  }
  const users=[['admin',process.env.ISEMO_ADMIN_PASSWORD,'Administrator'],['qa_reviewer',process.env.ISEMO_QA_PASSWORD,'QA Reviewer']] as const
  // No known defaults: require strong initial credentials even in development.
  if(users.some(([,p])=>!p||p.length<12||Buffer.byteLength(p)>512)||users[0][1]===users[1][1])throw new Error('Set distinct ISEMO_ADMIN_PASSWORD and ISEMO_QA_PASSWORD (12+ characters) before first start.')
  db.transaction(()=>{for(const [name,p,display] of users)db.prepare('INSERT INTO users(username,password_hash,display_name,role,created_at) VALUES(?,?,?,?,?)').run(name,hashPassword(p!),display,name,new Date().toISOString())})()
}
export function sameOriginWrite(origin:string|undefined,host:string|undefined,secure:boolean,devOrigins:string[],publicOrigin?:string):boolean {
  if(!origin||!host)return false
  if(secure&&publicOrigin)return origin===publicOrigin&&host===new URL(publicOrigin).host
  try{const u=new URL(origin);if(u.origin!==origin||u.username||u.password)return false;return (u.host===host&&u.protocol===(secure?'https:':'http:'))||(!secure&&devOrigins.includes(u.origin))}catch{return false}
}
export function installAuth(app:Express,db:DB,config:Config):void {
  initializeAuth(db,config)
  const disabled=config.authDisabled===true,secure=process.env.NODE_ENV==='production'
  if(secure&&!config.publicOrigin)throw new Error('Production requires ISEMO_PUBLIC_ORIGIN (HTTPS)')
  const opts={httpOnly:true,sameSite:'lax' as const,secure,path:'/'}
  const dummy=disabled?'':hashPassword(randomBytes(32).toString('hex'))
  let attempts=0,windowStart=Date.now()
  const devOrigins=['http://127.0.0.1:5173','http://localhost:5173','http://127.0.0.1:5174','http://localhost:5174']
  const lookup=(req:Request):AuthUser|null=>{const token=readCookie(req);if(!token)return null;const row=db.prepare('SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires_at>?').get(hashToken(token),new Date().toISOString()) as UserRow|undefined;return row?publicUser(row):null}
  app.use('/api',(req:Request,res:Response,next:NextFunction)=>{res.setHeader('Cache-Control','no-store');if(disabled)return next();if(req.get('sec-fetch-site')==='cross-site'){res.status(403).json({error:'Cross-site request denied.'});return}if(!['GET','HEAD','OPTIONS'].includes(req.method)&&((secure&&!req.secure)||!sameOriginWrite(req.get('origin'),req.get('host'),secure,devOrigins,config.publicOrigin))){res.status(403).json({error:'Origin không hợp lệ.'});return}next()})
  app.post('/api/auth/login',(req,res)=>{
    if(disabled){res.status(503).json({error:'Auth test mode'});return}
    const now=Date.now();if(now-windowStart>=60000){windowStart=now;attempts=0}if(++attempts>12){res.setHeader('Retry-After','60');res.status(429).json({error:'Quá nhiều yêu cầu đăng nhập.'});return}
    const username=req.body?.username,password=req.body?.password
    if(typeof username!=='string'||username.length>120||typeof password!=='string'||Buffer.byteLength(password)>512){res.status(400).json({error:'Thông tin đăng nhập không hợp lệ.'});return}
    const row=db.prepare('SELECT * FROM users WHERE username=?').get(username) as UserRow|undefined
    const ok=verifyPassword(password,row?.password_hash??dummy)
    if(!row||!ok){res.status(401).json({error:'Tên đăng nhập hoặc mật khẩu không đúng.'});return}
    const token=randomBytes(32).toString('hex'),old=readCookie(req)
    db.transaction(()=>{db.prepare('DELETE FROM sessions WHERE expires_at<=?').run(new Date(now).toISOString());if(old)db.prepare('DELETE FROM sessions WHERE token_hash=?').run(hashToken(old));db.prepare('INSERT INTO sessions(token_hash,user_id,expires_at,created_at) VALUES(?,?,?,?)').run(hashToken(token),row.id,new Date(now+TTL).toISOString(),new Date(now).toISOString())})()
    res.cookie(COOKIE,token,{...opts,maxAge:TTL}).json({user:publicUser(row)})
  })
  app.get('/api/health',(_req,res)=>res.json({status:'ok',service:'isemotalk'}))
  app.use('/api',(req:Request,res:Response,next:NextFunction)=>{if(disabled)return next();const user=lookup(req);if(!user){res.status(401).json({error:'Vui lòng đăng nhập.',code:'unauthenticated'});return}res.locals.authUser=user;next()})
  app.get('/api/auth/me',(_req,res)=>{if(disabled){res.status(503).json({error:'Auth test mode'});return}res.json({user:res.locals.authUser})})
  app.post('/api/auth/logout',(req,res)=>{const token=readCookie(req);if(token)db.prepare('DELETE FROM sessions WHERE token_hash=?').run(hashToken(token));res.clearCookie(COOKIE,opts).status(204).end()})
}
