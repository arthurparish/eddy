import readline from 'node:readline';
// Stdio transport only: every product call is handled by the real disposable Site MCP endpoint.
const endpoint=process.env.EDDY_QUALIFICATION_ORIGIN+'/api/mcp';
const input=readline.createInterface({input:process.stdin});
for await(const line of input){
  try{
    const rpc=JSON.parse(line);
    if(rpc.id===undefined)continue;
    const response=await fetch(endpoint,{method:'POST',headers:{Authorization:'Bearer '+process.env.EDDY_QUALIFICATION_TOKEN,'Content-Type':'application/json',Accept:'application/json, text/event-stream','MCP-Protocol-Version':'2025-11-25'},body:JSON.stringify(rpc)});
    const text=await response.text();
    const result=response.headers.get('content-type')?.includes('text/event-stream')?JSON.parse(text.split('\n').find(line=>line.startsWith('data: ')).slice(6)):JSON.parse(text);
    if(!response.ok)throw new Error(JSON.stringify(result));
    process.stdout.write(JSON.stringify(result)+'\n');
  }catch(error){let id=null;try{id=JSON.parse(line).id;}catch{}process.stdout.write(JSON.stringify({jsonrpc:'2.0',id,error:{code:-32603,message:String(error)}})+'\n');}
}
