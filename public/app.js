const app=document.querySelector('#app'),dialog=document.querySelector('#dialog');
let state=null,users=[],history=null,settings=null,maintenance=null,route='dashboard',cardPage=1,cardQuery='',cardStatus='';
let historyFilter={from:'',to:'',result:'',q:'',page:1},requestNumber=0,toastTimer,maintenanceBusy=false;
const e=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const asset=(screen,name)=>`/assets/${screen}-img${name}.svg`;
const icons={dashboard:['cards','LayoutDashboard'],cards:['cards','ContactRound'],history:['cards','History'],enroll:['cards','UserPlus'],settings:['settings','SlidersHorizontal'],maintenance:['history','ScanLine'],logout:['cards','LogOut'],scan:['history','ScanLine'],check:['history','CircleCheck'],denied:['history','ShieldX'],door:['settings','DoorClosed'],lock:['settings','LockKeyhole'],wifi:['settings','Wifi'],edit:['cards','Pencil'],ban:['cards','Ban'],restore:['cards','RotateCcw'],search:['cards','Search'],eye:['login','Eye'],nfc:['user','Nfc'],save:['settings','Save']};
function icon(name,size=18){const [screen,key]=icons[name] || icons.scan;return `<img class="icon" src="${asset(screen,key)}" width="${size}" height="${size}" alt="">`;}
function brand(){return `<div class="brand"><img src="${asset('login','SmartDoorPintuSinyal')}" alt=""><div class="wordmark"><strong>SmartDoor</strong><small>AKSES CERDAS, RASA AMAN.</small></div></div>`;}
const badge=(text,type='')=>`<span class="badge ${type}">${e(text)}</span>`;
const formatUid=uid=>(uid?.match(/.{1,2}/g)||[]).join(':');
function date(value,full=false){if(!value)return 'Belum tercatat';return new Date(value.length===10?value+'T00:00:00+07:00':value.replace(' ','T')+'+07:00').toLocaleDateString('id-ID',{day:'numeric',month:full?'long':'short',year:'numeric',timeZone:'Asia/Jakarta'});}
const today=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Jakarta',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const admin=()=>state?.user.role==='admin';
function toast(message){const el=document.querySelector('#toast');el.textContent=message;el.hidden=false;clearTimeout(toastTimer);toastTimer=setTimeout(()=>el.hidden=true,5000);}
async function api(path,data,method='POST'){
  const response=await fetch(path,data===undefined?{cache:'no-store'}:{method,headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
  const result=await response.json();
  if(!response.ok){if(response.status===401 && path!=='/api/login'){state=null;login();}throw new Error(result.error || 'Permintaan gagal.');}
  return result;
}
function login(){
  app.innerHTML=`<main class="login-page"><section class="login-story">${brand()}${badge('SMART DOOR SYSTEM','blue')}<h1>Satu kartu.<br>Akses yang lebih aman.</h1><p>Autentikasi dengan RFID, pantau status pintu, dan tinjau riwayat akses dalam satu ruang.</p><div class="login-illustration"><img class="ambient" src="${asset('login','AmbientCircle')}" alt=""><img class="lock-photo" src="/assets/login-imgSmartdoor4.png" alt="Kunci pintu dengan akses RFID"><span class="shield"><img src="${asset('login','ShieldCheck')}" width="22" height="22" alt=""></span></div><div class="feature-tags">${badge('RFID','blue')}${badge('Limit switch','blue')}${badge('WiFi + MQTT','blue')}</div></section><section class="login-box"><form id="login-form"><h2>Selamat datang</h2><p>Masuk untuk mengakses ruang SmartDoor Anda.</p><label>Username<input name="username" autocomplete="username" required maxlength="40" value="${e(localStorage.getItem('smartdoor_username')||'')}"></label><label>Kata sandi<div class="password"><input name="password" type="password" autocomplete="current-password" required maxlength="128"><button type="button" data-action="password" aria-label="Tampilkan kata sandi">${icon('eye',16)}</button></div></label><small>Gunakan ikon mata untuk menampilkan kata sandi.</small><label class="remember"><input name="remember" type="checkbox" ${localStorage.getItem('smartdoor_username')?'checked':''}>Ingat akun saya di perangkat ini</label><p class="error-text" role="alert" id="login-error"></p><button class="btn primary full" type="submit">MASUK →</button></form></section></main>`;
}
function navigation(mobile=false){
  const links=admin()?[['dashboard','Dashboard'],['cards',mobile?'RFID':'Manajemen RFID'],['history',mobile?'Riwayat':'Riwayat Akses'],['maintenance',mobile?'Monitor':'Maintenance'],['settings',mobile?'Perangkat':'Pengaturan Perangkat'],['enroll',mobile?'Pengguna':'Tambah Pengguna']]:[['dashboard','Dashboard'],['history','Riwayat Akses Saya']];
  return links.map(([key,label])=>`<a href="#${key}" class="${route===key?'active':''}" ${route===key?'aria-current="page"':''}>${icon(key)}<span>${label}</span></a>`).join('')+(mobile?`<button data-action="logout" aria-label="Keluar akun">${icon('logout')}<span>Keluar</span></button>`:'');
}
function shell(content){
  const user=state.user,initials=user.name.split(' ').map(n=>n[0]).slice(0,2).join('');
  const hour=Number(new Intl.DateTimeFormat('en-GB',{hour:'2-digit',hour12:false,timeZone:'Asia/Jakarta'}).format(new Date()));
  const greeting=hour<11?'Selamat Pagi':hour<15?'Selamat Siang':hour<18?'Selamat Sore':'Selamat Malam';
  app.innerHTML=`<div class="shell"><aside class="sidebar">${brand()}<div><p class="nav-label">MENU UTAMA</p><nav class="nav" aria-label="Menu utama">${navigation()}</nav></div>${!state.hardware.online?`<div class="callout account-note"><strong>Perangkat offline</strong><p>Data kartu tetap tersimpan. Periksa koneksi ESP32 dan broker untuk membaca status langsung.</p></div>`:''}<div class="account"><div class="identity"><span class="avatar">${e(initials)}</span><div><p>${e(user.name)}</p>${badge(admin()?'Admin':'User',admin()?'blue':'')}</div></div><button class="logout" data-action="logout">${icon('logout',16)}Keluar akun</button></div></aside><div><header class="topbar"><strong>${greeting}, ${e(user.name)}</strong><small>${date(today(),true)}</small></header><div class="mobile-brand">${brand()}</div><main class="page">${content}<footer class="footnote"><span>SmartDoor • Prototipe RFID & IoT</span><span>${state.hardware.online?'Terhubung ke perangkat':'Perangkat offline'} · Data tersimpan di SQLite</span></footer></main></div><nav class="bottom-nav" aria-label="Menu ponsel">${navigation(true)}</nav></div>`;
}
const heading=(title,description='',action='')=>`<div class="row page-header"><div><h1>${title}</h1>${description?`<p>${e(description)}</p>`:''}</div>${action}</div>`;
function metric(label,value,note,ico){return `<div class="panel metric"><div class="row"><span>${e(label)}</span>${ico?icon(ico):''}</div><div class="value">${e(value)}</div><small>${e(note)}</small></div>`;}
function statusPanel(){
  const hw=state.hardware,d=hw.device,online=hw.online;
  const oled=online?(d.oled_ready===true?'Siap':d.oled_ready===false?'Gagal':'Belum diketahui'):'Offline';
  return `<section class="panel status-panel"><div class="panel-head"><h2>Status komponen</h2><small>${online?'Status langsung ESP32':'Menunggu koneksi perangkat'}</small></div><div class="status-line"><span class="tile">${icon('door')}</span><div><small>Limit switch · Posisi fisik</small><p>${online?(d.door_closed?'Pintu tertutup':'Pintu terbuka'):'Belum diketahui'}</p></div><span class="dot">${online?'●':'—'}</span></div><div class="status-line"><span class="tile">${icon('lock')}</span><div><small>Servo · Perintah posisi kunci</small><p>${online?(d.locked?'Terkunci':'Terbuka'):'Belum diketahui'}</p></div><span class="dot">${online?'●':'—'}</span></div><div class="divider"></div><div class="row"><small><strong>OLED</strong></small>${badge(oled,online && d.oled_ready===true?'':'amber')}</div><div class="oled"><small>STATUS PERANGKAT</small><strong>${online?(d.alarm?'TUTUP PINTU!':d.door_closed?'PINTU TERTUTUP':'PINTU TERBUKA'):'BELUM TERHUBUNG'}</strong><span class="sub">${online?(d.locked?'PERINTAH TERKUNCI':'PERINTAH TERBUKA'):'Menunggu heartbeat ESP32'}</span></div><div class="row"><small><strong>Buzzer</strong></small>${badge(online?(d.alarm?'Alarm':'Siaga'):'Offline',d.alarm?'red':'blue')}</div><p class="help">${online?'Status servo adalah perintah posisi, bukan konfirmasi sensor pengunci.':e(hw.error || 'Periksa Wi-Fi dan broker MQTT.')}</p></section>`;
}
function personalStatus(){
  const hw=state.hardware,d=hw.device;
  const line=(ico,label,text)=>`<div class="status-line"><span class="tile">${icon(ico,17)}</span><div><small>${label}</small><p>${text}</p></div><span class="dot">${hw.online?'●':'—'}</span></div>`;
  return `<section class="panel personal-status"><div class="row panel-head"><div><h2>Status pintu utama</h2><small>Hanya lihat · ${hw.online?'Status langsung ESP32':'Perangkat offline'}</small></div>${badge(hw.online?(d.alarm?'Alarm':'Online'):'Offline',hw.online?(d.alarm?'red':''):'amber')}</div><div class="personal-status-inner"><div class="door-illustration" aria-hidden="true"><img class="ambient" src="${asset('user','AmbientCircle')}" width="180" height="180" alt=""><div class="door-frame"><div class="door-leaf"><div class="door-window"></div><div class="smart-lock"><img src="${asset('user','LockKeyhole')}" width="13" height="13" alt=""></div></div></div><div class="rfid-reader"><img src="${asset('user','Nfc1')}" width="17" height="17" alt=""></div><div class="floor-line"></div><div class="shield-indicator"><img src="${asset('user','ShieldCheck')}" width="23" height="23" alt=""></div></div><div>${line('door','Limit switch',hw.online?(d.door_closed?'Pintu tertutup':'Pintu terbuka'):'Belum diketahui')}${line('lock','Servo',hw.online?(d.locked?'Perintah terkunci':'Perintah terbuka'):'Belum diketahui')}${line('wifi','WiFi + MQTT',hw.online?'Terhubung':'Belum terhubung')}</div></div><small>Ilustrasi pintu · ${hw.online?'Status mengikuti heartbeat ESP32':'Status fisik belum diketahui'}</small></section>`;
}
function logTable(items,personal=false,dashboard=false){
  if(!items.length)return '<div class="empty">Belum ada catatan akses. Hasil pemindaian akan muncul di sini.</div>';
  return `<div class="table-wrap"><table><thead><tr><th>Waktu</th>${personal?'':'<th>Pengguna</th>'}<th>${personal?'RFID saya':'UID RFID'}</th><th>Hasil</th><th>Peristiwa</th></tr></thead><tbody>${items.map(row=>`<tr><td><strong>${e(row.at?.slice(11,19)||'—')}</strong><small>${date(row.at)}</small></td>${personal?'':`<td>${e(row.name)}${row.reason==='blocked'?'<small>Kartu diblokir</small>':''}</td>`}<td class="muted uid">${formatUid(row.uid)}</td><td>${badge(row.allowed?'Diterima':'Ditolak',row.allowed?'':'red')}</td><td class="muted">${row.allowed?'Akses diizinkan':'Akses ditolak'}<small>${row.source==='esp32'?'ESP32':'Simulasi'}${row.reason?' · '+e(row.reason):''}</small></td></tr>`).join('')}</tbody></table></div>${dashboard?`<div class="mobile-log">${items.map(row=>`<div class="log-item"><span class="log-name">${e(row.name)}</span><span class="time">${e(row.at?.slice(11,19))}</span><small class="detail">${formatUid(row.uid)} · ${row.source==='esp32'?'ESP32':'Simulasi'}</small>${badge(row.allowed?'Diterima':'Ditolak',row.allowed?'':'red')}</div>`).join('')}</div>`:''}`;
}
function dashboard(){
  const {cards,stats,history:logs}=state,active=cards.filter(c=>c.active).length;
  let content=heading('Dashboard',admin()?'Pantau seluruh akses dalam satu tempat.':`Selamat datang, ${state.user.name}. Ringkasan akses pribadi Anda ada di sini.`);
  if(!admin()){
    const card=cards[0];
    content+=`<div class="personal-grid"><section class="panel access-card"><div class="row"><small>KARTU AKSES SAYA</small>${badge(card?(card.active?'Aktif':'Diblokir'):'Belum ada',card?.active?'':'amber')}</div><div>${icon('nfc',32)}</div><div><h2>${e(card?.name || state.user.name)}</h2><p class="uid">${card?formatUid(card.uid):'Belum memiliki kartu'}</p></div><div class="row"><small>${card?'Terdaftar '+date(card.created_at):'Hubungi administrator'}</small><small>SD-01</small></div></section>${personalStatus()}</div>`;
  }
  content+=`<div class="metrics ${admin()?'':'three'}">${admin()?metric('RFID terdaftar',cards.length,`${active} aktif · ${cards.length-active} diblokir`,'cards'):''}${metric(admin()?'Percobaan akses hari ini':'Akses saya hari ini',stats.total,date(today(),true),'scan')}${metric('Akses diterima',stats.accepted,'Kartu aktif & terdaftar','check')}${metric('Akses ditolak',stats.denied,'Tidak dikenal, diblokir, atau gagal','denied')}</div><div class="${admin()?'dashboard-grid':''}"><section class="panel dashboard-log"><div class="row panel-head"><div><h2>${admin()?'Aktivitas akses terbaru':'Aktivitas akses saya'}</h2><small>${admin()?'Seluruh pengguna':'Hanya kartu milik '+e(state.user.name)} · Catatan terbaru</small></div><a class="btn quiet" href="#history">Lihat riwayat lengkap →</a></div>${logTable(logs,!admin(),true)}</section>${admin()?statusPanel():''}</div>`;
  return content;
}
function cardsPage(){
  const cards=state.cards,active=cards.filter(c=>c.active).length;
  const filtered=cards.filter(c=>(c.name.toLowerCase().includes(cardQuery.toLowerCase()) || c.uid.includes(cardQuery.replaceAll(':','').toUpperCase())) && (cardStatus==='' || String(c.active)===cardStatus));
  const pages=Math.max(1,Math.ceil(filtered.length/6));cardPage=Math.min(cardPage,pages);
  const items=filtered.slice((cardPage-1)*6,cardPage*6);
  return heading('Manajemen RFID','Kelola kartu yang diizinkan mengakses pintu utama.',`<a class="btn primary" href="#enroll">${icon('enroll',16)}Tambah kartu</a>`)+`<div class="metrics three compact">${metric('Kartu terdaftar',cards.length,'')}${metric('Kartu aktif',active,'')}${metric('Kartu diblokir',cards.length-active,'')}</div><section class="panel"><div class="panel-head"><h2>Daftar kartu</h2><small>Registrasi dan perubahan hanya oleh Admin.</small></div><form id="card-search" class="toolbar"><label class="grow"><span class="sr-label">Cari pemilik atau UID RFID</span><input class="search" name="q" placeholder="Cari pemilik atau UID RFID" value="${e(cardQuery)}"></label><label>Status<select name="status"><option value="">Semua status</option><option value="1" ${cardStatus==='1'?'selected':''}>Aktif</option><option value="0" ${cardStatus==='0'?'selected':''}>Diblokir</option></select></label><button class="btn" type="submit">Cari</button></form>${items.length?`<div class="table-wrap"><table><thead><tr><th>Pemilik</th><th>UID RFID</th><th>Status</th><th>Terdaftar</th><th>Aksi</th></tr></thead><tbody>${items.map(c=>`<tr><td><strong>${e(c.name)}</strong><small>${c.user_id?'Akun pengguna terhubung':'Kartu personal'}</small></td><td class="muted uid">${formatUid(c.uid)}</td><td>${badge(c.active?'Aktif':'Diblokir',c.active?'':'red')}</td><td class="muted">${date(c.created_at)}</td><td><div class="actions"><button class="icon-btn" data-action="edit" data-uid="${c.uid}" aria-label="Edit kartu ${e(c.name)}">${icon('edit',16)}</button><button class="icon-btn" data-action="block" data-uid="${c.uid}" aria-label="${c.active?'Blokir':'Aktifkan'} kartu ${e(c.name)}">${icon(c.active?'ban':'restore',16)}</button></div></td></tr>`).join('')}</tbody></table></div>`:'<div class="empty">Tidak ada kartu yang cocok. Tambahkan kartu melalui menu Tambah Pengguna.</div>'}<div class="pager"><small>${filtered.length?`${(cardPage-1)*6+1}–${Math.min(cardPage*6,filtered.length)}`:'0'} dari ${filtered.length} kartu</small><div class="pager-controls"><button class="btn" data-action="card-prev" ${cardPage===1?'disabled':''}>←</button><span class="btn primary">${cardPage}</span><button class="btn" data-action="card-next" ${cardPage===pages?'disabled':''}>→</button></div></div></section>`;
}
function historyPage(){
  const stats=state.stats,items=history?.items || [];
  return heading(admin()?'Riwayat Akses':'Riwayat Akses Saya',admin()?'Telusuri seluruh peristiwa autentikasi dan hasil akses.':'Lihat kapan kartu Anda digunakan dan hasil autentikasinya.')+`<div class="metrics three">${metric('Percobaan hari ini',stats.total,date(today(),true),'scan')}${metric('Diterima',stats.accepted,'Kartu yang mendapat izin','check')}${metric('Ditolak',stats.denied,'Kartu atau permintaan ditolak','denied')}</div><section class="panel"><div class="row panel-head"><div><h2>${admin()?'Log akses global':'Catatan akses pribadi'}</h2><small>Waktu Indonesia Barat (WIB) · Sumber setiap catatan tercantum pada tabel</small></div>${badge('Data tersimpan','blue')}</div><form class="toolbar" id="history-filter"><label>Dari tanggal<input type="date" name="from" value="${e(historyFilter.from)}"></label><label>Sampai tanggal<input type="date" name="to" value="${e(historyFilter.to)}"></label><label>Hasil akses<select name="result"><option value="">Semua hasil</option><option value="1" ${historyFilter.result==='1'?'selected':''}>Diterima</option><option value="0" ${historyFilter.result==='0'?'selected':''}>Ditolak</option></select></label><button class="btn primary" type="submit">Terapkan</button><button class="btn" type="button" data-action="history-reset">Reset</button></form>${logTable(items,!admin())}<div class="pager"><small>${history?.total?`Menampilkan ${(history.page-1)*8+1}–${Math.min(history.page*8,history.total)} dari ${history.total} catatan`:'Belum ada catatan untuk filter ini.'}</small><div class="pager-controls"><button class="btn" data-action="history-prev" ${!history || history.page<=1?'disabled':''}>Sebelumnya</button><span class="btn primary">${history?.page || 1}</span><button class="btn" data-action="history-next" ${!history || history.page>=history.pages?'disabled':''}>Berikutnya</button></div></div></section>${!admin()?'<div class="callout"><strong>Memahami hasil akses</strong><p>Diterima: kartu mendapat izin dari server. Ditolak: kartu tidak dikenal, diblokir, atau perangkat menolak permintaan. Catatan simulasi tidak menggerakkan servo.</p></div>':''}`;
}
function accountOptions(selected=''){return `<option value="">Tanpa akun web</option>`+users.map(u=>`<option value="${u.id}" ${String(u.id)===String(selected)?'selected':''}>${e(u.name)} (${e(u.username)})</option>`).join('');}
function enrollPage(){return heading('Tambah Pengguna','Daftarkan kartu melalui pembaca RFID ESP32.',`<a class="btn" href="#dashboard">← Kembali ke dashboard</a>`)+`<section class="panel"><div class="panel-head"><h2>Informasi pengguna</h2></div><form id="enroll-form" class="inline-form"><label>Nama lengkap *<input name="name" id="owner-name" required maxlength="40" placeholder="Nama pemilik kartu"></label><label>Akun web pemilik (opsional)<select name="user_id">${accountOptions()}</select></label><button class="btn primary full" type="submit">Tambahkan Kartu</button><p class="help">${state.hardware.online?'Tempelkan kartu setelah jendela pendaftaran muncul. Pintu harus tertutup dan terkunci.':'ESP32 sedang offline. Pendaftaran melalui pembaca memerlukan koneksi perangkat.'}</p></form><div class="divider"></div><details><summary>Pendaftaran UID manual dan simulasi</summary><form id="manual-form" class="inline-form"><p class="help">Gunakan nama dan akun pemilik di atas. Pendaftaran manual tidak memindai kartu fisik.</p><label>UID kartu<input name="uid" required placeholder="Contoh: A4:7B:2C:01" maxlength="29"></label><button class="btn" type="submit">Simpan UID manual</button></form><div class="divider"></div><form id="scan-form" class="inline-form"><label>UID untuk simulasi akses<input name="uid" required placeholder="UID kartu yang akan diperiksa" maxlength="29"></label><button class="btn" type="submit">Simulasikan scan</button><small>Simulasi mencatat log bertanda simulasi dan tidak membuka pintu.</small></form></details><div class="divider"></div><details><summary>Buat akun web pengguna</summary><form id="user-form" class="inline-form"><label>Nama lengkap<input name="name" required maxlength="40" autocomplete="name"></label><div class="form-grid"><label>Username<input name="username" required minlength="3" maxlength="40" autocomplete="off"></label><label>Password awal<input name="password" type="password" required minlength="8" maxlength="128" autocomplete="new-password"></label></div><button class="btn" type="submit">Buat akun pengguna</button><small>Setelah akun dibuat, hubungkan melalui pilihan akun pada kartu baru atau menu edit kartu. Pengguna hanya dapat melihat kartunya sendiri.</small></form></details></section>`;}
function settingsPage(){
  if(!settings)return heading('Pengaturan Perangkat')+'<p>Memuat konfigurasi…</p>';
  const s=settings,hw=state.hardware;
  return heading('Pengaturan Perangkat','Konfigurasi komunikasi dan tinjau komponen prototipe SmartDoor.',`<button class="btn primary" type="submit" form="settings-form">${icon('save',16)}Simpan konfigurasi</button>`)+`<div class="settings-grid"><div class="stack"><section class="panel"><div class="row panel-head"><div><h2>Koneksi WiFi</h2><small>Jaringan perangkat ESP32</small></div>${badge(hw.online?'Online':'Offline',hw.online?'':'amber')}</div><div class="form-grid"><label>SSID<input value="Diatur pada firmware/config.h" readonly></label><label>Kata sandi WiFi<input value="Dikelola pada ESP32" readonly></label></div><p class="help">Firmware saat ini mengatur Wi-Fi melalui config.h. Perubahan Wi-Fi memerlukan upload firmware; web tidak mengirim perubahan Wi-Fi.</p></section><section class="panel"><div class="row panel-head"><div><h2>Komunikasi MQTT</h2><small>Pengiriman peristiwa akses ke website</small></div>${badge(hw.broker_connected?'Terhubung':'Terputus',hw.broker_connected?'':'amber')}</div><form id="settings-form" class="inline-form"><div class="field-row"><label>Alamat broker<input name="host" required value="${e(s.host)}"></label><label class="narrow">Port<input name="port" type="number" min="1" max="65535" required value="${s.port}"></label></div><div class="form-grid"><label>Username<input name="username" value="${e(s.username)}" maxlength="100" autocomplete="off"></label><label>Kata sandi MQTT<input name="password" type="password" placeholder="${s.password_set?'Tersimpan · kosongkan untuk mempertahankan':'Belum diatur'}" maxlength="256" autocomplete="new-password"></label></div><label>Prefix topik<input name="prefix" required value="${e(s.prefix)}"></label><label>Nama perangkat<input name="device_name" required value="${e(s.device_name)}" maxlength="80"></label><label class="remember"><input name="tls" type="checkbox" ${s.tls?'checked':''}>Gunakan TLS (mqtts)</label><p class="help">Topik akses: ${e(s.prefix)}/access/event. Konfigurasi broker harus cocok dengan firmware. Simpan untuk menghubungkan ulang server.</p></form><div class="row field-note"><small>${e(hw.error || 'Koneksi broker aktif.')}</small><button class="btn" data-action="reconnect">Hubungkan ulang</button></div></section></div><div class="stack"><section class="panel"><h2>Identitas perangkat</h2><dl class="settings-meta"><div><dt>Nama perangkat</dt><dd>${e(s.device_name)}</dd></div><div><dt>Prefix</dt><dd>${e(s.prefix)}</dd></div><div><dt>Heartbeat terakhir</dt><dd>${hw.last_seen?new Date(hw.last_seen).toLocaleTimeString('id-ID',{timeZone:'Asia/Jakarta'}):'Belum diterima'}</dd></div><div><dt>Backend</dt><dd>Node.js + SQLite</dd></div></dl></section>${statusPanel()}</div></div>`;
}
function uptime(seconds){
  if(typeof seconds!=='number' || seconds<0)return '—';
  const h=Math.floor(seconds/3600),m=Math.floor((seconds%3600)/60),s=seconds%60;
  return h?`${h}j ${m}m ${s}d`:m?`${m}m ${s}d`:`${s} dtk`;
}
function hexVersion(v){return typeof v==='number' && v>0?'0x'+v.toString(16).toUpperCase().padStart(2,'0'):'—';}
function maintenanceBody(){
  const m=maintenance || {...state.hardware,last_rfid:null,events:[]};
  const d=m.device || {},online=m.online;
  const switchPressed=typeof d.switch_pressed==='boolean'?d.switch_pressed:d.door_closed;
  const servoUs=typeof d.servo_us==='number'?d.servo_us:(d.locked?2300:1000);
  const rfid=m.last_rfid;
  const rfidCardBadge=rfid?(rfid.card_status==='active'?badge(`Terdaftar · ${rfid.card_name}`):rfid.card_status==='blocked'?badge(`Diblokir · ${rfid.card_name}`,'red'):badge('Belum terdaftar','amber')):badge('Menunggu scan','blue');
  const events=m.events || [];
  const rfidFallback=online && d.last_uid?`<small>UID TERAKHIR DI ESP32</small><strong class="uid">${formatUid(d.last_uid)}</strong><span class="sub">Hex: ${e(d.last_uid)}</span>`:`<small>PEMBACA RFID RC522</small><strong>BELUM ADA KARTU</strong><span class="sub">Tempelkan kartu/tag ke RC522 untuk melihat UID di sini</span>`;
  return `<div class="metrics">${metric('Status ESP32',online?'Online':'Offline',m.broker_connected?(online?`${d.ip || 'Terhubung'}${d.rssi!=null?' · '+d.rssi+' dBm':''}`:'Broker aktif · menunggu ESP32'):(m.error || 'Broker terputus'),'wifi')}${metric('Limit Switch (GPIO 32)',online?(switchPressed?'TERTEKAN':'TIDAK TEKAN'):'Offline',online?(switchPressed?'GPIO 32 = LOW · Pintu tertutup':'GPIO 32 = HIGH · Pintu terbuka'):'Menunggu heartbeat ESP32','door')}${metric('RFID RC522 (SPI)',online?(d.reader_ready?'SIAP':'ERROR'):'Offline',rfid?`Terakhir: ${formatUid(rfid.uid)}`:online?`Versi chip: ${hexVersion(d.rfid_version)}`:'Menunggu heartbeat ESP32','scan')}${metric('Servo SG90 (GPIO 25)',online?(d.locked?'KUNCI':'BUKA'):'Offline',online?`PWM aktif: ${servoUs} us`:'Menunggu heartbeat ESP32','lock')}</div><div class="maint-grid"><section class="panel"><div class="row panel-head"><div><h2>Limit Switch &amp; Komponen</h2><small>Pembacaan langsung pin ESP32 (refresh 1 detik)</small></div>${online?badge(switchPressed?'TERTEKAN (LOW)':'TIDAK TERTEKAN (HIGH)',switchPressed?'':'amber'):badge('Offline','amber')}</div><dl class="settings-meta"><div><dt>Limit Switch (Raw GPIO 32)</dt><dd><strong>${online?(switchPressed?'TERTEKAN · LOW':'TIDAK TERTEKAN · HIGH'):'Belum diketahui'}</strong></dd></div><div><dt>Posisi Pintu (Debounced 50 ms)</dt><dd>${online?(d.door_closed?'Tertutup':'Terbuka'):'Belum diketahui'}</dd></div><div><dt>Servo SG90 (GPIO 25)</dt><dd>${online?`${d.locked?'Terkunci':'Terbuka'} (${servoUs} us)`:'Belum diketahui'}</dd></div><div><dt>Buzzer PWM (GPIO 26)</dt><dd>${online?(d.buzzer_on?'Berbunyi (2500 Hz)':d.alarm?'Alarm aktif':'Diam / Siaga'):'Belum diketahui'}</dd></div><div><dt>Alarm Pintu (&gt;5 menit)</dt><dd>${online?(d.alarm?'AKTIF':'Normal'):'Belum diketahui'}</dd></div><div><dt>OLED I2C (0x3C)</dt><dd>${online?(d.oled_ready?'OK (Terdeteksi)':'ERROR'):'Belum diketahui'}</dd></div><div><dt>IP &amp; Sinyal Wi-Fi</dt><dd>${online?`${e(d.ip || '—')}${d.rssi!=null?' · '+d.rssi+' dBm':''}`:'—'}</dd></div><div><dt>Uptime · Heartbeat</dt><dd>${online?`${uptime(d.uptime_s)} · ${m.last_seen?new Date(m.last_seen).toLocaleTimeString('id-ID',{hour12:false,timeZone:'Asia/Jakarta'}):'—'}`:'Belum diterima'}</dd></div></dl></section><section class="panel"><div class="row panel-head"><div><h2>Pembacaan RFID Langsung</h2><small>Menampilkan setiap kartu yang ditempel ke RC522</small></div>${online?badge(d.reader_ready?`RC522 OK · ${hexVersion(d.rfid_version)}`:'RC522 ERROR',d.reader_ready?'':'red'):badge('Offline','amber')}</div><div class="oled">${rfid?`<small>UID TERAKHIR · ${e(rfid.at)}</small><strong class="uid">${formatUid(rfid.uid)}</strong><span class="sub">Hex: ${e(rfid.uid)}${rfid.type?' · '+e(rfid.type):''}${rfid.mode?' · mode: '+e(rfid.mode):''}</span>`:rfidFallback}</div><div class="row field-note"><small><strong>Status di database</strong></small>${rfidCardBadge}</div>${rfid?`<div class="maint-actions"><button class="btn" data-action="copy-uid" data-uid="${e(rfid.uid)}">Salin UID</button>${rfid.card_status==='unknown'?'<a class="btn primary" href="#enroll">Daftarkan di Tambah Pengguna →</a>':''}</div>`:''}<p class="help">Pembacaan RFID di halaman ini tetap muncul walau pintu sedang terbuka atau kartu belum terdaftar di database.</p></section></div><section class="panel maint-log"><div class="row panel-head"><div><h2>Log Live Sensor</h2><small>25 perubahan terakhir limit switch &amp; pembacaan RFID (in-memory, tidak mengubah riwayat akses)</small></div>${badge(`${events.length} peristiwa`,'blue')}</div>${events.length?`<div class="table-wrap"><table><thead><tr><th>Waktu</th><th>Sensor</th><th>Pembacaan</th><th>Keterangan</th></tr></thead><tbody>${events.map(ev=>`<tr><td><strong>${e(ev.at)}</strong></td><td>${badge(ev.type==='rfid'?'RFID RC522':'Limit Switch',ev.type==='rfid'?'blue':'amber')}</td><td class="${ev.type==='rfid'?'uid':''}"><strong>${e(ev.type==='rfid'?formatUid(ev.summary):ev.summary)}</strong></td><td class="muted">${e(ev.detail)}</td></tr>`).join('')}</tbody></table></div>`:'<div class="empty">Belum ada data sensor masuk. Tekan/lepas limit switch atau tempelkan kartu RFID ke ESP32.</div>'}</section>`;
}
function maintenancePage(){
  return heading('Maintenance & Diagnostik','Pantau kondisi limit switch (tertekan/lepas), pembacaan UID RFID, dan status komponen ESP32 secara langsung.',`<div class="actions"><button class="btn" data-action="clear-maintenance">Bersihkan log</button><button class="btn primary" data-action="reconnect">Hubungkan ulang MQTT</button></div>`)+`<div id="maintenance-live">${maintenanceBody()}</div>`;
}
function render(){if(!state)return;const views={dashboard,cards:cardsPage,history:historyPage,enroll:enrollPage,settings:settingsPage,maintenance:maintenancePage};shell((views[route] || dashboard)());}
async function refresh(repaint=true){
  state=await api('/api/data');
  if(repaint)render();
}
async function navigate(){
  const current=++requestNumber;
  route=location.hash.slice(1) || 'dashboard';
  if(!['dashboard','cards','history','enroll','settings','maintenance'].includes(route) || (!admin() && !['dashboard','history'].includes(route)))route='dashboard';
  if(route==='history'){const data=await api('/api/history?'+new URLSearchParams(historyFilter));if(current!==requestNumber)return;history=data;}
  if(route==='enroll' || route==='cards')users=await api('/api/users');
  if(route==='settings')settings=await api('/api/settings');
  if(route==='maintenance'){const data=await api('/api/maintenance');if(current!==requestNumber)return;maintenance=data;}
  if(current===requestNumber)render();
}
function showDialog(html){dialog.innerHTML=html;dialog.showModal();}
function enrollmentDialog(){
  const item=state.hardware.enrollment;
  if(!item || !dialog.open || !dialog.querySelector('[data-enrollment]'))return;
  const title=dialog.querySelector('#dialog-title'),description=dialog.querySelector('#enroll-status'),save=dialog.querySelector('[data-action="save-enroll"]');
  const done=item.status==='captured';
  title.textContent=done?'Kartu berhasil dibaca':item.status==='waiting'?'Tempelkan kartu':'Pendaftaran '+item.status;
  description.textContent=done?`${formatUid(item.uid)} · ${item.name}`:item.status==='waiting'?`Dekatkan kartu ke RC522. Waktu tersisa ${item.remaining} detik.`:item.error || 'Mulai ulang pendaftaran untuk melanjutkan.';
  save.disabled=!done;save.dataset.id=item.id;
}
document.addEventListener('submit',async event=>{
  const form=event.target;if(!(form instanceof HTMLFormElement))return;event.preventDefault();
  const data=Object.fromEntries(new FormData(form)),button=event.submitter;
  if(button)button.disabled=true;
  try {
    if(form.id==='login-form'){
      await api('/api/login',{...data,remember:form.elements.remember.checked});
      if(form.elements.remember.checked)localStorage.setItem('smartdoor_username',data.username);else localStorage.removeItem('smartdoor_username');
      await refresh(false);await navigate();
    } else if(form.id==='card-search'){cardQuery=data.q;cardStatus=data.status;cardPage=1;render();}
    else if(form.id==='history-filter'){historyFilter={...historyFilter,...data,page:1};await navigate();}
    else if(form.id==='enroll-form'){
      await api('/api/enroll',{name:data.name,user_id:data.user_id?Number(data.user_id):null});
      showDialog(`<div data-enrollment><h2 id="dialog-title">Tempelkan kartu</h2><div class="enroll-visual">${icon('nfc',48)}<p id="enroll-status">Menunggu pembaca RFID…</p></div><div class="dialog-actions"><button class="btn" data-action="cancel-enroll">Batalkan</button><button class="btn primary" data-action="save-enroll" disabled>Simpan kartu</button></div></div>`);await refresh(false);enrollmentDialog();
    } else if(form.id==='manual-form'){
      const owner=document.querySelector('#enroll-form');
      if(!owner.reportValidity())return;
      await api('/api/cards',{uid:data.uid,name:owner.elements.name.value,user_id:owner.elements.user_id.value?Number(owner.elements.user_id.value):null});toast('Kartu berhasil didaftarkan.');await refresh(false);location.hash='cards';
    } else if(form.id==='scan-form'){const result=await api('/api/scan',data);toast(`${result.allowed?'Akses diterima':'Akses ditolak'} · ${result.name} (simulasi)`);await refresh(false);}
    else if(form.id==='user-form'){await api('/api/users',data);toast('Akun pengguna berhasil dibuat.');await navigate();}
    else if(form.id==='edit-form'){await api('/api/cards/'+form.dataset.uid,{name:data.name,user_id:data.user_id?Number(data.user_id):null},'PATCH');dialog.close();toast('Kartu diperbarui.');await refresh();}
    else if(form.id==='settings-form'){await api('/api/settings',{...data,port:Number(data.port),tls:form.elements.tls.checked});toast('Konfigurasi tersimpan. Server menghubungkan ulang MQTT.');await refresh(false);await navigate();}
  } catch(error){const el=form.querySelector('.error-text');if(el)el.textContent=error.message;else toast(error.message);}
  finally{if(button)button.disabled=false;}
});
document.addEventListener('click',async event=>{
  const button=event.target.closest('[data-action]');if(!button)return;
  const action=button.dataset.action;
  try {
    if(action==='password'){const input=button.parentElement.querySelector('input');input.type=input.type==='password'?'text':'password';button.setAttribute('aria-label',input.type==='password'?'Tampilkan kata sandi':'Sembunyikan kata sandi');}
    if(action==='logout'){await api('/api/logout',{});state=null;dialog.close();login();}
    if(action==='card-prev' || action==='card-next'){cardPage+=action==='card-prev'?-1:1;render();}
    if(action==='history-prev' || action==='history-next'){historyFilter.page=history.page+(action==='history-prev'?-1:1);await navigate();}
    if(action==='history-reset'){historyFilter={from:'',to:'',result:'',q:'',page:1};await navigate();}
    if(action==='edit'){
      const card=state.cards.find(c=>c.uid===button.dataset.uid);
      showDialog(`<form id="edit-form" data-uid="${card.uid}"><h2 id="dialog-title">Edit kartu</h2><small class="uid">${formatUid(card.uid)}</small><label>Nama pemilik<input name="name" value="${e(card.name)}" required maxlength="40"></label><label>Akun pemilik<select name="user_id">${accountOptions(card.user_id)}</select></label><div class="dialog-actions"><button class="btn" type="button" data-action="close-dialog">Batal</button><button class="btn primary" type="submit">Simpan perubahan</button></div></form>`);
    }
    if(action==='block'){
      const card=state.cards.find(c=>c.uid===button.dataset.uid);
      showDialog(`<h2 id="dialog-title">${card.active?'Blokir':'Aktifkan'} kartu?</h2><p>${e(card.name)} · ${formatUid(card.uid)}</p><p class="help">${card.active?'Kartu ini akan ditolak pada scan berikutnya. Riwayat tetap tersimpan.':'Kartu ini akan kembali mendapat izin pada scan berikutnya.'}</p><div class="dialog-actions"><button class="btn" data-action="close-dialog">Batal</button><button class="btn primary" data-action="confirm-block" data-uid="${card.uid}">${card.active?'Blokir kartu':'Aktifkan kartu'}</button></div>`);
    }
    if(action==='confirm-block'){
      const card=state.cards.find(c=>c.uid===button.dataset.uid);await api('/api/cards/'+card.uid,{active:!card.active},'PATCH');dialog.close();toast('Status kartu diperbarui.');await refresh();
    }
    if(action==='close-dialog')dialog.close();
    if(action==='cancel-enroll'){await api('/api/enroll/cancel',{});dialog.close();}
    if(action==='save-enroll'){await api('/api/enroll/save',{id:button.dataset.id});dialog.close();toast('Kartu berhasil didaftarkan.');await refresh(false);location.hash='cards';}
    if(action==='reconnect'){await api('/api/mqtt/reconnect',{});toast('Menghubungkan ulang broker MQTT.');}
    if(action==='clear-maintenance'){await api('/api/maintenance/clear',{});maintenance=await api('/api/maintenance');const box=document.querySelector('#maintenance-live');if(box)box.innerHTML=maintenanceBody();toast('Log live sensor dibersihkan.');}
    if(action==='copy-uid'){await navigator.clipboard.writeText(button.dataset.uid);toast('UID disalin: '+formatUid(button.dataset.uid));}
  }catch(error){toast(error.message);}
});
dialog.addEventListener('cancel',event=>{if(dialog.querySelector('[data-enrollment]')){event.preventDefault();api('/api/enroll/cancel',{}).then(()=>dialog.close()).catch(error=>toast(error.message));}});
window.addEventListener('hashchange',()=>{if(state)navigate().catch(error=>toast(error.message));});
try{await refresh(false);await navigate();}catch{login();}
setInterval(async()=>{
  if(!state || document.hidden)return;
  try{
    const focused=document.activeElement;
    const editing=['INPUT','SELECT','TEXTAREA'].includes(focused?.tagName);
    const repaint=['dashboard','cards'].includes(route) && !dialog.open && !editing;
    await refresh(repaint);
    if(route==='history' && !dialog.open && !editing){history=await api('/api/history?'+new URLSearchParams(historyFilter));render();}
    if(route==='settings'){const panel=document.querySelector('.status-panel');if(panel)panel.outerHTML=statusPanel();}
    enrollmentDialog();
  }catch(error){if(state)toast('Pembaruan data gagal. Periksa koneksi ke server.');}
},2000);
setInterval(async()=>{
  if(!state || document.hidden || route!=='maintenance' || dialog.open || maintenanceBusy)return;
  maintenanceBusy=true;
  try{
    maintenance=await api('/api/maintenance');
    const box=document.querySelector('#maintenance-live');
    if(box)box.innerHTML=maintenanceBody();
  }catch{}
  finally{maintenanceBusy=false;}
},1000);
