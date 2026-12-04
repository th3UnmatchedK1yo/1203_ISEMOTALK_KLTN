import { requestJson } from '@/lib/api'
export interface AuthUser { id:number; username:string; displayName:string; role:'admin'|'qa_reviewer' }
function validateUser(v:{user:AuthUser}):AuthUser {
 const u=v.user
 if(!u||!Number.isSafeInteger(u.id)||typeof u.username!=='string'||typeof u.displayName!=='string'||!['admin','qa_reviewer'].includes(u.role))throw new Error('Phản hồi xác thực không hợp lệ.')
 return u
}
export async function getSession(signal?:AbortSignal){return validateUser(await requestJson<{user:AuthUser}>('/api/auth/me',{signal}))}
export async function loginSession(username:string,password:string){return validateUser(await requestJson<{user:AuthUser}>('/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username,password})}))}
export async function logoutSession(){await requestJson<void>('/api/auth/logout',{method:'POST'},true)}
