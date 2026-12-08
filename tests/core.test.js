import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore, normalizeUid, hashPassword, verifyPassword } from '../store.js';
import { DoorBridge } from '../mqtt.js';

test('migrates original cards/history without losing rows', () => {
  const db = new DatabaseSync(':memory:');
  db.exec("CREATE TABLE cards(uid TEXT PRIMARY KEY,name TEXT); CREATE TABLE history(id INTEGER PRIMARY KEY,uid TEXT,name TEXT,allowed INTEGER,at TEXT); INSERT INTO cards VALUES('AABBCCDD','Rico'); INSERT INTO history VALUES(1,'AABBCCDD','Rico',1,'2026-10-19 10:00:00');");
  const store = openStore(db);
  assert.equal(store.db.prepare('SELECT active FROM cards').get().active, 1);
  assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM history').get().n, 1);
  assert.equal(store.decision('AABBCCDD').allowed, true);
  db.prepare('UPDATE cards SET active=0').run();
  assert.equal(store.decision('AABBCCDD').allowed, false);
  db.close();
});

test('validates UID and salted password hashes', () => {
  assert.equal(normalizeUid('aa:bb:cc:dd'), 'AABBCCDD');
  for (const value of ['AABBCC', 'GG112233', null, {}, 'AABB\nCCDD']) assert.throws(() => normalizeUid(value));
  const hashed = hashPassword('test-password');
  assert.equal(verifyPassword('test-password', hashed), true);
  assert.equal(verifyPassword('other', hashed), false);
  assert.notEqual(hashPassword('test-password'), hashed);
});

test('MQTT rejects retained decisions, blocked cards and duplicate log events', () => {
  const store = openStore(':memory:');
  store.db.prepare('INSERT INTO cards(uid,name,active) VALUES(?,?,?)').run('AABBCCDD','Rico',0);
  const bridge = new DoorBridge(store, {});
  const sent = [];
  bridge.publish = (topic, body) => sent.push({topic, body});
  const send = (topic, body, retain=false) => bridge.receive(`smartdoor/door1/${topic}`, Buffer.from(JSON.stringify(body)), {retain});
  send('access/request', {id:'abcd1234-1',uid:'AABBCCDD'}, true);
  assert.equal(sent.length,0);
  send('access/request', {id:'abcd1234-1',uid:'AABBCCDD'});
  assert.equal(sent[0].body.allowed,false);
  assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM history').get().n,0);
  send('access/event',{id:'abcd1234-1',uid:'AABBCCDD',allowed:false,reason:'denied'});
  send('access/event',{id:'abcd1234-1',uid:'AABBCCDD',allowed:false,reason:'denied'});
  assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM history').get().n,1);
  assert.equal(store.db.prepare('SELECT source FROM history').get().source,'esp32');
  store.db.close();
});

test('enrollment requires live locked door, matching session, and unexpired capture', () => {
  const store=openStore(':memory:');
  const bridge=new DoorBridge(store,{});
  bridge.publish=()=>{};
  assert.throws(()=>bridge.beginEnrollment('Rico'));
  bridge.connected=true; bridge.lastSeen=Date.now();
  bridge.device={door_closed:true,locked:true,alarm:false};
  const id=bridge.beginEnrollment('Rico');
  bridge.receive('smartdoor/door1/enroll/event',Buffer.from(JSON.stringify({id:'wrong',status:'captured',uid:'AABBCCDD'})),{});
  assert.equal(bridge.enrollment.status,'waiting');
  bridge.receive('smartdoor/door1/enroll/event',Buffer.from(JSON.stringify({id,status:'captured',uid:'AABBCCDD'})),{});
  assert.equal(bridge.enrollment.status,'captured');
  bridge.enrollment.deadline=Date.now()-1;
  assert.throws(()=>bridge.saveEnrollment(id));
  bridge.lastSeen=Date.now()-17000;
  assert.equal(bridge.snapshot().online,false);
  store.db.close();
});

test('confirmed enrollment saves exactly one card linked to its owner',()=>{
  const store=openStore(':memory:');
  const bridge=new DoorBridge(store,{});
  bridge.publish=()=>{};bridge.connected=true;bridge.lastSeen=Date.now();bridge.device={door_closed:true,locked:true,alarm:false};
  const id=bridge.beginEnrollment('Rico');
  bridge.receive('smartdoor/door1/enroll/event',Buffer.from(JSON.stringify({id,status:'captured',uid:'AABBCCDD'})),{});
  bridge.saveEnrollment(id);
  assert.equal(store.decision('AABBCCDD').allowed,true);
  assert.equal(bridge.enrollment.status,'saved');
  assert.throws(()=>bridge.saveEnrollment(id));
  store.db.close();
});

test('card status and logs survive closing and reopening the database',()=>{
  const dir=mkdtempSync(join(tmpdir(),'smartdoor-test-')),path=join(dir,'door.db');
  try {
    let store=openStore(path);
    store.addCard('AABBCCDD','Rico');store.log('AABBCCDD',true,'simulation');
    store.db.prepare('UPDATE cards SET active=0').run();store.db.close();
    store=openStore(path);
    assert.equal(store.decision('AABBCCDD').allowed,false);
    assert.equal(store.db.prepare('SELECT COUNT(*) n FROM history').get().n,1);
    store.db.close();
  } finally {
    for(const file of ['door.db','door.db-wal','door.db-shm'])rmSync(join(dir,file),{force:true});
    rmdirSync(dir);
  }
});

test('maintenance tracks live limit switch changes and RFID sensor scans',()=>{
  const store=openStore(':memory:');
  store.addCard('AABBCCDD','Rico');
  const bridge=new DoorBridge(store,{});
  bridge.connected=true;
  const send=(topic,body)=>bridge.receive(`smartdoor/door1/${topic}`,Buffer.from(JSON.stringify(body)),{retain:false});
  send('state',{door_closed:true,switch_pressed:true,locked:true,servo_us:1000,alarm:false,reader_ready:true,rfid_version:0x92,oled_ready:true});
  send('state',{door_closed:false,switch_pressed:false,locked:true,servo_us:1000,alarm:false,reader_ready:true,rfid_version:0x92,oled_ready:true});
  send('sensor/rfid',{uid:'aabbccdd',type:'MIFARE 1KB',mode:'access'});
  send('sensor/rfid',{uid:'11223344',type:'MIFARE 1KB',mode:'busy'});
  const m=bridge.maintenance();
  assert.equal(m.online,true);
  assert.equal(m.device.switch_pressed,false);
  assert.equal(m.device.servo_us,1000);
  assert.equal(m.last_rfid.uid,'11223344');
  assert.equal(m.last_rfid.card_status,'unknown');
  assert.equal(m.events.length,3);
  assert.equal(m.events[0].type,'rfid');
  assert.equal(m.events[2].type,'switch');
  bridge.clearMaintenance();
  assert.equal(bridge.maintenance().last_rfid,null);
  assert.equal(bridge.maintenance().events.length,0);
  store.db.close();
});
