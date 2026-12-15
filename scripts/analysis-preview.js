'use strict';
// Local, authentication-free host for the same editor used by the main app.
const http=require('node:http'),fs=require('node:fs'),path=require('node:path');
const G=require('../game');
const root=path.resolve(__dirname,'..');
const mime={'.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.html':'text/html; charset=utf-8','.json':'application/json; charset=utf-8','.png':'image/png','.svg':'image/svg+xml'};
function createServer(){
  return http.createServer((req,res)=>{
    const url=new URL(req.url,'http://127.0.0.1');
    if(req.method!=='GET'){res.writeHead(405);res.end();return;}
    if(url.pathname==='/preview/setup'){
      const name=url.searchParams.get('name')||'original';
      const files={original:'original_setup.json',new:'new_setup.json'};
      if(!Object.hasOwn(files,name)){res.writeHead(404);res.end();return;}
      const setup=JSON.parse(fs.readFileSync(path.join(root,files[name]),'utf8'));G.validateSetup(setup);
      res.writeHead(200,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify(G.freshState(setup)));return;
    }
    let file;
    if(url.pathname==='/')file=path.join(root,'public','analysis-board.html');
    else if(url.pathname==='/analysis/game.js')file=path.join(root,'game.js');
    else if(/^\/analysis\/(rules|evaluate|search|tactics|neural|learned-bot)\.js$/.test(url.pathname))file=path.join(root,'engine',path.basename(url.pathname));
    else{
      let decoded;try{decoded=decodeURIComponent(url.pathname);}catch{res.writeHead(400);res.end();return;}
      file=path.resolve(root,'public','.'+decoded);
      if(!file.startsWith(path.join(root,'public')+path.sep)){res.writeHead(404);res.end();return;}
    }
    fs.readFile(file,(error,data)=>{
      if(error){res.writeHead(404);res.end('Not found');return;}
      res.writeHead(200,{'content-type':mime[path.extname(file)]||'application/octet-stream','cache-control':'no-store','x-content-type-options':'nosniff'});res.end(data);
    });
  });
}
if(require.main===module){
  const server=createServer(),port=Number(process.env.ANALYSIS_PREVIEW_PORT)||8787;
  server.listen(port,'127.0.0.1',()=>console.log('Contact analysis preview: http://127.0.0.1:'+server.address().port));
}
module.exports={createServer};
