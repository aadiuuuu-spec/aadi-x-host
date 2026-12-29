import { NextRequest, NextResponse } from "next/server";
import { getGitHubToken } from "@/lib/session";
export const dynamic = "force-dynamic";
function slug(value:string){return value.toLowerCase().replace(/[^a-z0-9-]+/g,"-").replace(/^-+|-+$/g,"").slice(0,52)||"project";}
async function vercel(path:string,method:string,body?:unknown){
 const token=process.env.VERCEL_TOKEN;
 if(!token) throw new Error("VERCEL_TOKEN is not configured on the server.");
 const team=process.env.VERCEL_TEAM_ID;
 const url=new URL(`https://api.vercel.com${path}`);
 if(team) url.searchParams.set("teamId",team);
 const response=await fetch(url,{method,headers:{Authorization:`Bearer ${token}`,Accept:"application/json","Content-Type":"application/json"},body:body?JSON.stringify(body):undefined,cache:"no-store"});
 const data=await response.json().catch(()=>({}));
 if(!response.ok) throw new Error(data.error?.message||data.message||`Vercel API returned ${response.status}`);
 return data;
}
export async function POST(request:NextRequest){
 const token=await getGitHubToken();
 if(!token) return NextResponse.json({error:"Owner GitHub session required."},{status:401});
 const body=await request.json().catch(()=>null) as {repository?:string;framework?:string;rootDirectory?:string}|null;
 const fullName=body?.repository||"";
 if(!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(fullName)) return NextResponse.json({error:"Use a GitHub repository in owner/name format."},{status:400});
 if(!process.env.VERCEL_TOKEN) return NextResponse.json({error:"Add VERCEL_TOKEN to this Vercel project's server environment. No provider token is stored in the browser."},{status:503});
 const gh=await fetch(`https://api.github.com/repos/${fullName}`,{headers:{Authorization:`Bearer ${token}`,Accept:"application/vnd.github+json","X-GitHub-Api-Version":"2022-11-28"},cache:"no-store"});
 if(!gh.ok) return NextResponse.json({error:"GitHub could not verify this repository with the connected account."},{status:gh.status});
 const repo=await gh.json() as {full_name:string;name:string;default_branch:string;private:boolean;html_url:string};
 const projectName=slug(repo.name);
 try{
  const project=await vercel("/v11/projects","POST",{name:projectName,gitRepository:{type:"github",repo:repo.full_name},...(body?.framework?{framework:body.framework}:{}),...(body?.rootDirectory?{rootDirectory:body.rootDirectory}:{})});
  return NextResponse.json({ok:true,project:{id:project.id,name:project.name},deployment:"Git integration connected; Vercel will build the production branch automatically.",dashboardUrl:`https://vercel.com/dashboard`});
 }catch(error){
  const message=error instanceof Error?error.message:"Deployment provider failed.";
  const lower=message.toLowerCase();
  const status=lower.includes("already exists")||lower.includes("already been taken")?409:lower.includes("not configured")?503:400;
  return NextResponse.json({error:lower.includes("github integration")||lower.includes("install the github")?"Vercel cannot access this repository yet. Grant the Vercel GitHub App access to it, then retry.":message},{status});
 }
}
