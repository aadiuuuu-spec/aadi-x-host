import { NextRequest, NextResponse } from "next/server";
import { unzipSync } from "fflate";
import { getGitHubToken, isApiError, requireUser } from "@/lib/auth";
import { jsonError } from "@/lib/errors";
import { remainingProjectSlots } from "@/lib/projects";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
const MAX_ARCHIVE = 4 * 1024 * 1024;
const MAX_UNPACKED = 10 * 1024 * 1024;
const MAX_FILES = 50;
type GitHubRepo = {full_name:string;name:string;private:boolean;html_url:string;default_branch?:string};
type GitHubRef = {object:{sha:string}};
type GitHubCommit = {sha:string;tree:{sha:string}};
type GitHubBlob = {sha:string};
type GitHubTree = {sha:string};
function cleanPath(path:string) {
  const p=path.replace(/\\/g,"/");
  if (!p || p.startsWith("/") || /^[a-zA-Z]:/.test(p) || p.split("/").some(s=>s===".." || s==="." || !s)) return null;
  if (p.split("/").some(s=>[".git","node_modules",".next","dist","build"].includes(s))) return null;
  const base=p.split("/").pop()||"";
  if (/^\.env/i.test(base) || /^(id_rsa|id_ed25519|credentials\.(json|yml|yaml)|secrets?\..*)$/i.test(base) || /\.(pem|key|p12|pfx|keystore)$/i.test(base) || [".npmrc",".pypirc"].includes(base)) return null;
  return p;
}
class GitHubApiError extends Error {
  status: number;
  constructor(message:string,status:number){super(message);this.status=status;}
}
async function github<T>(token:string,path:string,method="GET",body?:unknown):Promise<T>{
  const base=(process.env.GITHUB_API_BASE||"https://api.github.com").replace(/\/+$/,"");
  const response=await fetch(`${base}${path}`,{method,headers:{Authorization:`Bearer ${token}`,Accept:"application/vnd.github+json","X-GitHub-Api-Version":"2022-11-28","Content-Type":"application/json"},body:body?JSON.stringify(body):undefined,cache:"no-store"});
  const data=await response.json().catch(()=>({}));
  if(!response.ok) throw new GitHubApiError(data.message||`GitHub API returned ${response.status}`,response.status);
  return data as T;
}
async function parallel<T,R>(items:T[],limit:number,fn:(item:T)=>Promise<R>):Promise<R[]>{
  const out:R[]=[];let index=0;
  const workers=Array.from({length:Math.min(limit,items.length)},async()=>{while(index<items.length){const current=index++;out[current]=await fn(items[current]);}});
  await Promise.all(workers);return out;
}
export async function POST(request:NextRequest) {
  const user=await requireUser();
  if(isApiError(user)) return user;
  const token=await getGitHubToken(user.id);
  if(!token) return jsonError("Connect GitHub first.",401);
  const slots=await remainingProjectSlots(user.id,user.plan);
  if(slots.remaining<=0) return jsonError(`Project limit reached for your plan (${slots.limits.maxApps} projects).`,429);
  const form=await request.formData();
  const file=form.get("file");
  if(!(file instanceof File)) return NextResponse.json({error:"Choose a ZIP archive."},{status:400});
  if(file.size>MAX_ARCHIVE) return NextResponse.json({error:"ZIP exceeds the 4 MB serverless upload limit."},{status:413});
  if(!file.name.toLowerCase().endsWith(".zip")) return NextResponse.json({error:"Only .zip archives are accepted."},{status:415});
  let entries:Record<string,Uint8Array>;
  try { entries=unzipSync(new Uint8Array(await file.arrayBuffer())); } catch { return NextResponse.json({error:"The ZIP archive is invalid or encrypted."},{status:400}); }
  const files=Object.entries(entries).filter(([path])=>!path.endsWith("/"));
  if(files.length===0 || files.length>MAX_FILES) return NextResponse.json({error:"Archive must contain between 1 and 50 files."},{status:400});
  let total=0;
  const safe:{path:string;bytes:Uint8Array}[]=[];
  for(const [raw,bytes] of files) {
    const path=cleanPath(raw);
    if(!path) return NextResponse.json({error:`Unsafe or unsupported archive path: ${raw.slice(0,100)}`},{status:400});
    total+=bytes.length;
    if(total>MAX_UNPACKED) return NextResponse.json({error:"Unpacked archive exceeds the 10 MB limit."},{status:413});
    safe.push({path,bytes});
  }
  const base=(file.name.replace(/\.zip$/i,"").toLowerCase().replace(/[^a-z0-9._-]+/g,"-").replace(/^-+|-+$/g,"").slice(0,70)||"imported-project");
  let repository:GitHubRepo|null=null;
  try {
    const createdRepository=await github<GitHubRepo>(token,"/user/repos","POST",{name:base,private:true,auto_init:true,description:"Imported by Aadi X Host"});
    repository=createdRepository;
    const fullName=createdRepository.full_name;
    const branch=createdRepository.default_branch||"main";
    const ref=await github<GitHubRef>(token,`/repos/${fullName}/git/ref/heads/${branch}`);
    const parent=ref.object.sha;
    const commit=await github<GitHubCommit>(token,`/repos/${fullName}/git/commits/${parent}`);
    const blobs=await parallel(safe,5,async item=>{
      const blob=await github<GitHubBlob>(token,`/repos/${fullName}/git/blobs`,"POST",{content:Buffer.from(item.bytes).toString("base64"),encoding:"base64"});
      return {path:item.path,mode:"100644",type:"blob",sha:blob.sha};
    });
    const tree=await github<GitHubTree>(token,`/repos/${fullName}/git/trees`,"POST",{base_tree:commit.tree.sha,tree:blobs});
    const nextCommit=await github<GitHubCommit>(token,`/repos/${fullName}/git/commits`,"POST",{message:"Import project ZIP via Aadi X Host",tree:tree.sha,parents:[parent]});
    await github(token,`/repos/${fullName}/git/refs/heads/${branch}`,"PATCH",{sha:nextCommit.sha});
    return NextResponse.json({ok:true,repository:{fullName:repository.full_name,name:repository.name,private:repository.private,url:repository.html_url,defaultBranch:branch},uploaded:safe.length,commit:nextCommit.sha});
  } catch(error) {
    const message=error instanceof Error?error.message:"ZIP import failed.";
    const githubStatus=error instanceof GitHubApiError?error.status:0;
    const status=githubStatus===422?409:502;
    return NextResponse.json({error:repository?.full_name?`Repository ${repository.full_name} was created, but source import failed: ${message}`:message,repository:repository?.full_name||null},{status});
  }
}
