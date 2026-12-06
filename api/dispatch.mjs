import server from '../server.mjs';
const allowed=new Set(["course","course-search","catalog","coverage","health","analytics"]);
export default async function handler(req,res){
 const url=new URL(req.url,'http://localhost');
 const original=url.pathname.slice('/api/'.length);
 const target=allowed.has(original)?original:url.searchParams.get('__cw_endpoint');
 if(!allowed.has(target)){res.statusCode=404;res.setHeader('Cache-Control','no-store');return res.end('Not found')}
 url.searchParams.delete('__cw_endpoint');
 req.url='/api/'+target+url.search;
 // Wait until the Node handler finishes, including asynchronous analytics/fallbacks.
 await new Promise((resolve,reject)=>{
  res.once('finish',resolve);res.once('close',resolve);res.once('error',reject);
  server.emit('request',req,res);
 });
}
