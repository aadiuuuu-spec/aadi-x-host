import { NextRequest, NextResponse } from "next/server";
import { unzipSync } from "fflate";
import { getGitHubToken } from "@/lib/session";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const MAX_ARCHIVE = 20 * 1024 * 1024;
const MAX_UNPACKED = 50 * 1024 * 1024;
const MAX_FILES = 100;
function cleanPath(path:string) {
  const p=path.replace(/\\/g,"/");
  if (!p || p.startsWith("/") || /^[a-zA-Z]:/.test(p) || p.split("/").some(s=>s===".." || s==="." || !s)) return null;
  if (p.split("/").some(s=>[".git","node_modules",".next","dist","build"].includes(s))) return null;
  if (/(^|\/)(\.env($|\.)|id_rsa|id_ed25519|\.npmrc|\.pypirc)(\/|$)/i.test(p)) return null;
  return p;
}
export async function POST(request:NextRequest) {
  const token=await getGitHubToken();
  if(!token) return NextResponse.json({error:"Connect GitHub first."},{status:401});
  const form=await request.formData();
  const file=form.get("file");
  if(!(file instanceof File)) return NextResponse.json({error:"Choose a ZIP archive."},{status:400});
  if(file.size>MAX_ARCHIVE) return NextResponse.json({error:"ZIP exceeds the 20 MB upload limit."},{status:413});
  if(!file.name.toLowerCase().endsWith(".zip")) return NextResponse.json({error:"Only .zip archives are accepted."},{status:415});
  let entries:Record<string,Uint8Array>;
  try { entries=unzipSync(new Uint8Array(await file.arrayBuffer())); } catch { return NextResponse.json({error:"The ZIP archive is invalid or encrypted."},{status:400}); }
  const files=Object.entries(entries).filter(([path,bytes])=>!path.endsWith("/") && bytes.length>0);
  if(files.length===0 || files.length>MAX_FILES) return NextResponse.json({error:"Archive must contain between 1 and 100 files."},{status:400});
  let total=0;
  const safe:{path:string;bytes:Uint8Array}[]=[];
  for(const [raw,bytes] of files) {
    const path=cleanPath(raw);
    if(!path) return NextResponse.json({error:`Unsafe or unsupported archive path: ${raw.slice(0,100)}`},{status:400});
    total+=bytes.length;
    if(total>MAX_UNPACKED) return NextResponse.json({error:"Unpacked archive exceeds the 50 MB limit."},{status:413});
    safe.push({path,bytes});
  }
  const base=(file.name.replace(/\.zip$/i,"").toLowerCase().replace(/[^a-z0-9._-]+/g,"-").replace(/^-+|-+$/g,"").slice(0,70)||"imported-project");
  const create=await fetch("https://api.github.com/user/repos",{method:"POST",headers:{Authorization:`Bearer ${token}`,Accept:"application/vnd.github+json","X-GitHub-Api-Version":"2022-11-28","Content-Type":"application/json"},body:JSON.stringify({name:base,private:true,auto_init:false,description:"Imported by Aadi X Host"})});
  const repo=await create.json();
  if(!create.ok) return NextResponse.json({error:repo.message||"Could not create private GitHub repository. The repository name may already exist or OAuth scope may be insufficient."},{status:create.status});
  let completed=0;
  for(const item of safe) {
    const path=item.path.split("/").map(encodeURIComponent).join("/");
    const body:{message:string;content:string;branch?:string}={message:`Import ${item.path}`,content:Buffer.from(item.bytes).toString("base64")};
    if(completed>0) body.branch=repo.default_branch||"main";
    const put=await fetch(`https://api.github.com/repos/${repo.full_name}/contents/${path}`,{method:"PUT",headers:{Authorization:`Bearer ${token}`,Accept:"application/vnd.github+json","X-GitHub-Api-Version":"2022-11-28","Content-Type":"application/json"},body:JSON.stringify(body)});
    if(!put.ok) {
      const failure=await put.json().catch(()=>({}));
      return NextResponse.json({error:`Repository created, but upload stopped at ${item.path}: ${failure.message||put.statusText}`,repository:repo.full_name,uploaded:completed},{status:502});
    }
    completed++;
  }
  return NextResponse.json({ok:true,repository:{fullName:repo.full_name,name:repo.name,private:repo.private,url:repo.html_url,defaultBranch:repo.default_branch},uploaded:completed});
}
