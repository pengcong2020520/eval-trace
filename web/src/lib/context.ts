import { createContext, useContext } from 'react';
import type { User, Health } from './types';

export interface Workspace {
  user:User;health:Health;demo:boolean;logout:()=>Promise<void>;switchDemo:()=>Promise<void>;
}
export const Session=createContext<Workspace|null>(null);
export const useWorkspace=()=>{
  const workspace=useContext(Session);
  if (!workspace) throw new Error('Sign in to open a workspace');
  return workspace;
};
export type ToastItem={text:string;error?:boolean;action?:{label:string;run:()=>void};ms?:number};
export type Notify=(item:string|ToastItem)=>void;
export const Toast=createContext<Notify>(()=>{});
export const useToast=()=>useContext(Toast);
