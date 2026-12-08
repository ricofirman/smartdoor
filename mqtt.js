import mqtt from 'mqtt';
import { randomBytes } from 'node:crypto';
import { normalizeUid } from './store.js';

const unavailable=message=>Object.assign(new Error(message),{status:409});

export class DoorBridge {
  constructor(store,config) {
    this.store=store; this.config=config; this.prefix=config.MQTT_PREFIX || 'smartdoor/door1';
    this.connected=false; this.lastSeen=0; this.device={}; this.enrollment=null; this.error='Broker MQTT belum terhubung.';
    this.lastRfid=null; this.sensorEvents=[];
  }
  start() {
    if(this.config.MQTT_ENABLED==='false') { this.error='MQTT dinonaktifkan.'; return; }
    const client=mqtt.connect({host:this.config.MQTT_HOST || '127.0.0.1',port:Number(this.config.MQTT_PORT || 1883),
      protocol:this.config.MQTT_TLS==='true'?'mqtts':'mqtt',username:this.config.MQTT_USERNAME,password:this.config.MQTT_PASSWORD,
      clientId:`smartdoor-node-${randomBytes(4).toString('hex')}`,reconnectPeriod:3000,connectTimeout:5000});
    this.client=client;
    client.on('connect',()=>{
      this.connected=true;this.error='';
      client.subscribe(['state','availability','access/request','access/event','enroll/event','sensor/rfid'].map(s=>`${this.prefix}/${s}`),{qos:1},error=>{
        if(error) {this.connected=false; this.error='Gagal berlangganan topik MQTT.';}
      });
    });
    client.on('close',()=>{this.connected=false;this.lastSeen=0;this.error='Broker terputus; mencoba kembali.';});
    client.on('error',()=>{this.error='Koneksi MQTT gagal. Periksa broker dan konfigurasi.';});
    client.on('message',(topic,payload,packet)=>this.receive(topic,payload,packet));
  }
  close() {this.client?.end(true);this.connected=false;this.lastSeen=0;}
  publish(suffix,data) {
    if(!this.connected || !this.client) throw unavailable('Broker MQTT belum terhubung.');
    this.client.publish(`${this.prefix}/${suffix}`,JSON.stringify(data),{qos:1,retain:false},error=>{
      if(error)this.error='Pengiriman MQTT gagal.';
    });
  }
  snapshot() {
    const online=this.connected && Date.now()-this.lastSeen<16000;
    let enrollment=null;
    if(this.enrollment) {
      const {deadline,...item}=this.enrollment;
      enrollment={...item,remaining:Math.max(0,Math.ceil((deadline-Date.now())/1000))};
      if(!enrollment.remaining && ['waiting','captured'].includes(item.status))enrollment.status='expired';
    }
    return {online,broker_connected:this.connected,device:online?this.device:{},enrollment,error:this.error,last_seen:this.lastSeen || null};
  }
  beginEnrollment(name,userId=null) {
    if(!this.snapshot().online)throw unavailable('ESP32 belum online. Periksa Wi-Fi, broker, dan firmware.');
    if(!this.device.door_closed || !this.device.locked || this.device.alarm)throw unavailable('Tutup dan kunci pintu sebelum mendaftarkan kartu.');
    if(this.enrollment?.deadline>Date.now() && ['waiting','captured'].includes(this.enrollment.status))throw unavailable('Pendaftaran lain masih berlangsung.');
    const id=randomBytes(12).toString('hex');
    this.publish('enroll/command',{action:'start',id,ttl:60});
    this.enrollment={id,name,user_id:userId,uid:'',status:'waiting',deadline:Date.now()+60000};
    return id;
  }
  cancelEnrollment() {
    if(!this.enrollment)return;
    if(this.connected)this.publish('enroll/command',{action:'cancel',id:this.enrollment.id});
    this.enrollment.status='cancelled';
  }
  saveEnrollment(id) {
    const item=this.enrollment;
    if(!item || item.id!==id || item.status!=='captured' || item.deadline<Date.now())throw unavailable('Pemindaian tidak valid atau kedaluwarsa.');
    this.store.addCard(item.uid,item.name,item.user_id);
    item.status='saved';
  }
  recordSensorEvent(type,summary,detail='') {
    const at=new Date().toLocaleTimeString('id-ID',{hour12:false,timeZone:'Asia/Jakarta'});
    this.sensorEvents.unshift({at,ts:Date.now(),type,summary,detail});
    if(this.sensorEvents.length>25)this.sensorEvents.length=25;
  }
  recordRfid(uid,cardType='',mode='scan') {
    const info=this.store.decision(uid);
    const cardStatus=info.reason==='accepted'?'active':info.reason;
    const at=new Date().toLocaleTimeString('id-ID',{hour12:false,timeZone:'Asia/Jakarta'});
    const type=String(cardType || '').slice(0,40), sourceMode=String(mode || 'scan').slice(0,20);
    this.lastRfid={uid,type,mode:sourceMode,card_name:info.name,card_status:cardStatus,allowed:info.allowed,at,ts:Date.now()};
    const statusLabel=cardStatus==='active'?`Terdaftar (${info.name})`:cardStatus==='blocked'?`Diblokir (${info.name})`:'Belum terdaftar';
    this.recordSensorEvent('rfid',uid,[statusLabel,type,sourceMode].filter(Boolean).join(' · '));
  }
  maintenance() {
    let lastRfid=this.lastRfid;
    if(lastRfid) {
      const info=this.store.decision(lastRfid.uid);
      const cardStatus=info.reason==='accepted'?'active':info.reason;
      lastRfid={...lastRfid,card_name:info.name,card_status:cardStatus,allowed:info.allowed};
    }
    return {...this.snapshot(),last_rfid:lastRfid,events:this.sensorEvents};
  }
  clearMaintenance() {this.lastRfid=null;this.sensorEvents=[];}
  receive(topic,payload,packet) {
    // Never replay scans or access decisions from retained messages.
    if(packet.retain || payload.length>4096 || !topic.startsWith(this.prefix+'/'))return;
    try {
      const data=JSON.parse(payload.toString());
      if(!data || typeof data!=='object' || Array.isArray(data))return;
      const suffix=topic.slice(this.prefix.length+1);
      if(suffix==='state') {
        if(!['door_closed','locked','alarm'].every(k=>typeof data[k]==='boolean'))return;
        const prevSwitch=typeof this.device.switch_pressed==='boolean'?this.device.switch_pressed:this.device.door_closed;
        const nextSwitch=typeof data.switch_pressed==='boolean'?data.switch_pressed:data.door_closed;
        if(this.lastSeen && prevSwitch!==undefined && prevSwitch!==nextSwitch) {
          this.recordSensorEvent('switch',nextSwitch?'TERTEKAN (Pintu Tertutup)':'TIDAK TERTEKAN (Pintu Terbuka)',`GPIO 32 = ${nextSwitch?'LOW':'HIGH'}`);
        }
        this.device=data;this.lastSeen=Date.now();
      } else if(suffix==='availability' && data.online===false) {
        this.lastSeen=0;
      } else if(suffix==='sensor/rfid') {
        const uid=normalizeUid(data.uid);
        this.recordRfid(uid,data.type || '',data.mode || 'scan');
      } else if(['access/request','access/event'].includes(suffix)) {
        const uid=normalizeUid(data.uid);
        if(!/^[0-9a-f]{8}-[0-9]+$/.test(data.id))return;
        if(suffix==='access/request') {
          if(!this.lastRfid || this.lastRfid.uid!==uid || Date.now()-this.lastRfid.ts>1500)this.recordRfid(uid,'','access');
          const decision=this.store.decision(uid);
          this.publish('access/decision',{id:data.id,uid,allowed:decision.allowed,name:decision.name});
        } else if(typeof data.allowed==='boolean')this.store.log(uid,data.allowed,'esp32',data.id,String(data.reason || '').slice(0,40));
      } else if(suffix==='enroll/event') {
        const item=this.enrollment;
        if(!item || data.id!==item.id || item.deadline<Date.now() || item.status!=='waiting')return;
        if(data.status==='captured') {
          item.uid=normalizeUid(data.uid);item.status='captured';
          if(!this.lastRfid || this.lastRfid.uid!==item.uid || Date.now()-this.lastRfid.ts>1500)this.recordRfid(item.uid,'','enroll');
        }
        else if(['busy','expired','cancelled'].includes(data.status)){item.status='error';item.error='ESP32: '+data.status;}
      }
    } catch { this.error='Pesan MQTT tidak valid atau gagal diproses.'; }
  }
}
