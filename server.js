import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { existsSync, mkdirSync } from 'node:fs';
import { resolve, dirname, extname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { openStore, normalizeUid, hashPassword, verifyPassword } from './store.js';
import { DoorBridge } from './mqtt.js';

const root=dirname(fileURLToPath(import.meta.url));
if(process.env.SMARTDOOR_TEST!=='true' && existsSync(resolve(root,'.env')))process.loadEnvFile(resolve(root,'.env'));

function fail(message,status=400) {throw Object.assign(new Error(message),{status});}
function name(value) {
  if(typeof value!=='string' || !value.trim() || value.trim().length>40)fail('Isi nama pemilik, maksimal 40 karakter.');
  return value.trim();
}
function credentials(data) {
  if(typeof data.username!=='string' || !/^[a-zA-Z0-9._-]{3,40}$/.test(data.username))fail('Username harus 3–40 huruf, angka, titik, garis bawah, atau tanda hubung.');
  if(typeof data.password!=='string' || data.password.length<8 || data.password.length>128)fail('Password harus 8–128 karakter.');
}

export function createApp(config=process.env) {
  const path=config.DB_PATH || resolve(root,'data/door.db');
  if(path!==':memory:')mkdirSync(dirname(path),{recursive:true});
  const store=openStore(path), db=store.db;
  if(!db.prepare("SELECT id FROM users WHERE role='admin'").get()) {
    if(!config.ADMIN_USERNAME || !config.ADMIN_PASSWORD)fail('Atur ADMIN_USERNAME dan ADMIN_PASSWORD di .env sebelum menjalankan server.');
    db.prepare('INSERT INTO users(username,name,password_hash,role) VALUES(?,?,?,?)').run(config.ADMIN_USERNAME,config.ADMIN_NAME || 'Rico Firmansyah',hashPassword(config.ADMIN_PASSWORD),'admin');
  }
  let bridge=new DoorBridge(store,{...config,...store.settings()});
  bridge.start();
  const sessions=new Map(), attempts=new Map();
  const sweeper=setInterval(()=>{
    for(const [key,item] of sessions)if(item.expires<Date.now())sessions.delete(key);
    for(const [key,item] of attempts)if(item.until<Date.now())attempts.delete(key);
  },60000);sweeper.unref();
  const userId=(value)=>{
    if(value==null || value==='')return null;
    if(!Number.isSafeInteger(value) || !db.prepare('SELECT id FROM users WHERE id=?').get(value))fail('Akun pemilik tidak ditemukan.');
    return value;
  };
  const server=createServer(async(req,res)=>{
    const json=(status,data,headers={})=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store',...headers});res.end(JSON.stringify(data));};
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Referrer-Policy','same-origin');
    res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'");
    try {
      const url=new URL(req.url,'http://localhost');
      if(!url.pathname.startsWith('/api/')) {
        if(req.method!=='GET')return json(405,{error:'Metode tidak didukung.'});
        const pathname=decodeURIComponent(url.pathname);
        const file=resolve(root,'public','.'+(pathname==='/'?'/index.html':pathname));
        if(!file.startsWith(resolve(root,'public')+sep))return json(404,{error:'Tidak ditemukan.'});
        try {
          if(!(await stat(file)).isFile())return json(404,{error:'Tidak ditemukan.'});
          const types={'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8','.svg':'image/svg+xml','.png':'image/png','.woff2':'font/woff2'};
          res.writeHead(200,{'Content-Type':types[extname(file)] || 'application/octet-stream','Cache-Control':'no-cache'});
          return res.end(await readFile(file));
        } catch {return json(404,{error:'Tidak ditemukan.'});}
      }
      if(!['GET','POST','PATCH'].includes(req.method))return json(405,{error:'Metode tidak didukung.'});
      let data={};
      if(req.method!=='GET') {
        if(req.headers.origin && req.headers.origin!==`http://${req.headers.host}` && req.headers.origin!==`https://${req.headers.host}`)fail('Origin tidak diizinkan.',403);
        if(!req.headers['content-type']?.startsWith('application/json'))fail('Gunakan application/json.',415);
        const chunks=[];let bytes=0;
        for await(const chunk of req) {bytes+=chunk.length;if(bytes>8192)fail('Ukuran data terlalu besar.',413);chunks.push(chunk);}
        try {data=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{fail('JSON tidak valid.');}
        if(!data || typeof data!=='object' || Array.isArray(data))fail('Data tidak valid.');
      }
      const token=req.headers.cookie?.match(/(?:^|;\s*)smartdoor_session=([a-f0-9]{64})(?:;|$)/)?.[1];
      const session=sessions.get(token);
      const user=session?.expires>Date.now()?db.prepare('SELECT id,username,name,role FROM users WHERE id=?').get(session.userId):null;
      if(url.pathname==='/api/login' && req.method==='POST') {
        const ip=req.socket.remoteAddress;
        const attempt=attempts.get(ip);
        if(attempt?.until>Date.now() && attempt.count>=10)fail('Terlalu banyak percobaan. Coba lagi dalam 1 menit.',429);
        if(typeof data.username!=='string' || typeof data.password!=='string' || data.password.length>128)fail('Username atau password salah.',401);
        const account=db.prepare('SELECT * FROM users WHERE username=?').get(data.username);
        const valid=verifyPassword(data.password,account?.password_hash || dummyHash);
        if(!account || !valid) {
          attempts.set(ip,{count:attempt?.until>Date.now()?attempt.count+1:1,until:attempt?.until>Date.now()?attempt.until:Date.now()+60000});
          fail('Username atau password salah.',401);
        }
        attempts.delete(ip);
        if(token)sessions.delete(token);
        const next=randomBytes(32).toString('hex'),ttl=data.remember===true?604800:28800;
        sessions.set(next,{userId:account.id,expires:Date.now()+ttl*1000});
        return json(200,{ok:true},{'Set-Cookie':`smartdoor_session=${next}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${ttl}${config.COOKIE_SECURE==='true'?'; Secure':''}`});
      }
      if(!user)fail('Silakan login.',401);
      if(url.pathname==='/api/me')return json(200,user);
      if(url.pathname==='/api/logout' && req.method==='POST') {sessions.delete(token);return json(200,{ok:true},{'Set-Cookie':'smartdoor_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0'});}
      if(url.pathname==='/api/data' && req.method==='GET') {
        const where=user.role==='admin'?'':' WHERE user_id=?',args=user.role==='admin'?[]:[user.id];
        const cards=db.prepare('SELECT * FROM cards'+where+' ORDER BY created_at DESC,uid').all(...args);
        const history=user.role==='admin'?db.prepare('SELECT * FROM history ORDER BY id DESC LIMIT 4').all():db.prepare('SELECT * FROM history WHERE user_id=? ORDER BY id DESC LIMIT 4').all(user.id);
        const scope=user.role==='admin'?'':' AND user_id=?';
        const stats=db.prepare("SELECT COUNT(*) total,COALESCE(SUM(allowed=1),0) accepted,COALESCE(SUM(allowed=0),0) denied FROM history WHERE substr(at,1,10)=strftime('%Y-%m-%d','now','+7 hours')"+scope).get(...args);
        return json(200,{user,cards,history,stats,hardware:{...bridge.snapshot(),enrollment:user.role==='admin'?bridge.snapshot().enrollment:null}});
      }
      if(url.pathname==='/api/history' && req.method==='GET') {
        const conditions=[],args=[];
        if(user.role!=='admin'){conditions.push('user_id=?');args.push(user.id);}
        for(const [param,operator] of [['from','>='],['to','<=']]) {
          const value=url.searchParams.get(param);
          if(value){if(!/^\d{4}-\d{2}-\d{2}$/.test(value))fail('Tanggal tidak valid.');conditions.push(`substr(at,1,10) ${operator} ?`);args.push(value);}
        }
        const result=url.searchParams.get('result');
        if(result && !['0','1'].includes(result))fail('Hasil filter tidak valid.');
        if(result){conditions.push('allowed=?');args.push(Number(result));}
        const query=url.searchParams.get('q');
        if(query){conditions.push('(name LIKE ? OR uid LIKE ?)');args.push(`%${query.slice(0,80)}%`,`%${query.slice(0,80)}%`);}
        const where=conditions.length?' WHERE '+conditions.join(' AND '):'';
        const total=db.prepare('SELECT COUNT(*) n FROM history'+where).get(...args).n;
        const page=Math.max(1,Math.min(Math.ceil(total/8)||1,Number(url.searchParams.get('page'))||1));
        return json(200,{items:db.prepare('SELECT * FROM history'+where+' ORDER BY id DESC LIMIT 8 OFFSET ?').all(...args,(Math.floor(page)-1)*8),total,page:Math.floor(page),pages:Math.max(1,Math.ceil(total/8))});
      }
      if(user.role!=='admin')fail('Hanya administrator yang dapat melakukan tindakan ini.',403);
      if(url.pathname==='/api/users' && req.method==='GET')return json(200,db.prepare('SELECT id,username,name,role FROM users ORDER BY name').all());
      if(url.pathname==='/api/users' && req.method==='POST') {
        credentials(data);
        const result=db.prepare("INSERT INTO users(username,name,password_hash,role) VALUES(?,?,?,'user')").run(data.username,name(data.name),hashPassword(data.password));
        return json(201,{id:Number(result.lastInsertRowid)});
      }
      if(url.pathname==='/api/cards' && req.method==='POST') {
        store.addCard(data.uid,name(data.name),userId(data.user_id));return json(201,{ok:true});
      }
      if(url.pathname.startsWith('/api/cards/') && req.method==='PATCH') {
        const uid=normalizeUid(decodeURIComponent(url.pathname.slice(11)));
        const card=db.prepare('SELECT * FROM cards WHERE uid=?').get(uid);
        if(!card)fail('Kartu tidak ditemukan.',404);
        if(data.active!==undefined && typeof data.active!=='boolean')fail('Status kartu tidak valid.');
        db.prepare('UPDATE cards SET name=?,active=?,user_id=? WHERE uid=?').run(data.name===undefined?card.name:name(data.name),data.active===undefined?card.active:Number(data.active),data.user_id===undefined?card.user_id:userId(data.user_id),uid);
        return json(200,{ok:true});
      }
      if(url.pathname==='/api/scan' && req.method==='POST') {
        const decision=store.decision(normalizeUid(data.uid));store.log(decision.uid,decision.allowed,'simulation',null,decision.reason);
        return json(200,decision);
      }
      if(url.pathname==='/api/enroll' && req.method==='POST')return json(200,{id:bridge.beginEnrollment(name(data.name),userId(data.user_id))});
      if(url.pathname==='/api/enroll/cancel' && req.method==='POST'){bridge.cancelEnrollment();return json(200,{ok:true});}
      if(url.pathname==='/api/enroll/save' && req.method==='POST'){bridge.saveEnrollment(data.id);return json(201,{ok:true});}
      if(url.pathname==='/api/settings' && req.method==='GET') {
        const cfg=bridge.config;
        return json(200,{host:cfg.MQTT_HOST || '127.0.0.1',port:Number(cfg.MQTT_PORT || 1883),username:cfg.MQTT_USERNAME || '',prefix:bridge.prefix,tls:cfg.MQTT_TLS==='true',password_set:!!cfg.MQTT_PASSWORD,device_name:cfg.DEVICE_NAME || 'SmartDoor • Pintu utama'});
      }
      if(url.pathname==='/api/settings' && req.method==='POST') {
        if(typeof data.host!=='string' || !/^[a-zA-Z0-9.:-]{1,253}$/.test(data.host))fail('Alamat broker tidak valid.');
        if(!Number.isInteger(data.port) || data.port<1 || data.port>65535)fail('Port tidak valid.');
        if(typeof data.prefix!=='string' || !/^[a-zA-Z0-9/_-]{1,120}$/.test(data.prefix))fail('Topik MQTT tidak valid.');
        if(typeof data.username!=='string' || data.username.length>100 || typeof data.password!=='string' || data.password.length>256 || typeof data.tls!=='boolean')fail('Kredensial MQTT tidak valid.');
        if(typeof data.device_name!=='string' || !data.device_name.trim() || data.device_name.length>80)fail('Nama perangkat tidak valid.');
        const cfg={...bridge.config,MQTT_HOST:data.host,MQTT_PORT:data.port,MQTT_PREFIX:data.prefix,MQTT_USERNAME:data.username,MQTT_PASSWORD:data.password || bridge.config.MQTT_PASSWORD,MQTT_TLS:String(data.tls),DEVICE_NAME:data.device_name.trim()};
        db.exec('BEGIN');try {for(const key of ['MQTT_HOST','MQTT_PORT','MQTT_PREFIX','MQTT_USERNAME','MQTT_PASSWORD','MQTT_TLS','DEVICE_NAME'])db.prepare('INSERT OR REPLACE INTO settings VALUES(?,?)').run(key,JSON.stringify(cfg[key]??''));db.exec('COMMIT');}catch(error){db.exec('ROLLBACK');throw error;}
        bridge.cancelEnrollment();bridge.close();bridge=new DoorBridge(store,cfg);bridge.start();return json(200,{ok:true});
      }
      if(url.pathname==='/api/mqtt/reconnect' && req.method==='POST'){bridge.client?.reconnect();return json(200,{ok:true,connected:bridge.connected});}
      if(url.pathname==='/api/maintenance' && req.method==='GET')return json(200,bridge.maintenance());
      if(url.pathname==='/api/maintenance/clear' && req.method==='POST'){bridge.clearMaintenance();return json(200,{ok:true});}
      return json(404,{error:'Tidak ditemukan.'});
    } catch(error) {
      const duplicate=String(error.message).includes('UNIQUE constraint');
      const invalid=error.message?.startsWith('UID ');
      const status=duplicate?409:error.status || (invalid?400:500);
      if(status===500)console.error('Request gagal:',error.message);
      json(status,{error:duplicate?'Kartu atau username sudah terdaftar.':status===500?'Permintaan gagal. Periksa koneksi dan data masukan.':error.message});
    }
  });
  const dummyHash=hashPassword(randomBytes(32).toString('hex'));
  server.on('close',()=>{clearInterval(sweeper);bridge.close();db.close();});
  return {server,store,get bridge(){return bridge;}};
}

if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const app=createApp();
  app.server.listen(Number(process.env.PORT || 3001),process.env.HOST || '127.0.0.1',()=>console.log(`SmartDoor: http://localhost:${app.server.address().port}`));
  app.server.on('error',error=>{console.error('Server gagal:',error.message);app.bridge.close();process.exitCode=1;});
  for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>app.server.close());
}
