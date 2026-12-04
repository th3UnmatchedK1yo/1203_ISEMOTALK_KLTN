import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { ApiError } from '@/lib/api'
import { getSession, loginSession, logoutSession, type AuthUser } from '@/lib/auth'
interface AuthContextValue {user:AuthUser|null; loading:boolean; error:string|null; login:(u:string,p:string)=>Promise<void>; logout:()=>Promise<void>; refresh:()=>void}
const AuthContext=createContext<AuthContextValue|null>(null)
export function useAuth(){const v=useContext(AuthContext);if(!v)throw new Error('Missing AuthProvider');return v}
export function AuthProvider({children}:{children:ReactNode}){
 const client=useQueryClient();const [user,setUser]=useState<AuthUser|null>(null);const [loading,setLoading]=useState(true);const [error,setError]=useState<string|null>(null);const [generation,setGeneration]=useState(0);const locked=useRef(false)
 useEffect(()=>{const ctrl=new AbortController();setLoading(true);setError(null);getSession(ctrl.signal).then(u=>{if(!ctrl.signal.aborted)setUser(u)}).catch(e=>{if(ctrl.signal.aborted)return;setUser(null);if(!(e instanceof ApiError&&e.status===401))setError('Không kiểm tra được phiên đăng nhập. Kiểm tra API.');}).finally(()=>{if(!ctrl.signal.aborted)setLoading(false)});return()=>ctrl.abort()},[generation])
 useEffect(()=>{const expired=()=>{void client.cancelQueries();client.clear();setUser(null);setError('Phiên đăng nhập đã hết hạn. Nháp chưa lưu có thể bị mất.');setLoading(false)};window.addEventListener('isemo:unauthenticated',expired);return()=>window.removeEventListener('isemo:unauthenticated',expired)},[client])
 async function login(u:string,p:string){if(locked.current)throw new Error('Đang xử lý đăng nhập.');locked.current=true;try{const next=await loginSession(u,p);await client.cancelQueries();client.clear();setUser(next);setError(null)}finally{locked.current=false}}
 async function logout(){if(locked.current)return;locked.current=true;try{try{await logoutSession()}catch(e){if(!(e instanceof ApiError&&e.status===401))throw e}await client.cancelQueries();client.clear();setUser(null);setError(null)}finally{locked.current=false}}
 return <AuthContext.Provider value={{user,loading,error,login,logout,refresh:()=>setGeneration(n=>n+1)}}>{children}</AuthContext.Provider>
}
