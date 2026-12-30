"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
  Activity, ArrowRight, ArrowUpRight, Bot, Box, Boxes,
  Check, CheckCircle2, Code2, Command,
  Cpu, Database, ExternalLink, FileArchive, FileCode2, FolderGit2, Github,
  Gauge, Globe2, HardDrive, LayoutDashboard, LockKeyhole, Menu, MoreHorizontal,
  Plus, Radio, RefreshCw, Rocket, Search, Server, Settings2, ShieldCheck,
  Sparkles, Terminal, UploadCloud, Workflow, X, Zap
} from "lucide-react";

type Repo = { id:number; fullName:string; name:string; private:boolean; defaultBranch:string; url:string; updatedAt:string };
type Project = { id:string; fullName:string; name:string; private:boolean; url:string; defaultBranch:string; runtime?:string; status?:string; runtimeAppId?:string; createdAt?:string; rootDirectory?:string; buildCommand?:string; startCommand?:string };
type RuntimeApp = { id:string; name:string; status?:string; runtime?:string; publicUrl?:string };
type RuntimeDeployment = { id:string; appId:string; appName:string; status?:string; createdAt?:string; url?:string };
type Tab = "Overview" | "Projects" | "Deployments" | "Runtime" | "Activity" | "Settings";

const nav: { label:Tab; icon: typeof LayoutDashboard }[] = [
  {label:"Overview",icon:LayoutDashboard},{label:"Projects",icon:Boxes},{label:"Deployments",icon:Rocket},
  {label:"Runtime",icon:Server},{label:"Activity",icon:Activity},{label:"Settings",icon:Settings2}
];

function cn(...v:(string|false|undefined)[]){return v.filter(Boolean).join(" ");}

function errText(data:unknown, fallback:string):string {
  if (data && typeof data === "object" && "error" in data) {
    const error = data.error;
    if (typeof error === "string" && error.trim()) return error.trim();
    if (error && typeof error === "object" && "message" in error && typeof error.message === "string" && error.message.trim()) return error.message.trim();
  }
  return fallback;
}

async function apiFetch(path:string, init?:RequestInit):Promise<Response> {
  const response = await fetch(path, { cache:"no-store", ...init });
  if (response.status === 401) {
    window.location.href = "/login";
    throw new Error("Sign in to continue.");
  }
  return response;
}

export default function Home(){
  const [tab,setTab]=useState<Tab>("Overview");
  const [mobileNav,setMobileNav]=useState(false);
  const [connected,setConnected]=useState(false);
  const [login,setLogin]=useState("");
  const [repos,setRepos]=useState<Repo[]>([]);
  const [projects,setProjects]=useState<Project[]>([]);
  const [query,setQuery]=useState("");
  const [loading,setLoading]=useState(false);
  const [modal,setModal]=useState(false);
  const [mode,setMode]=useState<"github"|"zip">("github");
  const [zipBusy,setZipBusy]=useState(false);
  const [zipName,setZipName]=useState("");
  const [notice,setNotice]=useState("");
  const [error,setError]=useState("");
  const [selected,setSelected]=useState<Project|null>(null);
  const [runtimeUrl,setRuntimeUrl]=useState("");
  const [runtimeConnected,setRuntimeConnected]=useState(false);
  const [runtimeBusy,setRuntimeBusy]=useState(false);
  const [runtimeApps,setRuntimeApps]=useState<RuntimeApp[]>([]);
  const [runtimeDeployments,setRuntimeDeployments]=useState<RuntimeDeployment[]>([]);
  const [runtimeLogs,setRuntimeLogs]=useState<{appId:string;appName:string;content:string}|null>(null);
  const [configTab,setConfigTab]=useState<"build"|"variables">("build");
  const [buildCommand,setBuildCommand]=useState("");
  const [startCommand,setStartCommand]=useState("");
  const [rootDirectory,setRootDirectory]=useState("");
  const [variables,setVariables]=useState<{key:string;value:string}[]>([{key:"",value:""}]);
  const [existingVars,setExistingVars]=useState<{key:string;value:string;remove:boolean}[]>([]);
  const [legacyCount,setLegacyCount]=useState(0);
  const [importBusy,setImportBusy]=useState(false);
  const [metricsSummary,setMetricsSummary]=useState<{cpu:number;diskMb:number;diskLimitMb:number}|null>(null);

  useEffect(()=>{
    try{
      const raw=localStorage.getItem("aadi-host-projects");
      const saved=raw?JSON.parse(raw):[];
      if(Array.isArray(saved)) setLegacyCount(saved.filter(p=>p&&typeof p==="object"&&"fullName" in p&&typeof p.fullName==="string").length);
    }catch{}
    void refreshStatus();
    void refreshRuntime();
    void loadProjects();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[]);

  async function refreshStatus(){
    try{
      const r=await apiFetch("/api/me");
      const d=await r.json().catch(()=>({}));
      if(!r.ok)return;
      setConnected(!!d.github?.connected);setLogin(d.user?.login||"");
      if(d.github?.connected) void loadRepos();
    }catch{}
  }
  async function loadProjects(){
    try{
      const r=await apiFetch("/api/projects");
      const d=await r.json().catch(()=>({}));
      if(!r.ok)throw new Error(errText(d,"Could not load your projects."));
      setProjects(Array.isArray(d.projects)?d.projects:[]);
    }catch(e){setError(e instanceof Error?e.message:"Could not load your projects.");}
  }
  async function importLegacy(){
    if(importBusy)return;
    setImportBusy(true);setError("");
    try{
      const raw=localStorage.getItem("aadi-host-projects");
      const saved=raw?JSON.parse(raw):[];
      const items:{fullName:string}[]=[];
      for(const item of Array.isArray(saved)?saved:[]){
        if(item&&typeof item==="object"&&"fullName" in item&&typeof item.fullName==="string")items.push({fullName:item.fullName});
      }
      if(items.length===0){setLegacyCount(0);return;}
      const r=await apiFetch("/api/projects/import",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({projects:items})});
      const d=await r.json().catch(()=>({}));
      if(!r.ok)throw new Error(errText(d,"Could not import projects."));
      if(raw) localStorage.setItem("aadi-host-projects-v1-backup",raw);
      localStorage.removeItem("aadi-host-projects");
      setLegacyCount(0);
      setNotice("Imported "+d.imported+" project"+(d.imported===1?"":"s")+". Skipped "+d.skipped+".");
      await loadProjects();
    }catch(e){setError(e instanceof Error?e.message:"Could not import projects.");}
    finally{setImportBusy(false);}
  }
  async function refreshRuntime(){
    try{
      const r=await apiFetch("/api/runtime/health");
      setRuntimeConnected(r.ok);
      setRuntimeUrl(r.ok?"Connected · server-side API":"Not configured / offline");
      if(r.ok)void loadRuntimeData();
    }catch{setRuntimeConnected(false);setRuntimeUrl("Not configured / offline");}
  }
  async function loadRuntimeData(){
    try{
      const response=await apiFetch("/api/runtime/apps");
      if(!response.ok)throw new Error("Could not load runtime apps");
      const data=await response.json();
      const apps:RuntimeApp[]=Array.isArray(data.apps)?data.apps:[];
      setRuntimeApps(apps);
      const all=await Promise.all(apps.map(async app=>{
        const r=await apiFetch("/api/runtime/apps/"+encodeURIComponent(app.id)+"/deployments");
        if(!r.ok)return [];
        const d=await r.json();
        return (Array.isArray(d.deployments)?d.deployments:[]).map((item:Record<string,unknown>)=>({
          id:String(item.id||"unknown"),appId:app.id,appName:app.name,
          status:typeof item.status==="string"?item.status:"unknown",
          createdAt:typeof item.createdAt==="string"?item.createdAt:undefined,
          url:typeof item.url==="string"?item.url:undefined
        }));
      }));
      setRuntimeDeployments(all.flat());
      let cpu=0,diskMb=0,diskLimitMb=0,hasMetrics=false;
      await Promise.all(apps.slice(0,5).map(async app=>{
        try{
          const m=await apiFetch("/api/runtime/apps/"+encodeURIComponent(app.id)+"/metrics");
          if(!m.ok)return;
          const md=await m.json();
          if(typeof md.cpuPercent==="number"){cpu=Math.max(cpu,md.cpuPercent);hasMetrics=true;}
          if(typeof md.diskMb==="number"){diskMb+=md.diskMb;hasMetrics=true;}
          if(typeof md.diskLimitMb==="number"){diskLimitMb+=md.diskLimitMb;}
        }catch{}
      }));
      setMetricsSummary(hasMetrics?{cpu,diskMb,diskLimitMb}:null);
    }catch{setRuntimeApps([]);setRuntimeDeployments([]);setMetricsSummary(null);}
  }
  async function runtimeAction(appId:string,action:"start"|"stop"|"restart"){
    setError("");
    try{
      const response=await apiFetch("/api/runtime/apps/"+encodeURIComponent(appId)+"/"+action,{method:"POST"});
      const data=await response.json().catch(()=>({}));
      if(!response.ok)throw new Error(errText(data,"Runtime action failed."));
      setNotice("Application "+action+" request accepted.");
      await loadRuntimeData();
    }catch(e){setError(e instanceof Error?e.message:"Runtime action failed.");}
  }
  async function showRuntimeLogs(app:RuntimeApp){
    setRuntimeLogs({appId:app.id,appName:app.name,content:"Loading logs…"});
    try{
      const response=await apiFetch("/api/runtime/apps/"+encodeURIComponent(app.id)+"/logs");
      const data=await response.json().catch(()=>({}));
      if(!response.ok)throw new Error(errText(data,"Could not load logs."));
      const lines=Array.isArray(data.logs)?data.logs.map((x:unknown)=>typeof x==="string"?x:JSON.stringify(x)).join(String.fromCharCode(10)):JSON.stringify(data,null,2);
      setRuntimeLogs({appId:app.id,appName:app.name,content:lines});
    }catch(e){setRuntimeLogs({appId:app.id,appName:app.name,content:e instanceof Error?e.message:"Log request failed."});}
  }
  async function loadRepos(){
    setLoading(true);setError("");
    try{
      const r=await apiFetch("/api/github/repos");const d=await r.json().catch(()=>({}));
      if(!r.ok)throw new Error(errText(d,"Could not load repositories"));
      setRepos(d.repositories||[]);
    }catch(e){setError(e instanceof Error?e.message:"GitHub request failed");}
    finally{setLoading(false);}
  }
  async function addRepo(repo:Repo){
    setError("");
    try{
      const r=await apiFetch("/api/projects",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({
        repoFullName:repo.fullName,name:repo.name,defaultBranch:repo.defaultBranch,isPrivate:repo.private,url:repo.url,sourceType:"github"
      })});
      const d=await r.json().catch(()=>({}));
      if(!r.ok)throw new Error(errText(d,"Could not add the repository."));
      await loadProjects();
      setNotice(repo.fullName+" added to your workspace.");setModal(false);
    }catch(e){setError(e instanceof Error?e.message:"Could not add the repository.");}
  }
  async function uploadZip(file:File){
    setZipName(file.name);setZipBusy(true);setError("");
    try{
      const data=new FormData();data.set("file",file);
      const r=await apiFetch("/api/github/import-zip",{method:"POST",body:data});const d=await r.json().catch(()=>({}));
      if(!r.ok)throw new Error(errText(d,"ZIP import failed"));
      const created=await apiFetch("/api/projects",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({
        repoFullName:d.repository.fullName,name:d.repository.name,isPrivate:true,url:d.repository.url,defaultBranch:d.repository.defaultBranch||"main",sourceType:"zip"
      })});
      const createdData=await created.json().catch(()=>({}));
      if(!created.ok&&created.status!==409)throw new Error(errText(createdData,"Could not save the imported project."));
      await loadProjects();
      setNotice("Source imported into "+d.repository.fullName+". Connect your runtime to deploy it.");setModal(false);
    }catch(e){setError(e instanceof Error?e.message:"ZIP import failed");}
    finally{setZipBusy(false);}
  }
  async function openConfig(p:Project, forDeploy:boolean){
    if(forDeploy&&!runtimeConnected){setNotice("Hosting API is not connected. Configure RUNTIME_API_URL and RUNTIME_API_TOKEN in Vercel first.");setTab("Runtime");return;}
    setSelected(p);setConfigTab("build");setError("");
    setBuildCommand(p.buildCommand||"");setStartCommand(p.startCommand||"");setRootDirectory(p.rootDirectory||"/");
    setExistingVars([]);setVariables([{key:"",value:""}]);
    try{
      const r=await apiFetch("/api/projects/"+encodeURIComponent(p.id));
      const d=await r.json().catch(()=>({}));
      if(r.ok&&d.project){
        setSelected(prev=>prev&&prev.id===p.id?{...prev,...d.project}:prev);
        setBuildCommand(d.project.buildCommand||"");setStartCommand(d.project.startCommand||"");setRootDirectory(d.project.rootDirectory||"/");
        const keys:string[]=Array.isArray(d.project.envKeys)?d.project.envKeys:[];
        setExistingVars(keys.map(key=>({key,value:"",remove:false})));
      }
    }catch{}
  }
  async function saveEnv(){
    if(!selected||runtimeBusy)return;
    setRuntimeBusy(true);setError("");
    try{
      const set:Record<string,string>={};
      const remove:string[]=[];
      for(const item of existingVars){
        if(item.remove){remove.push(item.key);continue;}
        if(item.value!=="")set[item.key]=item.value;
      }
      for(const item of variables){
        const key=item.key.trim();
        if(!key&&!item.value)continue;
        if(!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key))throw new Error("Environment variable names must use letters, numbers and underscores, and cannot start with a number.");
        if(Object.prototype.hasOwnProperty.call(set,key))throw new Error("Duplicate environment variable: "+key);
        set[key]=item.value;
      }
      const r=await apiFetch("/api/projects/"+encodeURIComponent(selected.id)+"/env",{method:"PUT",headers:{"Content-Type":"application/json"},body:JSON.stringify({set,delete:remove})});
      const d=await r.json().catch(()=>({}));
      if(!r.ok)throw new Error(errText(d,"Could not save variables."));
      setNotice("Environment variables saved.");
      setVariables([{key:"",value:""}]);
      const g=await apiFetch("/api/projects/"+encodeURIComponent(selected.id)+"/env");
      const gd=await g.json().catch(()=>({}));
      if(g.ok)setExistingVars((Array.isArray(gd.keys)?gd.keys:[]).map((entry:{key:string})=>({key:entry.key,value:"",remove:false})));
    }catch(e){setError(e instanceof Error?e.message:"Could not save variables.");}
    finally{setRuntimeBusy(false);}
  }
  async function saveRuntime(){
    setError("");setNotice("Checking your hosting API…");
    await refreshRuntime();
    const response=await apiFetch("/api/runtime/health");
    const data=await response.json().catch(()=>({}));
    if(response.ok){setNotice("Your hosting API is reachable.");setRuntimeConnected(true);}
    else{setError(errText(data,"Hosting API is not reachable."));setRuntimeConnected(false);}
  }
  async function startDeployment(){
    if(!selected||runtimeBusy)return;
    setRuntimeBusy(true);setError("");
    try{
      const headers:Record<string,string>={"Content-Type":"application/json"};
      if(typeof crypto!=="undefined"&&"randomUUID" in crypto)headers["Idempotency-Key"]=crypto.randomUUID();
      // Persist the configuration the user is looking at, then deploy. Values are
      // prefilled from the database, so an unchanged form never blanks a command.
      const saved=await apiFetch("/api/projects/"+encodeURIComponent(selected.id),{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify({
        rootDirectory:rootDirectory.trim()||"/",buildCommand:buildCommand.trim(),startCommand:startCommand.trim()
      })});
      const savedData=await saved.json().catch(()=>({}));
      if(!saved.ok)throw new Error(errText(savedData,"Could not save the project settings."));
      const launched=await apiFetch("/api/projects/"+encodeURIComponent(selected.id)+"/deployments",{method:"POST",headers,body:JSON.stringify({})});
      const deployment=await launched.json().catch(()=>({}));
      if(!launched.ok)throw new Error(errText(deployment,"Deployment request failed."));
      setSelected(null);
      setNotice("Deployment queued for "+selected.fullName+". Runtime deployment ID: "+(deployment.deployment?.id||deployment.id||"created")+".");
      await loadProjects();
      if(runtimeConnected)void loadRuntimeData();
    }catch(e){setError(e instanceof Error?e.message:"Deployment request failed.");}
    finally{setRuntimeBusy(false);}
  }
  const filtered=useMemo(()=>repos.filter(r=>r.fullName.toLowerCase().includes(query.toLowerCase())),[repos,query]);
  const stats=[
    {label:"Projects",value:String(projects.length).padStart(2,"0"),detail:"Saved to your account",icon:Boxes},
    {label:"Live apps",value:String(runtimeApps.filter(a=>a.status==="running").length).padStart(2,"0"),detail:runtimeConnected?"Reported by runtime":"Runtime not connected",icon:Radio},
    {label:"CPU usage",value:metricsSummary?Math.round(metricsSummary.cpu)+"%":"—",detail:metricsSummary?"Peak across live apps":"Awaiting metrics API",icon:Cpu},
    {label:"Storage",value:metricsSummary?(Math.round(metricsSummary.diskMb/102.4)/10)+" GB":"—",detail:metricsSummary?"Used across live apps":"Awaiting metrics API",icon:HardDrive}
  ];

  return <main className="app-shell min-h-screen">
    <div className="ambient ambient-one"/><div className="ambient ambient-two"/>
    <div className="flex min-h-screen">
      <aside className={cn("sidebar fixed inset-y-0 left-0 z-40 flex w-[258px] flex-col px-5 py-6 transition-transform lg:static lg:translate-x-0",mobileNav?"translate-x-0":"-translate-x-full")}>
        <div className="flex items-center gap-3 px-2">
          <div className="brand-mark"><Command size={20}/></div>
          <div><div className="text-[15px] font-bold tracking-[.12em]">AADI <span className="text-violet-300">X HOST</span></div><div className="mt-1 text-[9px] tracking-[.28em] text-slate-500">YOUR CLOUD WORKSPACE</div></div>
          <button className="ml-auto text-slate-500 lg:hidden" onClick={()=>setMobileNav(false)}><X size={18}/></button>
        </div>
        <div className="mt-11 px-3 text-[9px] font-bold tracking-[.25em] text-slate-600">WORKSPACE</div>
        <nav className="mt-3 space-y-1">{nav.map(({label,icon:Icon})=><button key={label} onClick={()=>{setTab(label);setMobileNav(false);}} className={cn("nav-link",tab===label&&"nav-link-active")}><Icon size={17}/><span>{label}</span>{label==="Projects"&&<span className="ml-auto rounded-md bg-white/[.07] px-2 py-0.5 text-[10px]">{projects.length}</span>}</button>)}</nav>
        <div className="mt-6 px-3 text-[9px] font-bold tracking-[.25em] text-slate-600">INSIGHTS</div>
        <div className="mt-3 space-y-1">
          <a href="/deployments" className="nav-link"><Rocket size={17}/><span>Deployments</span></a>
          <a href="/activity" className="nav-link"><Activity size={17}/><span>Activity</span></a>
          <a href="/usage" className="nav-link"><Gauge size={17}/><span>Usage &amp; quotas</span></a>
          <a href="/bots" className="nav-link"><Bot size={17}/><span>Bot hosting</span></a>
        </div>
        <div className="mt-auto rounded-2xl border border-violet-400/15 bg-gradient-to-br from-violet-500/[.12] to-cyan-500/[.04] p-4">
          <div className="flex items-center gap-2 text-xs font-semibold text-violet-200"><Sparkles size={15}/> Built for your stack</div>
          <p className="mt-2 text-[11px] leading-5 text-slate-400">One control room for bots, APIs, websites and worker apps.</p>
          <div className="mt-4 flex items-center gap-2 text-[10px] text-slate-500"><span className="pulse-dot"/> {runtimeConnected?"Runtime connected":"Runtime adapter pending"}</div>
        </div>
        <div className="mt-5 flex items-center gap-3 border-t border-white/[.07] pt-5">
          <div className="avatar">{(login||"AX").slice(0,2).toUpperCase()}</div><div className="min-w-0 flex-1"><div className="text-xs font-semibold">Your workspace</div><div className="mt-1 truncate text-[10px] text-slate-500">{login?"Signed in as @"+login:"Signed in"}</div></div><MoreHorizontal size={17} className="text-slate-600"/>
        </div>
      </aside>
      {mobileNav&&<button aria-label="Close navigation" onClick={()=>setMobileNav(false)} className="fixed inset-0 z-30 bg-black/60 lg:hidden"/>}
      <section className="min-w-0 flex-1">
        <header className="topbar sticky top-0 z-20 flex h-[72px] items-center justify-between px-5 md:px-8">
          <div className="flex items-center gap-3"><button className="text-slate-400 lg:hidden" onClick={()=>setMobileNav(true)}><Menu size={20}/></button><div><div className="text-sm font-semibold">{tab}</div><div className="mt-1 text-[10px] text-slate-500">Workspace <span className="px-1.5 text-slate-700">/</span>{tab}</div></div></div>
          <div className="flex items-center gap-2"><div className={cn("hidden items-center gap-2 rounded-full border px-3 py-2 text-[10px] sm:flex",connected?"border-emerald-400/20 bg-emerald-400/[.06] text-emerald-300":"border-white/[.08] bg-white/[.025] text-slate-500")}><span className="h-1.5 w-1.5 rounded-full bg-current"/>{connected?"GitHub · @"+login:"GitHub disconnected"}</div><button onClick={()=>{setMode("github");setModal(true);}} className="primary-btn"><Plus size={15}/> <span className="hidden sm:inline">New project</span><span className="sm:hidden">New</span></button></div>
        </header>

        <div className="mx-auto max-w-[1450px] px-5 py-7 md:px-8 md:py-9">
          {notice&&<div className="notice mb-5 flex items-start justify-between gap-3 px-4 py-3 text-xs"><span>{notice}</span><button onClick={()=>setNotice("")}><X size={14}/></button></div>}
          {error&&<div className="error-box mb-5 flex items-start justify-between gap-3 px-4 py-3 text-xs"><span>{error}</span><button onClick={()=>setError("")}><X size={14}/></button></div>}
          {legacyCount>0&&<div className="notice mb-5 flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-xs"><span>Import {legacyCount} project{legacyCount===1?"":"s"} from this browser into your account.</span><button className="primary-btn !px-2.5 !py-2" disabled={importBusy} onClick={()=>void importLegacy()}>{importBusy?"Importing…":"Import projects"}</button></div>}

          {tab==="Overview"&&<div className="space-y-7">
            <section className="hero-panel relative overflow-hidden rounded-[26px] p-6 md:p-9">
              <div className="hero-orbit orbit-a"/><div className="hero-orbit orbit-b"/><div className="hero-grid"/>
              <div className="relative z-10 max-w-[680px]">
                <div className="eyebrow"><span className="pulse-dot"/> PERSONAL CLOUD CONTROL CENTER</div>
                <h1 className="mt-5 text-[34px] font-semibold leading-[1.08] tracking-[-.045em] md:text-[48px]">Your code.<br/><span className="gradient-text">Your own cloud.</span></h1>
                <p className="mt-4 max-w-[510px] text-[13px] leading-6 text-slate-300/75 md:text-sm">Deploy and manage Python bots, Node.js services, APIs and websites from one beautifully simple workspace.</p>
                <div className="mt-7 flex flex-wrap gap-3"><button className="primary-btn px-5 py-3" onClick={()=>{setMode("github");setModal(true);}}><FolderGit2 size={16}/> Import from GitHub <ArrowRight size={15}/></button><button className="secondary-btn px-5 py-3" onClick={()=>{setMode("zip");setModal(true);}}><UploadCloud size={16}/> Upload ZIP</button></div>
                <div className="mt-7 flex flex-wrap gap-x-6 gap-y-2 text-[10px] text-slate-400"><span className="flex items-center gap-2"><CheckCircle2 size={13} className="text-emerald-300"/> Private source imports</span><span className="flex items-center gap-2"><CheckCircle2 size={13} className="text-emerald-300"/> Environment configuration</span><span className="flex items-center gap-2"><CheckCircle2 size={13} className="text-emerald-300"/> Runtime-ready architecture</span></div>
              </div>
              <div className="hero-visual hidden xl:block"><div className="visual-ring ring-one"/><div className="visual-ring ring-two"/><div className="visual-core"><Server size={38}/><span>AX</span></div><div className="float-chip chip-python"><Terminal size={14}/> Python</div><div className="float-chip chip-node"><Workflow size={14}/> Node.js</div><div className="float-chip chip-web"><Globe2 size={14}/> Web apps</div></div>
              <div className="hero-bottom absolute bottom-0 left-0 right-0 h-px"/>
            </section>

            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">{stats.map(({label,value,detail,icon:Icon},i)=><div className="metric-card" key={label}><div className="flex items-center justify-between"><span className="text-[11px] text-slate-400">{label}</span><span className="metric-icon"><Icon size={16}/></span></div><div className="mt-4 flex items-end gap-2"><span className="text-[27px] font-semibold tracking-tight">{value}</span>{i===0&&<span className="mb-1 text-[10px] text-slate-500">saved</span>}</div><div className="mt-1 text-[10px] text-slate-500">{detail}</div></div>)}</div>

            <div className="grid gap-5 xl:grid-cols-[1.45fr_1fr]">
              <section className="panel overflow-hidden"><div className="panel-head"><div><h2 className="panel-title">Your projects</h2><p className="panel-subtitle">Source code connected to this workspace</p></div><button className="text-[11px] text-violet-300 hover:text-white" onClick={()=>setTab("Projects")}>View all <ArrowUpRight size={13} className="inline"/></button></div>
                {projects.length===0?<div className="empty-state"><div className="empty-icon"><Boxes size={22}/></div><h3>No projects yet</h3><p>Bring in a GitHub repository or upload a ZIP archive to start building.</p><button className="primary-btn mt-5" onClick={()=>setModal(true)}><Plus size={15}/> Add your first project</button></div>:<div className="divide-y divide-white/[.055]">{projects.slice(0,5).map(p=><ProjectRow key={p.id} project={p} onDeploy={()=>openConfig(p,true)} onOpen={()=>openConfig(p,false)}/>)}</div>}
              </section>
              <div className="space-y-5">
                <section className="panel p-5"><div className="flex items-center justify-between"><div className="flex items-center gap-2 text-xs font-semibold"><ShieldCheck size={16} className="text-emerald-300"/> Infrastructure</div><span className={cn("status-pill",runtimeConnected?"status-live":"status-wait")}>{runtimeConnected?"Connected":"Setup required"}</span></div><div className="mt-4 rounded-xl border border-white/[.06] bg-white/[.025] p-3"><div className="flex items-center gap-3"><div className="service-icon"><Server size={17}/></div><div className="min-w-0 flex-1"><div className="text-xs font-semibold">Your hosting backend</div><div className="mt-1 truncate text-[10px] text-slate-500">{runtimeUrl||"No runtime endpoint configured"}</div></div></div><div className="mt-3 h-1.5 overflow-hidden rounded-full bg-white/[.06]"><div className="h-full w-[28%] rounded-full bg-gradient-to-r from-violet-500 to-cyan-300"/></div><p className="mt-2 text-[10px] text-slate-500">{runtimeConnected?runtimeApps.length+" apps reported by your runtime":"Dashboard ready · Runtime API not connected"}</p></div><button onClick={()=>setTab("Runtime")} className="secondary-btn mt-4 w-full justify-center">Configure runtime <ArrowRight size={14}/></button></section>
                <section className="panel p-5"><div className="flex items-center gap-2 text-xs font-semibold"><Zap size={15} className="text-amber-300"/> Supported project types</div><div className="mt-4 grid grid-cols-2 gap-2">{[{name:"Python",icon:Terminal},{name:"Node.js",icon:Code2},{name:"Web apps",icon:Globe2},{name:"APIs & workers",icon:Workflow}].map(({name,icon:Icon})=><div className="type-chip" key={name}><Icon size={15}/><span>{name}</span><Check size={12} className="ml-auto text-emerald-300"/></div>)}</div></section>
              </div>
            </div>
            <section className="grid gap-3 md:grid-cols-3">{[{icon:Github,title:"Connect source",desc:"Import repositories and choose branches."},{icon:Settings2,title:"Configure runtime",desc:"Set build commands, variables and resources."},{icon:Rocket,title:"Deploy with confidence",desc:"Track builds, logs and live app health."}].map(({icon:Icon,title,desc},i)=><div className="step-card" key={title}><div className="step-number">0{i+1}</div><Icon size={18} className="text-violet-300"/><h3 className="mt-4 text-xs font-semibold">{title}</h3><p className="mt-2 text-[10px] leading-5 text-slate-500">{desc}</p></div>)}</section>
          </div>}

          {tab==="Projects"&&<PageSection title="Projects" subtitle="All source repositories in your workspace" action={<button className="primary-btn" onClick={()=>setModal(true)}><Plus size={15}/> Add project</button>}>
            {projects.length===0?<Empty title="Your project list is empty" body="Import a repository from GitHub or upload a ZIP to create your first project." onClick={()=>setModal(true)}/>:<div className="grid gap-3 lg:grid-cols-2">{projects.map(p=><div className="project-card" key={p.id}><div className="flex items-start gap-3"><div className="project-icon"><FileCode2 size={19}/></div><div className="min-w-0 flex-1"><div className="truncate text-sm font-semibold">{p.name}</div><div className="mt-1 truncate text-[10px] text-slate-500">{p.fullName}</div></div><span className="status-pill status-idle">{p.status||"Not deployed"}</span></div><div className="mt-5 flex flex-wrap gap-2 text-[10px] text-slate-500"><span className="tag">{p.private?"Private":"Public"}</span><span className="tag">Branch: {p.defaultBranch||"main"}</span><span className="tag">{p.runtime||"Runtime auto-detect"}</span></div><div className="mt-5 flex gap-2"><a href={"/projects/"+p.id} className="secondary-btn"><ArrowUpRight size={14}/> Details</a><button className="primary-btn flex-1 justify-center" onClick={()=>openConfig(p,true)}><Rocket size={14}/> Deploy</button><button className="secondary-btn" onClick={()=>openConfig(p,false)}><Settings2 size={14}/> Configure</button><a className="icon-btn" href={p.url} target="_blank" rel="noreferrer"><ExternalLink size={15}/></a></div></div>)}</div>}
          </PageSection>}

          {tab==="Deployments"&&<PageSection title="Deployments" subtitle="Build history, release status and live URLs" action={<button className="secondary-btn" onClick={()=>void loadRuntimeData()}><RefreshCw size={13}/> Refresh</button>}>
  {!runtimeConnected?<Empty title="Hosting API is not connected" body="Add RUNTIME_API_URL and RUNTIME_API_TOKEN to Vercel to load deployments." onClick={()=>setTab("Runtime")}/>:runtimeDeployments.length===0?<div className="panel"><div className="empty-state"><div className="empty-icon"><Rocket size={22}/></div><h3>No deployments reported</h3><p>Your runtime API is connected. Import a repository and deploy it to see real build history here.</p><button className="secondary-btn mt-5" onClick={()=>setTab("Projects")}>Open projects <ArrowRight size={14}/></button></div></div>:<div className="panel overflow-hidden"><div className="divide-y divide-white/[.06]">{runtimeDeployments.map(d=><div key={d.id} className="flex flex-wrap items-center gap-3 px-5 py-4"><div className="project-icon"><Rocket size={16}/></div><div className="min-w-0 flex-1"><div className="truncate text-xs font-semibold">{d.appName}</div><div className="mt-1 truncate font-mono text-[10px] text-slate-500">{d.id} · {d.createdAt||"time not supplied"}</div></div><span className="status-pill status-idle">{d.status||"unknown"}</span>{d.url&&<a href={d.url} target="_blank" rel="noreferrer" className="secondary-btn"><ExternalLink size={13}/> Open</a>}</div>)}</div></div>}
</PageSection>}

          {tab==="Runtime"&&<PageSection title="Runtime infrastructure" subtitle="Connect the hosting platform you operate. No third-party provider is required."><div className="grid gap-5 xl:grid-cols-[1.2fr_.8fr]"><div className="panel p-5 md:p-7"><div className="flex items-center gap-3"><div className="service-icon"><Server size={19}/></div><div><h3 className="text-sm font-semibold">Your hosting control API</h3><p className="mt-1 text-[10px] text-slate-500">Bring your own infrastructure and runtime manager</p></div></div><label className="field-label mt-7">Hosting API connection</label><input value={runtimeUrl||"Checking server-side configuration…"} readOnly className="field-input mt-2 opacity-80"/><p className="mt-2 text-[10px] leading-5 text-slate-500">Configure RUNTIME_API_URL and RUNTIME_API_TOKEN in Vercel Environment Variables. Secrets never enter the browser.</p><button className="primary-btn mt-5" onClick={saveRuntime}><RefreshCw size={15}/> Verify connection</button><div className="mt-7 border-t border-white/[.07] pt-5"><div className="flex items-center justify-between"><span className="text-xs font-semibold">Connection status</span><span className={cn("status-pill",runtimeConnected?"status-live":"status-wait")}>{runtimeConnected?"Healthy":"Awaiting API"}</span></div><p className="mt-2 text-[11px] leading-5 text-slate-500">{runtimeConnected?"Health check passed. GitHub imports can now be deployed to your runtime.":"Add your API URL and token in Vercel, then verify the connection here."}</p></div></div><div className="space-y-4"><div className="panel p-5"><div className="flex items-center gap-2 text-xs font-semibold"><Workflow size={15} className="text-violet-300"/> Required runtime capabilities</div><ul className="mt-4 space-y-3">{["Isolated container or sandbox per app","Persistent Python and Node.js processes","Build, start, stop and restart operations","Streaming build and runtime logs","Public ports, domains and HTTPS","CPU, memory and disk metrics","Persistent volumes and backups"].map(x=><li className="flex items-start gap-2 text-[11px] text-slate-400" key={x}><CheckCircle2 size={14} className="mt-0.5 shrink-0 text-emerald-300"/>{x}</li>)}</ul></div><div className="panel p-5"><div className="flex items-center gap-2 text-xs font-semibold"><LockKeyhole size={15} className="text-emerald-300"/> Security baseline</div><p className="mt-3 text-[10px] leading-5 text-slate-500">Run uploaded code in isolated workloads, not inside the Next.js web process. Keep runtime credentials server-side, enforce resource quotas and separate each user&apos;s files and secrets.</p></div></div></div><div className="panel mt-5 overflow-hidden">  <div className="panel-head"><div><h3 className="panel-title">Your runtime applications</h3><p className="panel-subtitle">Live services reported by your own hosting API</p></div><button className="secondary-btn" onClick={()=>void loadRuntimeData()}><RefreshCw size={13}/> Refresh</button></div>  {runtimeApps.length===0?<div className="empty-state"><div className="empty-icon"><Server size={21}/></div><h3>No runtime apps reported</h3><p>Once your hosting API is connected, deployed apps and their controls will appear here.</p></div>:<div className="divide-y divide-white/[.06]">{runtimeApps.map(app=><div key={app.id} className="flex flex-wrap items-center gap-3 px-5 py-4"><div className="project-icon"><Server size={16}/></div><div className="min-w-0 flex-1"><div className="truncate text-xs font-semibold">{app.name}</div><div className="mt-1 truncate font-mono text-[10px] text-slate-500">{app.id} · {app.runtime||"runtime auto"}</div></div><span className="status-pill status-idle">{app.status||"unknown"}</span><button className="secondary-btn" onClick={()=>void showRuntimeLogs(app)}>Logs</button><button className="secondary-btn" onClick={()=>void runtimeAction(app.id,"start")}>Start</button><button className="secondary-btn" onClick={()=>void runtimeAction(app.id,"restart")}>Restart</button><button className="secondary-btn" onClick={()=>void runtimeAction(app.id,"stop")}>Stop</button></div>)}</div>}</div><div className="panel mt-5 overflow-hidden"><div className="panel-head"><div><h3 className="panel-title">Expected API contract</h3><p className="panel-subtitle">The adapter will map your API to these actions</p></div><span className="status-pill status-live">Contract v1</span></div><div className="overflow-x-auto"><table className="w-full text-left text-[10px]"><thead className="bg-white/[.025] text-slate-500"><tr><th className="px-5 py-3">Method</th><th className="px-5 py-3">Endpoint</th><th className="px-5 py-3">Purpose</th></tr></thead><tbody>{[["POST","/apps","Create an app"],["POST","/apps/:id/deployments","Build and deploy source"],["GET","/apps/:id","Read runtime state"],["GET","/apps/:id/logs","Read build/runtime logs"],["POST","/apps/:id/start","Start process"],["POST","/apps/:id/stop","Stop process"],["POST","/apps/:id/restart","Restart process"],["GET","/apps/:id/metrics","CPU, RAM and storage"],["DELETE","/apps/:id","Remove app"]].map(row=><tr className="border-t border-white/[.05]" key={row[1]}><td className="px-5 py-3 font-mono text-cyan-300">{row[0]}</td><td className="px-5 py-3 font-mono text-violet-200">{row[1]}</td><td className="px-5 py-3 text-slate-400">{row[2]}</td></tr>)}</tbody></table></div></div></PageSection>}

          {tab==="Activity"&&<PageSection title="Activity" subtitle="A timeline of source and deployment events"><div className="panel"><div className="empty-state"><div className="empty-icon"><Activity size={22}/></div><h3>Nothing has happened yet</h3><p>Project imports and future runtime events will show up here.</p><a href="/activity" className="primary-btn mt-5"><Activity size={14}/> Open activity timeline</a></div></div></PageSection>}

          {tab==="Settings"&&<PageSection title="Workspace settings" subtitle="Manage access, source control and workspace preferences"><div className="grid gap-4 lg:grid-cols-2"><div className="panel p-5"><div className="flex items-center gap-2 text-xs font-semibold"><Github size={16}/> GitHub connection</div><p className="mt-2 text-[11px] text-slate-500">{connected?"Connected as @"+login:"Connect your GitHub account to import repositories and ZIP projects."}</p>{connected?<button className="secondary-btn mt-4" onClick={async()=>{await fetch("/api/github/disconnect",{method:"POST"});setConnected(false);setLogin("");setRepos([]);}}>Disconnect GitHub</button>:<a href="/api/github/connect" className="primary-btn mt-4"><Github size={15}/> Connect GitHub</a>}</div><div className="panel p-5"><div className="flex items-center gap-2 text-xs font-semibold"><Server size={16}/> Hosting backend</div><p className="mt-2 text-[11px] text-slate-500">Your own infrastructure will power application builds, processes, logs and domains.</p><button className="secondary-btn mt-4" onClick={()=>setTab("Runtime")}>Configure runtime <ArrowRight size={14}/></button></div><div className="panel p-5"><div className="flex items-center gap-2 text-xs font-semibold"><ShieldCheck size={16}/> Security</div><p className="mt-2 text-[11px] leading-5 text-slate-500">Access and ownership are enforced server-side on every request. GitHub tokens, runtime credentials and environment variable values never reach the browser.</p></div><div className="panel p-5"><div className="flex items-center gap-2 text-xs font-semibold"><Database size={16}/> Workspace storage</div><p className="mt-2 text-[11px] leading-5 text-slate-500">Projects, settings and deployments are stored in PostgreSQL, so your workspace follows you across devices.</p></div><div className="panel p-5"><div className="flex items-center gap-2 text-xs font-semibold"><LockKeyhole size={16}/> Session</div><p className="mt-2 text-[11px] leading-5 text-slate-500">{login?"Signed in as @"+login:"Signed in"}. Signing out revokes this session on the server.</p><button className="secondary-btn mt-4" onClick={async()=>{try{await fetch("/api/auth/logout",{method:"POST"});}catch{}window.location.href="/login";}}>Sign out</button></div></div></PageSection>}
        </div>
        <footer className="mx-auto flex max-w-[1450px] flex-wrap items-center justify-between gap-2 border-t border-white/[.055] px-5 py-5 text-[9px] text-slate-600 md:px-8"><span>© 2026 Aadi X Host · Built for your own infrastructure</span><span className="flex items-center gap-2"><span className="pulse-dot"/> {runtimeConnected?"Dashboard online · Runtime connected":"Dashboard online · Runtime pending"}</span></footer>
      </section>
    </div>

    {modal&&<div className="modal-backdrop" onMouseDown={e=>{if(e.target===e.currentTarget)setModal(false);}}><div className="modal-card"><div className="flex items-start justify-between border-b border-white/[.07] px-5 py-5"><div><h2 className="text-base font-semibold">Add a project</h2><p className="mt-1 text-[11px] text-slate-500">Choose how to bring your source code in.</p></div><button className="icon-btn" onClick={()=>setModal(false)}><X size={17}/></button></div><div className="grid grid-cols-2 gap-2 p-4 pb-0"><button onClick={()=>setMode("github")} className={cn("source-tab",mode==="github"&&"source-tab-active")}><Github size={16}/> GitHub repository</button><button onClick={()=>setMode("zip")} className={cn("source-tab",mode==="zip"&&"source-tab-active")}><FileArchive size={16}/> ZIP upload</button></div>
      {mode==="github"?<div className="p-4">{!connected?<div className="empty-state py-9"><Github size={27} className="text-violet-300"/><h3>Connect GitHub first</h3><p>Sign in with GitHub to browse repositories and import source.</p><a href="/api/github/connect" className="primary-btn mt-4"><Github size={15}/> Connect GitHub</a></div>:<><div className="mb-3 flex items-center justify-between"><span className="text-[11px] text-slate-400">Repositories · @{login}</span><button className="text-[10px] text-violet-300" onClick={()=>void loadRepos()}><RefreshCw size={12} className="mr-1 inline"/> Refresh</button></div><div className="mb-3 flex items-center gap-2 rounded-xl border border-white/[.08] bg-black/20 px-3"><Search size={14} className="text-slate-500"/><input value={query} onChange={e=>setQuery(e.target.value)} placeholder="Search repositories" className="h-10 w-full bg-transparent text-xs outline-none"/></div><div className="max-h-[310px] space-y-2 overflow-y-auto pr-1">{loading?<div className="py-10 text-center text-xs text-slate-500">Loading repositories…</div>:filtered.length===0?<div className="py-8 text-center text-xs text-slate-500">No matching repositories.</div>:filtered.map(r=><div key={r.id} className="repo-row"><div className="min-w-0 flex-1"><div className="truncate text-xs font-semibold">{r.fullName}</div><div className="mt-1 text-[10px] text-slate-500">{r.private?"Private":"Public"} · {r.defaultBranch}</div></div><button className="secondary-btn !px-3 !py-2" onClick={()=>addRepo(r)}>Import</button></div>)}</div></>}</div>:<div className="p-4"><label className="upload-zone"><UploadCloud size={27} className="text-violet-300"/><span className="mt-3 text-xs font-semibold">{zipBusy?"Importing ZIP…":"Choose a ZIP archive"}</span><span className="mt-2 max-w-xs text-center text-[10px] leading-5 text-slate-500">Upload source code up to 4 MB. Files are validated and imported into a private GitHub repository.</span><input type="file" accept=".zip,application/zip" disabled={!connected||zipBusy} className="mt-4 block w-full text-[10px] text-slate-400 file:mr-3 file:rounded-lg file:border-0 file:bg-violet-500 file:px-3 file:py-2 file:text-[10px] file:font-semibold file:text-white disabled:opacity-40" onChange={e=>{const f=e.target.files?.[0];if(f)void uploadZip(f);}}/></label>{!connected&&<p className="mt-3 text-[10px] text-amber-300">Connect GitHub before importing ZIP files.</p>}{zipName&&<p className="mt-2 text-[10px] text-slate-500">Selected: {zipName}</p>}</div>}
      <div className="border-t border-white/[.06] px-5 py-3 text-[10px] text-slate-600">Importing source does not start an application. Connect your own runtime to deploy.</div></div></div>}

    {selected&&<div className="modal-backdrop" onMouseDown={e=>{if(e.target===e.currentTarget)setSelected(null);}}><div className="modal-card max-w-2xl"><div className="flex items-start justify-between border-b border-white/[.07] px-5 py-5"><div><h2 className="text-base font-semibold">{selected.name} configuration</h2><p className="mt-1 text-[11px] text-slate-500">{selected.fullName}</p></div><button className="icon-btn" onClick={()=>setSelected(null)}><X size={17}/></button></div><div className="flex gap-2 border-b border-white/[.06] px-5 pt-3"><button className={cn("config-tab",configTab==="build"&&"config-tab-active")} onClick={()=>setConfigTab("build")}>Build settings</button><button className={cn("config-tab",configTab==="variables"&&"config-tab-active")} onClick={()=>setConfigTab("variables")}>Environment variables</button></div>{configTab==="build"?<div className="space-y-4 p-5"><div><label className="field-label">Root directory</label><input className="field-input mt-2" value={rootDirectory} onChange={e=>setRootDirectory(e.target.value)} placeholder="./"/></div><div><label className="field-label">Build command</label><input className="field-input mt-2" value={buildCommand} onChange={e=>setBuildCommand(e.target.value)} placeholder="npm install && npm run build"/></div><div><label className="field-label">Start command</label><input className="field-input mt-2" value={startCommand} onChange={e=>setStartCommand(e.target.value)} placeholder="python main.py  /  npm start"/></div><p className="text-[10px] leading-5 text-slate-500">These settings are saved to your project and applied on your next deploy.</p></div>:<div className="space-y-3 p-5">{existingVars.map((v,i)=><div className="grid grid-cols-[1fr_1.2fr_auto] items-center gap-2" key={"existing-"+v.key}><div className="field-input flex items-center font-mono text-[11px] opacity-80">{v.key}</div><input className="field-input" type="password" disabled={v.remove} value={v.value} placeholder={v.remove?"Will be removed":"•••••• (set) — leave blank to keep"} onChange={e=>setExistingVars(old=>old.map((x,j)=>j===i?{...x,value:e.target.value}:x))}/><button className="icon-btn" title={v.remove?"Undo remove":"Remove"} onClick={()=>setExistingVars(old=>old.map((x,j)=>j===i?{...x,remove:!x.remove,value:""}:x))}>{v.remove?<RefreshCw size={14}/>:<X size={14}/>}</button></div>)}{variables.map((v,i)=><div className="grid grid-cols-[1fr_1.2fr_auto] gap-2" key={i}><input className="field-input" value={v.key} placeholder="KEY" onChange={e=>setVariables(old=>old.map((x,j)=>j===i?{...x,key:e.target.value}:x))}/><input className="field-input" type="password" value={v.value} placeholder="Value" onChange={e=>setVariables(old=>old.map((x,j)=>j===i?{...x,value:e.target.value}:x))}/><button className="icon-btn" onClick={()=>setVariables(old=>old.filter((_,j)=>j!==i))}><X size={14}/></button></div>)}<div className="flex flex-wrap gap-2"><button className="secondary-btn" onClick={()=>setVariables(old=>[...old,{key:"",value:""}])}><Plus size={14}/> Add variable</button><button className="secondary-btn" disabled={runtimeBusy} onClick={()=>void saveEnv()}><Check size={14}/> Save variables</button></div><p className="text-[10px] leading-5 text-slate-500">Values are encrypted at rest and never sent back to the browser. Existing values stay masked; leave a field blank to keep it. Removing a key deletes it on the next deploy.</p></div>}<div className="flex justify-end gap-2 border-t border-white/[.06] p-4"><button className="secondary-btn" onClick={()=>setSelected(null)}>Close</button><button className="primary-btn" disabled={runtimeBusy||!runtimeConnected} onClick={()=>void startDeployment()}>{runtimeBusy?<RefreshCw size={14} className="animate-spin"/>:<Rocket size={14}/>} {runtimeBusy?"Deploying…":"Deploy application"}</button></div></div></div>}
    {runtimeLogs&&<div className="modal-backdrop" onMouseDown={e=>{if(e.target===e.currentTarget)setRuntimeLogs(null);}}><div className="modal-card max-w-3xl"><div className="flex items-center justify-between border-b border-white/[.07] px-5 py-4"><div><h2 className="text-sm font-semibold">{runtimeLogs.appName} · Runtime logs</h2><p className="mt-1 text-[10px] text-slate-500">Fetched from your hosting API</p></div><button className="icon-btn" onClick={()=>setRuntimeLogs(null)}><X size={16}/></button></div><pre className="max-h-[65vh] overflow-auto whitespace-pre-wrap break-words p-5 font-mono text-[10px] leading-5 text-slate-300">{runtimeLogs.content}</pre></div></div>}
  </main>;
}

function ProjectRow({project,onDeploy,onOpen}:{project:Project;onDeploy:()=>void;onOpen:()=>void}){
  return <div className="flex flex-wrap items-center gap-3 px-5 py-4 transition hover:bg-white/[.02]"><div className="project-icon"><Code2 size={17}/></div><div className="min-w-0 flex-1"><div className="truncate text-xs font-semibold">{project.fullName}</div><div className="mt-1 text-[10px] text-slate-500">{project.private?"Private":"Public"} · {project.defaultBranch||"main"} · {project.status||"Not deployed"}</div></div><a href={"/projects/"+project.id} className="secondary-btn !px-3 !py-2"><ArrowUpRight size={13}/> Details</a><button className="secondary-btn !px-3 !py-2" onClick={onOpen}><Settings2 size={13}/> Configure</button><button className="primary-btn !px-3 !py-2" onClick={onDeploy}><Rocket size={13}/> Deploy</button></div>;
}
function PageSection({title,subtitle,action,children}:{title:string;subtitle:string;action?:ReactNode;children:ReactNode}){
  return <div className="animate-enter"><div className="mb-7 flex flex-wrap items-end justify-between gap-3"><div><h1 className="text-2xl font-semibold tracking-tight">{title}</h1><p className="mt-2 text-xs text-slate-500">{subtitle}</p></div>{action}</div>{children}</div>;
}
function Empty({title,body,onClick}:{title:string;body:string;onClick:()=>void}){
  return <div className="panel"><div className="empty-state"><div className="empty-icon"><Box size={22}/></div><h3>{title}</h3><p>{body}</p><button className="primary-btn mt-5" onClick={onClick}><Plus size={14}/> Add project</button></div></div>;
}
