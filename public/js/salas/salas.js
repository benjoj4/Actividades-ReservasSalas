(async function () {
  'strict';
  const ROOT = document.getElementById('ucsc-salas-module');
  if (!ROOT) return;

  const TODAY = (() => {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  })();
  let rooms = [];
  let reservations = [];
  let activities = [];
  let events = [];
  let serverRole = 'DOCENTE';
  let canSwitchProfiles = false;
  let editingReservationId = null;
  let latestNotificationId = null;
  let notifications = [];
  let unreadNotifications = 0;
  let notificationAudio = null;
  let soundEnabled = false;

  try {
    const response = await fetch('/api/salas/datos', { cache: 'no-store' });
    if (!response.ok) throw new Error('No se pudieron cargar las reservas');
    const importedData = await response.json();
    rooms = importedData.rooms || [];
    reservations = importedData.reservations || [];
    activities = importedData.activities || [];
    events = [...reservations, ...activities];
    serverRole = ['DOCENTE','REVISOR','SOPORTE_ADMIN'].includes(importedData.role) ? importedData.role : 'DOCENTE';
    canSwitchProfiles = Boolean(importedData.canSwitchProfiles);
  } catch (error) {
    console.error(error);
  }

  const state = { role:serverRole, nav:'calendar', view:'week', anchor:TODAY, room:'ALL', type:'ALL', requestFilter:'ALL', selected:reservations[0]?.id || '', history:['calendar'] };

  function $id(id){ return document.getElementById(id); }

  $id('ucsc-salas-role').value=serverRole;

  function parseDate(s){ const [y,m,d]=s.split('-').map(Number); return new Date(y,m-1,d); }
  function iso(d){ return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0'); }
  function addDays(s,n){ const d=parseDate(s); d.setDate(d.getDate()+n); return iso(d); }
  function weekDays(){ const d=parseDate(state.anchor); const dow=d.getDay(); d.setDate(d.getDate()+((dow===0?-6:1-dow))); return Array.from({length:7},(_,i)=>{const x=new Date(d);x.setDate(d.getDate()+i);return iso(x);}); }
  function shortDate(s){ const d=parseDate(s); return d.toLocaleDateString('es-CL',{weekday:'short',day:'numeric',month:'short'}); }
  function fullDate(s){ const d=parseDate(s); return d.toLocaleDateString('es-CL',{weekday:'long',day:'numeric',month:'long',year:'numeric'}); }
  function minutes(t){ const [h,m]=t.split(':').map(Number); return h*60+m; }

  function saveState(){ try{ sessionStorage.setItem('ucsc_salas_role',state.role); sessionStorage.setItem('ucsc_salas_view',state.view); }catch(e){} }
  function scoped(){ return state.role==='DOCENTE'?reservations.filter(r=>r.own):reservations; }
  function filtered(items=events){ return items.filter(r=>(state.room==='ALL'||r.room===state.room||(r.roomCodes||[]).includes(state.room))&&(state.type==='ALL'||r.type===state.type)); }
  function statusLabel(s){ return {PROGRESS:'En curso',APPROVED:'Aprobada',REJECTED:'Rechazada',PENDING:'En revisión',CONFLICT:'Conflicto',PAST:'Pasada'}[s]||s; }
  function toast(message){ const el=$id('ucsc-salas-toast'); el.textContent=message; el.hidden=false; clearTimeout(el._timer); el._timer=setTimeout(()=>el.hidden=true,3000); }

  function notificationSummary(item){
    if(item.detail&&item.detail.includes('retirada')) return `${item.actor} retiró su solicitud.`;
    if(item.status==='PENDING') return `${item.requester} envió una nueva solicitud.`;
    if(item.status==='CONFLICT') return `Se detectó un conflicto para ${item.requester}.`;
    if(item.status==='APPROVED') return `La solicitud de ${item.requester} fue aprobada.`;
    if(item.status==='REJECTED') return item.detail||`La solicitud de ${item.requester} fue rechazada o cancelada.`;
    return item.detail||`La reserva cambió a ${statusLabel(item.status)}.`;
  }

  function renderNotifications(){
    const list=$id('ucsc-salas-notifications-list');
    const badge=$id('ucsc-salas-notifications-badge');
    badge.hidden=unreadNotifications===0;
    badge.textContent=unreadNotifications>99?'99+':String(unreadNotifications);
    list.replaceChildren();
    if(!notifications.length){
      const empty=document.createElement('p');empty.className='ucsc-salas-notifications-empty';empty.textContent='No hay acciones recientes.';list.append(empty);return;
    }
    notifications.slice(0,20).forEach(item=>{
      const button=document.createElement('button');button.type='button';button.className='ucsc-salas-notification-item';
      button.dataset.notificationReservation=item.reservationId;
      const title=document.createElement('strong');title.textContent=item.title||'Solicitud de reserva';
      const message=document.createElement('span');message.textContent=`${item.roomName||item.room} · ${item.date} · ${item.start}–${item.end} — ${notificationSummary(item)}`;
      const meta=document.createElement('small');meta.textContent=`${item.detail||'Actualización'} · ${item.createdAt?new Date(item.createdAt).toLocaleString('es-CL'):''}`;
      button.append(title,message,meta);list.append(button);
    });
  }

  function playNotificationSound(){
    if(!soundEnabled||!notificationAudio)return;
    if(notificationAudio.state==='suspended') notificationAudio.resume().catch(()=>{});
    const now=notificationAudio.currentTime;
    [880,1175].forEach((frequency,index)=>{
      const oscillator=notificationAudio.createOscillator();
      const gain=notificationAudio.createGain();
      oscillator.type='sine';oscillator.frequency.value=frequency;
      gain.gain.setValueAtTime(0.0001,now+index*.13);
      gain.gain.exponentialRampToValueAtTime(.12,now+index*.13+.02);
      gain.gain.exponentialRampToValueAtTime(.0001,now+index*.13+.18);
      oscillator.connect(gain);gain.connect(notificationAudio.destination);
      oscillator.start(now+index*.13);oscillator.stop(now+index*.13+.2);
    });
  }

  async function syncNotifications(initial=false){
    try{
      const url=latestNotificationId===null?'/api/salas/notificaciones':`/api/salas/notificaciones?afterId=${latestNotificationId}`;
      const response=await fetch(url,{cache:'no-store'});if(!response.ok)return;
      const data=await response.json();
      const incoming=data.notifications||[];
      if(latestNotificationId===null){
        notifications=incoming;
      }else if(incoming.length){
        const known=new Set(notifications.map(item=>item.notificationId));
        const fresh=incoming.filter(item=>!known.has(item.notificationId));
        if(fresh.length){
          notifications=[...fresh.reverse(),...notifications].slice(0,20);
          unreadNotifications+=fresh.length;
          if(!initial){
            playNotificationSound();
            const first=fresh[fresh.length-1];
            toast(`Nueva acción: ${first.title||'solicitud'} · ${first.room}`);
          }
        }
      }
      latestNotificationId=Number(data.latestId)||latestNotificationId||0;
      if(!$id('ucsc-salas-notifications-panel').hidden) unreadNotifications=0;
      renderNotifications();
    }catch(error){console.debug('No fue posible actualizar notificaciones',error);}
  }

  function enableNotificationSound(){
    const AudioContextClass=window.AudioContext||window.webkitAudioContext;
    if(!AudioContextClass){toast('Este navegador no permite notificaciones sonoras.');return;}
    notificationAudio=notificationAudio||new AudioContextClass();
    notificationAudio.resume().then(()=>{
      soundEnabled=true;
      const button=$id('ucsc-salas-notification-sound');button.textContent='Sonido activado';button.setAttribute('aria-pressed','true');
      playNotificationSound();
    }).catch(()=>toast('No se pudo activar el sonido.'));
  }

  function renderNav(){
    const items=[['calendar','Calendario'],['mine','Reservas'],['requests','Solicitudes'],['rooms','Todas las Salas']];
    if(state.role==='SOPORTE_ADMIN') items.push(['dashboard','Dashboard General'],['users','Gestión de Usuarios']);
    items.push(['reports','Reportes']);
    if(state.role==='SOPORTE_ADMIN') items.push(['audit','Auditoría']);
    $id('ucsc-salas-nav').innerHTML=items.map(i=>`<button type="button" class="ucsc-salas-nav-btn ${state.nav===i[0]?'active':''}" data-nav="${i[0]}">${i[1]}</button>`).join('');
  }

  function renderRole(){
    $id('ucsc-salas-role').value=state.role;
    $id('ucsc-salas-role-label').textContent=state.role==='SOPORTE_ADMIN'?'SOPORTE / ADMIN':state.role==='REVISOR'?'REVISOR':'DOCENTE';
  }

  function renderSummary(){
    const items=scoped();
    let cards;
    if(state.role==='DOCENTE') cards=[['En curso',items.filter(r=>r.status==='PROGRESS').length,'PROGRESS'],['Próximas',items.filter(r=>r.status==='APPROVED').length,'APPROVED'],['En revisión',items.filter(r=>r.status==='PENDING').length,'PENDING'],['Mis solicitudes',items.length,'PAST']];
    else cards=[['Pendientes',reservations.filter(r=>r.status==='PENDING').length,'PENDING'],['Aprobadas',reservations.filter(r=>r.status==='APPROVED'||r.status==='PROGRESS').length,'APPROVED'],['Conflictos',reservations.filter(r=>r.status==='CONFLICT').length,'CONFLICT'],['Total reservas',reservations.length,'PAST']];
    $id('ucsc-salas-summary').innerHTML=cards.map(c=>`<button type="button" class="ucsc-salas-summary-card ${state.requestFilter===c[2]?'active':''}" data-summary-status="${c[2]}"><span>${c[0]}</span><strong>${c[1]}</strong></button>`).join('');
  }

  function renderToolbar(){
    document.querySelectorAll('[data-view]').forEach(b=>b.classList.toggle('active',b.dataset.view===state.view));
    $id('ucsc-salas-period-label').textContent=state.view==='day'?fullDate(state.anchor):state.view==='month'?parseDate(state.anchor).toLocaleDateString('es-CL',{month:'long',year:'numeric'}):weekDays()[0]+' – '+weekDays()[6];
  }

  function eventHTML(r){
    const top=Math.max(0,(minutes(r.start)-480)*.9);
    const height=Math.max(38,(minutes(r.end)-minutes(r.start))*.9-3);
    const cls=r.source==='ACTIVITY'?'activity':String(r.status||'pending').toLowerCase();
    return `<button type="button" class="ucsc-salas-event ${cls}" style="top:${top}px;height:${height}px" data-reservation="${r.id}" title="Origen: ${r.sourceLabel||'Sistema de Reservas de Salas'}"><strong>${r.roomName||r.room} · ${r.start}–${r.end}</strong><span>${r.title}</span><small>${r.source==='ACTIVITY'?'Actividad':'Reserva'}</small></button>`;
  }

  function renderWeek(){
    const days=weekDays(), data=filtered();
    return `<div class="ucsc-salas-week"><div class="ucsc-salas-week-grid"><div class="ucsc-salas-week-head">Hora</div>${days.map(d=>`<div class="ucsc-salas-week-head ${d===TODAY?'today':''}">${shortDate(d)}${d===TODAY?' · Hoy':''}</div>`).join('')}</div><div class="ucsc-salas-week-grid"><div>${Array.from({length:13},(_,i)=>`<div class="ucsc-salas-hour">${String(i+8).padStart(2,'0')}:00</div>`).join('')}</div>${days.map(d=>`<div class="ucsc-salas-day-col">${Array.from({length:12},(_,i)=>{const h=String(i+8).padStart(2,'0');return `<div class="ucsc-salas-slot" data-slot-date="${d}" data-slot-start="${h}:00" data-slot-end="${String(i+9).padStart(2,'0')}:00"></div>`;}).join('')}${data.filter(r=>r.date===d).map(eventHTML).join('')}</div>`).join('')}</div></div>`;
  }

  function renderDay(){
    const data=filtered().filter(r=>r.date===state.anchor);
    return `<div class="ucsc-salas-week"><div class="ucsc-salas-week-grid"><div class="ucsc-salas-week-head">Hora</div><div class="ucsc-salas-week-head today">${fullDate(state.anchor)}</div></div><div class="ucsc-salas-week-grid"><div>${Array.from({length:13},(_,i)=>`<div class="ucsc-salas-hour">${String(i+8).padStart(2,'0')}:00</div>`).join('')}</div><div class="ucsc-salas-day-col">${Array.from({length:12},(_,i)=>{const h=String(i+8).padStart(2,'0');return `<div class="ucsc-salas-slot" data-slot-date="${state.anchor}" data-slot-start="${h}:00" data-slot-end="${String(i+9).padStart(2,'0')}:00"></div>`;}).join('')}${data.map(eventHTML).join('')}</div></div></div>`;
  }

  function renderMonth(){
    const d=parseDate(state.anchor), y=d.getFullYear(), m=d.getMonth(), first=new Date(y,m,1), last=new Date(y,m+1,0); let offset=first.getDay(); offset=offset===0?6:offset-1;
    const count=Math.ceil((offset+last.getDate())/7)*7, data=filtered();
    const cells=Array.from({length:count},(_,i)=>{const n=i-offset+1;if(n<1||n>last.getDate())return '<div class="ucsc-salas-month-day"></div>';const ds=iso(new Date(y,m,n));return `<div class="ucsc-salas-month-day" data-month-date="${ds}"><strong>${n}</strong>${data.filter(r=>r.date===ds).slice(0,3).map(r=>`<button type="button" data-reservation="${r.id}">${r.source==='ACTIVITY'?'Actividad':'Reserva'} · ${r.start} ${r.title}</button>`).join('')}</div>`;});
    return `<div class="ucsc-salas-month"><div class="ucsc-salas-month-head">${['Lun','Mar','Mié','Jue','Vie','Sáb','Dom'].map(x=>`<div>${x}</div>`).join('')}</div><div class="ucsc-salas-month-grid">${cells.join('')}</div></div>`;
  }

  function renderList(items,title){
    if(!items.length) return `<div class="ucsc-salas-list"><p>No hay reservas que coincidan con la consulta.</p></div>`;
    return `<div class="ucsc-salas-list"><h2>${title||'Reservas'}</h2>${items.map(r=>`<button type="button" class="ucsc-salas-list-item" data-reservation="${r.id}"><div><strong>${r.title}</strong><span>${fullDate(r.date)} · ${r.start}–${r.end} · ${r.roomName||r.room}</span><small>${r.sourceLabel||'Sistema de Reservas de Salas'}</small></div><span class="ucsc-salas-status ${r.source==='ACTIVITY'?'activity':String(r.status).toLowerCase()}">${r.source==='ACTIVITY'?'Actividad':statusLabel(r.status)}</span></button>`).join('')}</div>`;
  }

  function renderRequests(){
    if(state.role==='DOCENTE') return renderList(scoped(),'Mis solicitudes enviadas');
    let queue=reservations.filter(r=>['PENDING','CONFLICT','APPROVED','REJECTED','PROGRESS','PAST'].includes(r.status));
    if(state.requestFilter==='PENDING') queue=queue.filter(r=>['PENDING','CONFLICT'].includes(r.status));
    if(state.requestFilter==='APPROVED') queue=queue.filter(r=>['APPROVED','PROGRESS'].includes(r.status));
    if(state.requestFilter==='CONFLICT') queue=queue.filter(r=>r.status==='CONFLICT');
    if(state.requestFilter==='REJECTED') queue=queue.filter(r=>r.status==='REJECTED');
    if(state.requestFilter==='PAST') queue=queue.filter(r=>r.status==='PAST');

    const selected=queue.find(r=>r.id===state.selected)||queue[0];
    const filterLabels={ALL:'Todas',PENDING:'Pendientes',APPROVED:'Aprobadas',CONFLICT:'Conflictos',REJECTED:'Rechazadas',PAST:'Pasadas'};
    const filters=['ALL','PENDING','APPROVED','CONFLICT','REJECTED','PAST'].map(filter=>`<button type="button" class="ucsc-salas-request-filter ${state.requestFilter===filter?'active':''}" data-request-filter="${filter}">${filterLabels[filter]}</button>`).join('');

    return `<div class="ucsc-salas-request-filters">${filters}</div><div class="ucsc-salas-master-detail"><div class="ucsc-salas-queue"><h2>Cola de solicitudes · ${filterLabels[state.requestFilter]}</h2>${queue.length?queue.map(r=>`<button type="button" class="ucsc-salas-request ${selected&&selected.id===r.id?'selected':''}" data-select-request="${r.id}"><strong>${r.id} · ${r.roomName||r.room}</strong><br><span>${r.title}</span><br><small>${shortDate(r.date)} · ${r.start}–${r.end}</small><br><span class="ucsc-salas-status ${r.status.toLowerCase()}">${statusLabel(r.status)}</span></button>`).join(''):'<p>No hay solicitudes en este filtro.</p>'}</div><div class="ucsc-salas-detail-card">${selected?detailCard(selected):'<p>Selecciona una solicitud para ver su detalle.</p>'}</div></div>`;
  }

  function detailCard(r){
    return `<h2>${r.title}</h2><p><span class="ucsc-salas-origin">Origen: ${r.sourceLabel||'Sistema de Reservas de Salas'}</span></p><p><span class="ucsc-salas-status ${String(r.status).toLowerCase()}">${statusLabel(r.status)}</span></p><div class="ucsc-salas-detail-grid"><div><span>Solicitante</span><strong>${r.requester}</strong></div><div><span>Unidad</span><strong>${r.unit}</strong></div><div><span>Sala</span><strong>${r.roomName||r.room}</strong></div><div><span>Fecha y horario</span><strong>${fullDate(r.date)} · ${r.start}–${r.end}</strong></div><div><span>Capacidad</span><strong>${r.capacity} personas</strong></div><div><span>Equipamiento</span><strong>${r.equipment}</strong></div></div><h3>Justificación</h3><p>${r.notes||'Sin observaciones.'}</p><h3>Historial</h3>${r.history.map(h=>`<p><small>${h}</small></p>`).join('')}${moderationControls(r)}`;
  }

  function renderRooms(){
    return `<div class="ucsc-salas-rooms-grid">${rooms.map(room=>`<article class="ucsc-salas-room-card"><h3>${room.code}</h3><p>${room.building}<br>${room.name} · Capacidad ${room.capacity}</p><span class="ucsc-salas-status ${room.status==='MAINTENANCE'?'conflict':'approved'}">${room.status==='MAINTENANCE'?'Mantención':'Disponible'}</span><p><button type="button" class="ucsc-salas-primary" data-room-reserve="${room.code}">Reservar</button>${state.role==='SOPORTE_ADMIN'?` <button type="button" data-rename-room="${room.code}">Cambiar nombre</button><button type="button" data-toggle-room="${room.code}">${room.status==='MAINTENANCE'?'Habilitar sala':'Marcar mantención'}</button>`:''}</p></article>`).join('')}</div>`;
  }

  function renderDashboard(){
    const occupancy=Math.round(reservations.filter(r=>r.status==='APPROVED'||r.status==='PROGRESS').length/reservations.length*100);
    return `<div class="ucsc-salas-reports"><h2>Dashboard General</h2><div class="ucsc-salas-summary">${[['Ocupación',occupancy+'%','APPROVED'],['Pendientes',reservations.filter(r=>r.status==='PENDING').length,'PENDING'],['Conflictos',reservations.filter(r=>r.status==='CONFLICT').length,'CONFLICT'],['Salas',rooms.length,'PAST']].map(x=>`<div class="ucsc-salas-summary-card"><span>${x[0]}</span><strong>${x[1]}</strong></div>`).join('')}</div><p>Próximos eventos y ocupación por sala están disponibles desde el calendario y el módulo de reportes.</p></div>`;
  }

  function renderReports(){
    return `<div class="ucsc-salas-reports"><h2>Reportes y Auditoría de Uso</h2>${rooms.map(r=>{const n=reservations.filter(x=>x.room===r.code).length;return `<p><strong>${r.code}</strong> · ${n} reservas <progress max="10" value="${n}"></progress></p>`;}).join('')}</div>`;
  }

  function renderUsers(users){
    const rows=(users||[]).map(user=>`<tr class="ucsc-salas-user-row" data-user-rut="${user.rut}" tabindex="0"><td><strong>${user.rut}</strong></td><td>${user.nombre||'Sin nombre'}</td><td>${user.correo||'Sin correo'}</td><td><span class="ucsc-salas-status ${String(user.rol||'DOCENTE').toLowerCase()}">${user.rol||'DOCENTE'}</span></td></tr>`).join('');
    return `<div class="ucsc-salas-user-manager"><div class="ucsc-salas-user-form-card"><div class="ucsc-salas-user-form-head"><h2 id="ucsc-salas-user-form-title">Agregar usuario</h2><button type="button" id="ucsc-salas-user-new" class="ucsc-salas-secondary-button">Nuevo usuario</button></div><form id="ucsc-salas-user-form"><div class="ucsc-salas-form-grid"><label>RUT<input name="rut" maxlength="12" required placeholder="Ej: 12345678"></label><label>Contraseña<input name="contrasena" maxlength="12" type="password" placeholder="Déjala vacía para conservar la actual"></label><label>Nombre<input name="nombre" maxlength="50" required></label><label>Correo (opcional)<input name="correo" maxlength="100" type="email"></label><label>Rol<select name="role" required><option value="DOCENTE">Docente · puede solicitar</option><option value="REVISOR">Revisor autorizado</option><option value="SOPORTE_ADMIN">Soporte / Admin (cuenta existente)</option></select></label></div><footer><button class="ucsc-salas-primary" type="submit">Guardar usuario</button></footer></form></div><div class="ucsc-salas-user-list-card"><div class="ucsc-salas-user-list-head"><h2>Usuarios registrados</h2><input id="ucsc-salas-user-search" type="search" placeholder="Buscar usuario..."></div><div class="ucsc-salas-user-table"><table><thead><tr><th>RUT</th><th>Nombre</th><th>Correo</th><th>Rol</th></tr></thead><tbody id="ucsc-salas-user-rows">${rows}</tbody></table></div></div></div>`;
  }

  async function openUsers(){
    if(state.role!=='SOPORTE_ADMIN') return;
    const el=$id('ucsc-salas-workspace');
    el.innerHTML='<div class="ucsc-salas-reports"><p>Cargando usuarios...</p></div>';
    try{
      const response=await fetch('/api/salas/usuarios',{cache:'no-store'});
      const data=await response.json();
      if(!response.ok) throw new Error(data.error || 'No se pudieron cargar los usuarios');
      el.innerHTML=renderUsers(data.users);
      const form=$id('ucsc-salas-user-form');
      const rutInput=form.elements.rut;
      const title=$id('ucsc-salas-user-form-title');

      function resetUserForm(){
        form.reset(); rutInput.readOnly=false; title.textContent='Agregar usuario';
        form.querySelector('button[type="submit"]').textContent='Guardar usuario';
        document.querySelectorAll('.ucsc-salas-user-row.selected').forEach(row=>row.classList.remove('selected'));
      }

      $id('ucsc-salas-user-new').addEventListener('click',resetUserForm);
      $id('ucsc-salas-user-search').addEventListener('input',event=>{
        const term=event.target.value.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
        document.querySelectorAll('.ucsc-salas-user-row').forEach(row=>{
          const text=row.innerText.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
          row.hidden=!text.includes(term);
        });
      });

      document.querySelectorAll('.ucsc-salas-user-row').forEach(row=>{
        const selectUser=()=>{
          const user=(data.users||[]).find(item=>item.rut===row.dataset.userRut); if(!user)return;
          document.querySelectorAll('.ucsc-salas-user-row.selected').forEach(item=>item.classList.remove('selected'));
          row.classList.add('selected'); title.textContent='Editar usuario'; rutInput.value=user.rut; rutInput.readOnly=true;
          form.elements.nombre.value=user.nombre||''; form.elements.correo.value=user.correo||'';
          form.elements.contrasena.value=''; form.elements.role.value=user.rol||'DOCENTE';
          form.querySelector('button[type="submit"]').textContent='Actualizar usuario';
          form.scrollIntoView({behavior:'smooth',block:'nearest'});
        };
        row.addEventListener('click',selectUser);
        row.addEventListener('keydown',event=>{if(event.key==='Enter'||event.key===' ')selectUser();});
      });

      form.addEventListener('submit',event=>{
        event.preventDefault();
        const payload=Object.fromEntries(new FormData(form).entries());
        confirmModeration('Guardar usuario','Se creará o actualizará el usuario y su rol de Reserva de Salas.','Guardar',async()=>{
          const saveResponse=await fetch('/api/salas/usuarios',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
          const saveData=await saveResponse.json();
          if(!saveResponse.ok){toast(saveData.error||'No se pudo guardar');return;}
          toast('Usuario guardado');openUsers();
        });
      });
    }catch(error){el.innerHTML=`<div class="ucsc-salas-reports"><p>${error.message}</p></div>`;}
  }

  function openDetail(id){
    const r=events.find(x=>x.id===id); if(!r)return;
    state.selected=id;
    $id('ucsc-salas-detail-code').textContent=(r.source==='ACTIVITY'?'Actividad ACT-'+r.activityId:r.id)+' · '+(r.roomName||r.room);
    $id('ucsc-salas-detail-title').textContent=r.title;
    if(r.source==='ACTIVITY'){
      $id('ucsc-salas-detail-body').innerHTML=`<p><span class="ucsc-salas-origin">Origen: Sistema de Actividades</span></p><div class="ucsc-salas-detail-grid"><div><span>Responsable</span><strong>${r.responsible}</strong></div><div><span>Organización</span><strong>${r.organization}</strong></div><div><span>Lugar</span><strong>${r.place}</strong></div><div><span>Fecha y horario</span><strong>${fullDate(r.date)} · ${r.start}–${r.end}</strong></div><div><span>Solicitante</span><strong>${r.requester}</strong></div><div><span>Autoridad invitada</span><strong>${r.authority||'N/A'}</strong></div></div><h3>Recursos asociados</h3><p>${r.resources||'Sin requerimientos.'}</p><p>Esta actividad ocupa su bloque horario. Para editarla, usa el sistema de Actividades.</p><div class="ucsc-salas-detail-actions"><a class="ucsc-salas-origin-link" href="/dashboard?activity=${encodeURIComponent(r.activityId)}">Abrir en Actividades</a></div>`;
    }else{
      $id('ucsc-salas-detail-body').innerHTML=`<p><span class="ucsc-salas-origin">Origen: Sistema de Reservas de Salas</span> <span class="ucsc-salas-status ${String(r.status).toLowerCase()}">${statusLabel(r.status)}</span></p><div class="ucsc-salas-detail-grid"><div><span>Solicitante</span><strong>${r.requester}</strong></div><div><span>Unidad</span><strong>${r.unit}</strong></div><div><span>Sala</span><strong>${r.roomName||r.room}</strong></div><div><span>Fecha y horario</span><strong>${fullDate(r.date)} · ${r.start}–${r.end}</strong></div><div><span>Capacidad</span><strong>${r.capacity} personas</strong></div><div><span>Equipamiento</span><strong>${r.equipment}</strong></div>${r.recurrenceGroupId?`<div><span>Recurrencia</span><strong>${r.recurrenceFrequency} hasta ${r.recurrenceEndDate}</strong></div>`:''}</div><h3>Justificación</h3><p>${r.notes||'Sin observaciones.'}</p>${moderationControls(r)}${state.role==='SOPORTE_ADMIN'||state.role==='REVISOR'||(state.role==='DOCENTE'&&r.own)?`<div class="ucsc-salas-detail-actions"><button type="button" data-edit-reservation="${r.id}">Editar esta ocurrencia</button>${state.role==='SOPORTE_ADMIN'||r.own?`<button type="button" data-cancel="${r.id}">Cancelar reserva</button>`:''}</div>`:''}`;
    }
    if(state.role==='DOCENTE'){
      $id('ucsc-salas-detail-body').querySelector('[data-edit-reservation]')?.remove();
      const withdrawButton=$id('ucsc-salas-detail-body').querySelector('[data-cancel]');
      if(withdrawButton) withdrawButton.textContent='Retirar solicitud';
    }
    $id('ucsc-salas-drawer').classList.add('open');$id('ucsc-salas-backdrop').hidden=false;
  }
  function closeDetail(){ $id('ucsc-salas-drawer').classList.remove('open');$id('ucsc-salas-backdrop').hidden=true; }
  function openModal(prefill, reservation=null){
    editingReservationId=reservation?.id||null;
    $id('ucsc-salas-form-date').value=prefill?.date||state.anchor;
    $id('ucsc-salas-form-room').value=prefill?.room||'CH-101';
    $id('ucsc-salas-form-start').value=prefill?.start||'14:00';
    $id('ucsc-salas-form-end').value=prefill?.end||'16:00';
    $id('ucsc-salas-form-title').value=prefill?.title||'';
    $id('ucsc-salas-form-type').value=prefill?.type||'Clase Regular';
    $id('ucsc-salas-form-capacity').value=prefill?.capacity||35;
    $id('ucsc-salas-form-equipment').value=prefill?.equipment||'Estándar';
    $id('ucsc-salas-form-notes').value=prefill?.notes||'';
    $id('ucsc-salas-form-recurrence').checked=Boolean(reservation?.recurrenceGroupId);
    $id('ucsc-salas-form-frequency').value=reservation?.recurrenceFrequency||'WEEKLY';
    $id('ucsc-salas-form-end-date').value=reservation?.recurrenceEndDate||addDays($id('ucsc-salas-form-date').value,30);
    $id('ucsc-salas-form-recurrence').disabled=Boolean(reservation);
    $id('ucsc-salas-form-frequency').disabled=Boolean(reservation);
    $id('ucsc-salas-form-end-date').disabled=Boolean(reservation);
    $id('ucsc-salas-modal-title').textContent=reservation?'Editar ocurrencia de reserva':'Nueva reserva';
    $id('ucsc-salas-form').querySelector('button[type="submit"]').textContent=reservation?'Guardar cambios':'Guardar reserva';
    toggleRecurrenceFields();
    updateActivityConflictNotice();
    $id('ucsc-salas-modal').hidden=false;$id('ucsc-salas-modal').classList.add('open');
  }
  function toggleRecurrenceFields(){
    const visible=$id('ucsc-salas-form-recurrence').checked;
    $id('ucsc-salas-recurrence-frequency-wrap').hidden=!visible;
    $id('ucsc-salas-recurrence-end-wrap').hidden=!visible;
    $id('ucsc-salas-form-end-date').required=visible;
  }
  function closeModal(){ $id('ucsc-salas-modal').classList.remove('open'); $id('ucsc-salas-modal').hidden=true; editingReservationId=null; }

  function getActivityConflicts(date, room, start, end){
    if(!date||!room||!start||!end||minutes(end)<=minutes(start)) return [];
    return activities.filter(activity=>
      activity.date===date &&
      (activity.room===room||(activity.roomCodes||[]).includes(room)) &&
      activity.start && activity.end &&
      minutes(start)<minutes(activity.end) && minutes(end)>minutes(activity.start)
    );
  }

  function updateActivityConflictNotice(){
    const notice=$id('ucsc-salas-conflict');
    const conflicts=getActivityConflicts(
      $id('ucsc-salas-form-date').value,
      $id('ucsc-salas-form-room').value,
      $id('ucsc-salas-form-start').value,
      $id('ucsc-salas-form-end').value
    );
    if(!conflicts.length){notice.hidden=true;notice.textContent='';return;}
    const details=conflicts.map(activity=>`${activity.title} (${activity.start}–${activity.end}, ${activity.place||activity.roomName||activity.room})`).join('; ');
    notice.textContent=`Posible cruce con una actividad del Sistema de Actividades: ${details}. La reserva puede registrarse, pero quedará en estado Conflicto.`;
    notice.hidden=false;
  }

  async function refreshReservations(showError=true, forceRender=true){
    try{
      const response=await fetch('/api/salas/datos',{cache:'no-store'});if(!response.ok)throw new Error('No se pudo sincronizar');
      const data=await response.json();rooms=data.rooms||rooms;reservations=data.reservations||[];activities=data.activities||[];events=[...reservations,...activities];
      const effectiveRole=['DOCENTE','REVISOR','SOPORTE_ADMIN'].includes(data.role)?data.role:'DOCENTE';
      if(state.role!==effectiveRole) state.role=effectiveRole;
      serverRole=effectiveRole;canSwitchProfiles=Boolean(data.canSwitchProfiles);
      populateRoomSelectors();renderRole();renderNav();renderSummary();renderToolbar();
      if(forceRender && state.nav!=='users') renderWorkspace();
    }catch(error){if(showError)toast('No fue posible sincronizar');}
  }

  function populateRoomSelectors(){
    const roomFilter=$id('ucsc-salas-room-filter');
    const formRoom=$id('ucsc-salas-form-room');
    rooms.forEach(room=>{
      [roomFilter,formRoom].forEach(select=>{
        const existing=[...select.options].find(option=>option.value===room.code);
        if(existing) existing.textContent=`${room.code} · ${room.name}`;
        else select.add(new Option(`${room.code} · ${room.name}`,room.code));
      });
    });
  }

  $id('ucsc-salas-role').addEventListener('change',e=>{e.target.value=state.role;});

  $id('ucsc-salas-notifications-button').addEventListener('click',()=>{
    const panel=$id('ucsc-salas-notifications-panel');
    panel.hidden=!panel.hidden;
    $id('ucsc-salas-notifications-button').setAttribute('aria-expanded',String(!panel.hidden));
    if(!panel.hidden){unreadNotifications=0;renderNotifications();}
  });
  $id('ucsc-salas-notification-sound').addEventListener('click',()=>{
    if(soundEnabled){soundEnabled=false;$id('ucsc-salas-notification-sound').textContent='Activar sonido';$id('ucsc-salas-notification-sound').setAttribute('aria-pressed','false');return;}
    enableNotificationSound();
  });
  $id('ucsc-salas-notifications-list').addEventListener('click',async event=>{
    const item=event.target.closest('[data-notification-reservation]');if(!item)return;
    const panel=$id('ucsc-salas-notifications-panel');panel.hidden=true;
    $id('ucsc-salas-notifications-button').setAttribute('aria-expanded','false');
    unreadNotifications=0;renderNotifications();await refreshReservations(false,false);openDetail(item.dataset.notificationReservation);
  });

  $id('ucsc-salas-backdrop').addEventListener('click',closeDetail);
  $id('ucsc-salas-today').addEventListener('click',()=>{state.anchor=TODAY;renderToolbar();renderWorkspace();});
  $id('ucsc-salas-date').addEventListener('change',e=>{state.anchor=e.target.value||TODAY;renderToolbar();renderWorkspace();});
  $id('ucsc-salas-room-filter').addEventListener('change',e=>{state.room=e.target.value;renderWorkspace();});
  $id('ucsc-salas-type-filter').addEventListener('change',e=>{state.type=e.target.value;renderWorkspace();});
  $id('ucsc-salas-new').addEventListener('click',()=>openModal({date:state.anchor,room:rooms[0]?.code||'CH-101',start:'14:00',end:'16:00'}));

  $id('ucsc-salas-form').addEventListener('submit',async e=>{
    e.preventDefault();
    if(!['DOCENTE','REVISOR','SOPORTE_ADMIN'].includes(state.role)){toast('No se pudo determinar el perfil');return;}
    const isEditing=Boolean(editingReservationId);
    const recurring=$id('ucsc-salas-form-recurrence').checked;
    const payload={date:$id('ucsc-salas-form-date').value,room:$id('ucsc-salas-form-room').value,start:$id('ucsc-salas-form-start').value,end:$id('ucsc-salas-form-end').value,title:$id('ucsc-salas-form-title').value.trim(),type:$id('ucsc-salas-form-type').value,capacity:Number($id('ucsc-salas-form-capacity').value)||35,equipment:$id('ucsc-salas-form-equipment').value||'Estándar',notes:$id('ucsc-salas-form-notes').value||'Sin observaciones.',recurrence:recurring,recurrenceFrequency:recurring?$id('ucsc-salas-form-frequency').value:null,recurrenceEndDate:recurring?$id('ucsc-salas-form-end-date').value:null};
    if(!payload.title||minutes(payload.end)<=minutes(payload.start)){toast('Completa la actividad y un horario válido');return;}
    const url=editingReservationId?`/api/salas/reservas/${encodeURIComponent(editingReservationId)}`:'/api/salas/reservas';
    const response=await fetch(url,{method:isEditing?'PATCH':'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});const data=await response.json();if(!response.ok){toast(data.error||'No se pudo guardar la reserva');return;}closeModal();closeDetail();toast(data.occurrences>1?`Serie creada: ${data.occurrences} reservas`:data.status==='CONFLICT'?'Reserva registrada con conflicto horario':isEditing?'Ocurrencia actualizada':'Reserva registrada');await refreshReservations(false);
  });

  $id('ucsc-salas-form-recurrence').addEventListener('change',toggleRecurrenceFields);
  ['ucsc-salas-form-date','ucsc-salas-form-room','ucsc-salas-form-start','ucsc-salas-form-end'].forEach(id=>{
    $id(id).addEventListener('input',updateActivityConflictNotice);
    $id(id).addEventListener('change',updateActivityConflictNotice);
  });

  function findTimeConflict(r){
    return events.find(other=>other.id!==r.id&&other.date===r.date&&(other.room===r.room||(other.roomCodes||[]).includes(r.room))&&['APPROVED','PROGRESS'].includes(other.status)&&minutes(r.start)<minutes(other.end)&&minutes(r.end)>minutes(r.start));
  }

  function canModerate(r){
    return state.role==='SOPORTE_ADMIN'||(state.role==='REVISOR'&&['PENDING','CONFLICT'].includes(r.status));
  }

  function confirmModeration(title,text,confirmLabel,callback){
    if(window.Swal){
      Swal.fire({title,text,icon:'warning',showCancelButton:true,confirmButtonColor:'#c81e2b',cancelButtonColor:'#64748b',confirmButtonText:confirmLabel,cancelButtonText:'Cancelar'})
        .then(result=>{if(result.isConfirmed)callback();});
    }else if(window.confirm(text)) callback();
  }

  function moderationControls(r){
    const clash=findTimeConflict(r);
    const conflictNote=clash?`<p class="ucsc-salas-conflict">Existe conflicto con ${clash.title} (${clash.start}–${clash.end}).</p>`:'';

    if(!canModerate(r)) return '<p><strong>Esta solicitud ya fue resuelta o no admite más cambios.</strong></p>';
    return `${conflictNote}<div class="ucsc-salas-detail-actions"><button type="button" data-moderate="APPROVED" data-id="${r.id}" ${clash?'disabled':''}>Aprobar</button><button type="button" data-moderate="REJECTED" data-id="${r.id}">Rechazar</button><button type="button" data-moderate="PENDING" data-id="${r.id}">Mantener en revisión</button></div>`;
  }

  function renderWorkspace(){
    const el=$id('ucsc-salas-workspace');
    if(state.nav==='calendar') el.innerHTML=state.view==='day'?renderDay():state.view==='month'?renderMonth():renderWeek();
    else if(state.nav==='mine') el.innerHTML=renderList(filtered(),'Actividades y reservas de todos los sistemas');
    else if(state.nav==='requests') el.innerHTML=renderRequests();
    else if(state.nav==='rooms') el.innerHTML=renderRooms();
    else if(state.nav==='dashboard') el.innerHTML=renderDashboard();
    else if(state.nav==='users') openUsers();
    else el.innerHTML=renderReports();
  }

  ROOT.addEventListener('click',async e=>{
    const el=e.target.closest('[data-nav],[data-view],[data-period],[data-reservation],[data-edit-reservation],[data-slot-date],[data-month-date],[data-select-request],[data-summary-status],[data-request-filter],[data-room-reserve],[data-toggle-room],[data-rename-room],[data-moderate],[data-admin-status],[data-cancel],[data-action]');
    if(!el)return;

    if(el.dataset.nav){state.nav=el.dataset.nav;renderNav();renderSummary();renderToolbar();renderWorkspace();saveState();return;}
    if(el.dataset.summaryStatus){
      if(state.role==='DOCENTE') state.nav='requests';
      else {
        state.nav='requests';
        state.requestFilter=el.dataset.summaryStatus==='APPROVED'?'APPROVED':el.dataset.summaryStatus==='CONFLICT'?'CONFLICT':el.dataset.summaryStatus==='PENDING'?'PENDING':'ALL';
      }
      renderNav();renderSummary();renderWorkspace();return;
    }
    if(el.dataset.requestFilter){state.requestFilter=el.dataset.requestFilter;renderWorkspace();return;}
    if(el.dataset.view){state.view=el.dataset.view;renderToolbar();renderWorkspace();saveState();return;}
    if(el.dataset.period){state.anchor=addDays(state.anchor,el.dataset.period==='prev'?(state.view==='month'?-28:-7):(state.view==='month'?28:7));renderToolbar();renderWorkspace();return;}
    if(el.dataset.reservation){openDetail(el.dataset.reservation);return;}
    if(el.dataset.editReservation){
      if(state.role==='DOCENTE')return;
      const reservation=reservations.find(item=>item.id===el.dataset.editReservation);
      if(reservation){closeDetail();openModal(reservation,reservation);}
      return;
    }
    if(el.dataset.slotDate){openModal({date:el.dataset.slotDate,start:el.dataset.slotStart,end:el.dataset.slotEnd,room:state.room==='ALL'?(rooms[0]?.code||'CH-101'):state.room});return;}
    if(el.dataset.monthDate){state.anchor=el.dataset.monthDate;state.view='day';renderToolbar();renderWorkspace();return;}
    if(el.dataset.selectRequest){state.selected=el.dataset.selectRequest;renderWorkspace();return;}
    if(el.dataset.toggleRoom){
      if(state.role!=='SOPORTE_ADMIN')return;
      const room=rooms.find(item=>item.code===el.dataset.toggleRoom);if(!room)return;
      const saveResponse=await fetch('/api/salas/salas',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({rooms:[{code:room.code,name:room.name,status:room.status==='MAINTENANCE'?'AVAILABLE':'MAINTENANCE'}]})});
      const saveData=await saveResponse.json();if(!saveResponse.ok){toast(saveData.error||'No se pudo actualizar la sala');return;}
      toast('Sala actualizada');await refreshReservations(false);return;
    }
    if(el.dataset.renameRoom){
      if(state.role!=='SOPORTE_ADMIN')return;
      const room=rooms.find(item=>item.code===el.dataset.renameRoom);if(!room)return;
      const newName=window.prompt(`Nuevo nombre visible para ${room.code}:`,room.name);
      if(newName===null)return;
      const saveResponse=await fetch('/api/salas/salas',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({rooms:[{code:room.code,name:newName.trim(),status:room.status}]})});
      const saveData=await saveResponse.json();if(!saveResponse.ok){toast(saveData.error||'No se pudo renombrar la sala');return;}
      toast('Nombre de sala actualizado');await refreshReservations(false);return;
    }
    if(el.dataset.roomReserve){openModal({date:state.anchor,room:el.dataset.roomReserve,start:'14:00',end:'16:00'});return;}

    if(el.dataset.moderate){
      const r=reservations.find(x=>x.id===el.dataset.id); if(!r||!canModerate(r))return;
      const status=el.dataset.moderate;if(status==='APPROVED'&&findTimeConflict(r)){toast('No se puede aprobar: existe conflicto horario');return;}
      const labels={APPROVED:['Aprobar reserva','Confirmarás que la reserva quedará aprobada.','Sí, aprobar'],REJECTED:['Rechazar reserva','Confirmarás que la reserva será rechazada.','Sí, rechazar'],PENDING:['Mantener en revisión','La reserva permanecerá pendiente.','Mantener revisión']};
      confirmModeration(labels[status][0],labels[status][1],labels[status][2],async()=>{
        const response=await fetch(`/api/salas/reservas/${encodeURIComponent(r.id)}/estado`,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({status})});
        const data=await response.json();if(!response.ok){toast(data.error||'No se pudo actualizar');return;}toast(status==='APPROVED'?'Reserva aprobada':status==='REJECTED'?'Reserva rechazada':'Reserva mantenida en revisión');await refreshReservations(false);
      });return;
    }

    if(el.dataset.adminStatus){
      if(state.role!=='REVISOR')return;
      const r=reservations.find(x=>x.id===el.dataset.id);if(!r)return;
      const status=el.dataset.status;if(status==='APPROVED'&&(r.approvedOnce||r.status==='APPROVED'||findTimeConflict(r))){toast('Reserva ya aprobada o con conflicto');return;}
      const labels={APPROVED:['Aprobar reserva','Confirmarás que la reserva quedará aprobada.','Sí, aprobar'],REJECTED:['Rechazar reserva','Confirmarás que la reserva será rechazada.','Sí, rechazar'],PENDING:['Mantener en revisión','La reserva permanecerá pendiente.','Mantener revisión']};
      confirmModeration(labels[status][0],labels[status][1],labels[status][2],async()=>{
        const response=await fetch(`/api/salas/reservas/${encodeURIComponent(r.id)}/estado`,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({status})});
        const data=await response.json();if(!response.ok){toast(data.error||'No se pudo actualizar');return;}toast(status==='APPROVED'?'Reserva aprobada':status==='REJECTED'?'Reserva rechazada':'Reserva mantenida en revisión');await refreshReservations(false);
      });return;
    }

    if(el.dataset.cancel){
      confirmModeration('Cancelar reserva','Confirmarás la cancelación de esta reserva.','Sí, cancelar',async()=>{
        const response=await fetch(`/api/salas/reservas/${encodeURIComponent(el.dataset.cancel)}`,{method:'DELETE'});const data=await response.json();if(!response.ok){toast(data.error||'No se pudo cancelar');return;}closeDetail();await refreshReservations(false);
      });return;
    }
    if(el.dataset.action==='close-detail')closeDetail();
    if(el.dataset.action==='close-modal')closeModal();
  });

  setInterval(()=>refreshReservations(false,false),10000);
  syncNotifications(true);
  setInterval(()=>syncNotifications(false),10000);
  renderNav();renderRole();renderSummary();renderToolbar();renderWorkspace();
  populateRoomSelectors();
  const reservationFromCalendar=new URLSearchParams(window.location.search).get('reservation');
  if(reservationFromCalendar) openDetail(reservationFromCalendar);
})();
