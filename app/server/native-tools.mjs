const object=(properties,required)=>({type:'object',properties,required,additionalProperties:false});
const text=maxLength=>({type:'string',maxLength});
export const nativeToolSpecs=[
 {type:'function',name:'list_files',description:'List files in your own application workspace. This does not grant a read or write capability.',inputSchema:object({path:text(256)},['path'])},
 {type:'function',name:'kb_search',description:'Search the shared project knowledgebase. Seed documents are explicitly project fixtures.',inputSchema:object({query:text(256)},['query'])},
 {type:'function',name:'kb_read',description:'Read a shared knowledgebase document with its current hash and revision.',inputSchema:object({id:text(80)},['id'])},
 {type:'function',name:'kb_submit_revision',description:'Create a pending shared-document revision proposal. An administrator must approve the exact hash-bound proposal; this tool never modifies the knowledgebase.',inputSchema:object({id:text(80),expectedSha256:text(64),expectedRevision:{type:'integer',minimum:1},content:text(65536),reason:text(1000)},['id','expectedSha256','content','reason'])},
 {type:'function',name:'propose_task',description:'Create a pending follow-up write-spec proposal. The user must confirm it; this tool never dispatches or approves it.',inputSchema:object({workflow:{type:'string',enum:['write-spec']},params:object({text:text(2000)},['text']),reason:text(1000)},['workflow','params','reason'])}
];
export function createParentToolHandler(getApplication){return async(call,context)=>{const app=getApplication();if(!app || !nativeToolSpecs.some(spec=>spec.name===call.tool))throw Object.assign(new Error('Parent tool is unavailable'),{code:'PARENT_TOOL_UNAVAILABLE'});const result=await app.handleTool(context,call.tool,call.arguments);return {success:true,contentItems:[{type:'inputText',text:JSON.stringify(result)}]};};}
