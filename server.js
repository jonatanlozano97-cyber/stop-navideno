// Stop Navideño - Liceos del Ejército Nacional. Sin dependencias: solo Node 18+.
const http=require('http'),fs=require('fs'),path=require('path'),crypto=require('crypto'),os=require('os');
const PORT=process.env.PORT||3000, PUBLIC_URL=process.env.PUBLIC_URL||'';
const HOST_KEY=process.env.HOST_KEY||crypto.randomBytes(4).toString('hex');
const CATS=['Nombre','Apellido','Ciudad','Fruta','Color','Animal','Palabra navideña inventada'];
const ROUNDS=+process.env.ROUNDS||10, CAT_MS=(+process.env.CAT_SECONDS||15)*1000, INTRO_MS=4000, AUTO_NEXT_MS=20000;
const LETTERS='ABCDEFGHJLMNOPRSTUV'.split('');
const MAX_PLAYERS=100;
const norm=s=>String(s||'').normalize('NFD').replace(/[̀-ͯ]/g,'').toLowerCase().replace(/[^a-z0-9ñ ]/g,'').trim().replace(/\s+/g,' ');
const G={phase:'lobby',round:-1,cat:-1,letters:[],deadline:0,players:new Map(),answers:{},timer:null,roundPts:{}};
const sockets=new Set();
// ---------- WebSocket mínimo ----------
function accept(key){return crypto.createHash('sha1').update(key+'258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')}
function frame(str){const b=Buffer.from(str);const n=b.length;let h;if(n<126)h=Buffer.from([0x81,n]);else if(n<65536){h=Buffer.alloc(4);h[0]=0x81;h[1]=126;h.writeUInt16BE(n,2)}else{h=Buffer.alloc(10);h[0]=0x81;h[1]=127;h.writeBigUInt64BE(BigInt(n),2)}return Buffer.concat([h,b])}
function send(s,o){if(s.destroyed||!s.writable)return;try{s.write(frame(JSON.stringify(o)))}catch(e){}}
function parse(s,buf){s.buf=Buffer.concat([s.buf,buf]);if(s.buf.length>65536){s.destroy();return}
 while(s.buf.length>=2){const b=s.buf;const op=b[0]&15;let len=b[1]&127,off=2;
  if(len===126){if(b.length<4)return;len=b.readUInt16BE(2);off=4}else if(len===127){if(b.length<10)return;len=Number(b.readBigUInt64BE(2));off=10}
  if(!(b[1]&128)){s.destroy();return} if(b.length<off+4+len)return;
  const mask=b.slice(off,off+4);const data=Buffer.from(b.slice(off+4,off+4+len));for(let i=0;i<len;i++)data[i]^=mask[i&3];
  s.buf=b.slice(off+4+len);
  if(op===8){s.end();return} if(op===9){s.write(Buffer.concat([Buffer.from([0x8A,data.length]),data]));continue}
  if(op===1){try{onMsg(s,JSON.parse(data.toString()))}catch(e){}}}}
// ---------- Juego ----------
const now=()=>Date.now();
function connected(){return [...G.players.values()].filter(p=>p.sock&&!p.sock.destroyed)}
function ranking(){return [...G.players.values()].map(p=>({id:p.id,name:p.name,pts:p.pts,time:p.time,on:!!(p.sock&&!p.sock.destroyed)})).sort((a,b)=>b.pts-a.pts||a.time-b.time||a.name.localeCompare(b.name)).map((p,i)=>({...p,rank:i+1}))}
function pub(){return {t:'state',phase:G.phase,round:G.round,rounds:ROUNDS,cat:G.cat,catName:CAT_NAMES(),cats:CATS,letter:G.letters[G.round]||'',deadline:G.deadline,now:now(),count:connected().length,canNext:G.phase==='results'}}
function CAT_NAMES(){return G.cat>=0?CATS[G.cat]:''}
function broadcast(){const st=pub(),rk=ranking();for(const s of sockets){
  if(s.role==='host'){send(s,{...st,ranking:rk,players:rk.filter(p=>p.on).map(p=>p.name),roundPts:G.roundPts})}
  else if(s.pid){const p=G.players.get(s.pid);if(!p)continue;const me=rk.find(x=>x.id===p.id);
   const a=(G.answers[G.round]||{})[p.id]||{};send(s,{...st,me:{name:p.name,pts:p.pts,rank:me&&me.rank,of:rk.length,locked:!!(a[G.cat]&&a[G.cat].final),text:(a[G.cat]&&a[G.cat].text)||'',last:G.roundPts[p.id]},top3:rk.slice(0,3)})}}}
function clear(){clearTimeout(G.timer)}
function startGame(){if(G.phase!=='lobby'&&G.phase!=='final')return;for(const p of G.players.values()){p.pts=0;p.time=0}
 G.answers={};G.roundPts={};G.letters=[...LETTERS].sort(()=>Math.random()-.5).slice(0,ROUNDS);G.round=-1;nextRound()}
function nextRound(){clear();G.round++;if(G.round>=ROUNDS){G.phase='final';G.cat=-1;G.deadline=0;broadcast();return}
 G.phase='intro';G.cat=-1;G.roundPts={};G.answers[G.round]={};G.deadline=now()+INTRO_MS;broadcast();G.timer=setTimeout(()=>startCat(0),INTRO_MS)}
function startCat(i){clear();G.phase='cat';G.cat=i;G.deadline=now()+CAT_MS;G.catStart=now();broadcast();G.timer=setTimeout(endCat,CAT_MS+400)}
function endCat(){clear();if(G.cat+1<CATS.length)startCat(G.cat+1);else score()}
function score(){const A=G.answers[G.round],L=norm(G.letters[G.round]);G.roundPts={};
 for(let c=0;c<CATS.length;c++){const valid={},counts={};
  for(const [pid,a] of Object.entries(A)){const x=a[c];if(!x)continue;const n=norm(x.text);
   const ok=c===CATS.length-1?n.length>=2:(n.length>=2&&n.startsWith(L));if(!ok)continue;valid[pid]=n;counts[n]=(counts[n]||0)+1}
  for(const [pid,n] of Object.entries(valid)){const p=G.players.get(pid);if(!p)continue;const pts=counts[n]===1?10:5;p.pts+=pts;p.time+=A[pid][c].t;G.roundPts[pid]=(G.roundPts[pid]||0)+pts}}
 G.phase='results';G.cat=-1;G.deadline=now()+AUTO_NEXT_MS;broadcast();G.timer=setTimeout(nextRound,AUTO_NEXT_MS)}
function onMsg(s,m){
 if(m.t==='hello'){if(m.role==='host'){const lo=['127.0.0.1','::1','::ffff:127.0.0.1'].includes(s.remoteAddress);if(lo||m.key===HOST_KEY){s.role='host';sockets.add(s);broadcast()}else send(s,{t:'denied'});return}
  sockets.add(s);const p=m.token&&G.players.get(m.token);if(p){p.sock=s;s.pid=p.id}broadcast();return}
 if(m.t==='join'){let name=String(m.name||'').replace(/[<>]/g,'').trim().slice(0,24);if(!name||!m.token||String(m.token).length>40)return;
  let p=G.players.get(m.token);if(!p){if(G.players.size>=MAX_PLAYERS)return send(s,{t:'full'});
   let n=name,k=2;const names=new Set([...G.players.values()].map(x=>norm(x.name)));while(names.has(norm(n)))n=name+' '+k++;
   p={id:m.token,name:n,pts:0,time:0};G.players.set(p.id,p)}p.sock=s;s.pid=p.id;broadcast();return}
 if(s.role==='host'){if(m.t==='start')startGame();else if(m.t==='next'&&G.phase==='results')nextRound();else if(m.t==='reset'){clear();G.phase='lobby';G.round=-1;G.cat=-1;for(const p of G.players.values()){p.pts=0;p.time=0}G.answers={};broadcast()}
  else if(m.t==='kick'){const p=[...G.players.values()].find(x=>x.name===m.name);if(p){G.players.delete(p.id);if(p.sock)send(p.sock,{t:'kicked'});}broadcast()}return}
 if(m.t==='ans'&&G.phase==='cat'&&s.pid&&m.cat===G.cat&&now()<=G.deadline+700){const A=G.answers[G.round];const a=A[s.pid]=A[s.pid]||{};
  if(a[G.cat]&&a[G.cat].final)return;a[G.cat]={text:String(m.text||'').slice(0,40),t:Math.max(0,now()-G.catStart),final:!!m.final};
  if(m.final){send(s,{t:'ok'});const on=connected();if(on.length&&on.every(p=>{const x=A[p.id];return x&&x[G.cat]&&x[G.cat].final})){clear();G.timer=setTimeout(endCat,600)}}}}
// ---------- HTTP ----------
function lan(){for(const l of Object.values(os.networkInterfaces()))for(const i of l)if(i.family==='IPv4'&&!i.internal)return i.address;return'localhost'}
const MIME={'.html':'text/html;charset=utf-8','.js':'text/javascript','.css':'text/css','.png':'image/png','.jpg':'image/jpeg','.svg':'image/svg+xml'};
const srv=http.createServer((q,r)=>{let u=decodeURIComponent(q.url.split('?')[0]);
 if(u==='/info'){r.setHeader('content-type','application/json');const h=q.headers.host||'';const local=/^(localhost|127\.|\[::1\])/.test(h);return r.end(JSON.stringify({url:PUBLIC_URL||(local?`http://${lan()}:${PORT}/`:`${q.headers['x-forwarded-proto']||'https'}://${h}/`),hostKey:HOST_KEY}))}
 if(u==='/')u='/index.html';if(u==='/host')u='/host.html';
 const f=path.join(__dirname,'public',path.normalize(u).replace(/^(\.\.[\/\\])+/,''));
 if(!f.startsWith(path.join(__dirname,'public')))return r.writeHead(403).end();
 fs.readFile(f,(e,d)=>{if(e)return r.writeHead(404).end('No encontrado');r.writeHead(200,{'content-type':MIME[path.extname(f)]||'application/octet-stream','cache-control':'no-cache'});r.end(d)})});
srv.on('upgrade',(q,s)=>{const k=q.headers['sec-websocket-key'];if(!k)return s.destroy();
 s.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: '+accept(k)+'\r\n\r\n');
 s.buf=Buffer.alloc(0);s.setNoDelay(true);s.on('data',d=>parse(s,d));
 const gone=()=>{sockets.delete(s);if(s.pid){const p=G.players.get(s.pid);if(p&&p.sock===s)p.sock=null}clearInterval(s.hb)};s.on('close',gone);s.on('error',gone)});
setInterval(()=>{if(G.phase==='lobby')broadcast()},4000);
srv.listen(PORT,()=>{console.log(`\n  STOP NAVIDEÑO listo.\n  Proyector (anfitrión): http://localhost:${PORT}/host\n  Jugadores (red local): http://${lan()}:${PORT}/\n  Clave de anfitrión remoto: ${HOST_KEY}\n`)});
