// app.js — Listerfy main app logic
window.currentUser = null;
window.currentProfile = null;
window.activeListId = null;
const AVATAR_COLORS = ['#16a34a','#0284c7','#7c3aed','#db2777','#ea580c','#0891b2','#65a30d','#d97706','#0e7490','#b45309'];
window.avatarColor = function(str) {
  str = str || ''; var h = 0;
  for (var i = 0; i < str.length; i++) h = str.charCodeAt(i) + ((h << 5) - h);
  return AVATAR_COLORS[Math.abs(h) % AVATAR_COLORS.length];
}
window.avatarInitials = function(n) {
  n = n || '';
  return n.trim().split(' ').map(function(w){ return w[0]; }).join('').toUpperCase().slice(0,2) || '?';
}
window.esc = function(s) {
  return String(s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

window.startApp = function() {
  applyTranslations();
  // 1) Pintar al instante lo que haya en caché
  window.renderListsFromCache();
  // 2) Validar sesión y refrescar desde la red en segundo plano
  requireAuth().then(function(user) {
    if (!user) return;
    var home = LCache.get('home');
    if (home && home.uid && home.uid !== user.id) { LCache.clear(); window._listsSig = null; }
    window.currentUser = user;
    loadLists();
    loadNotifications();
    subscribeNotifs();
    window.initNotifBtn();
    db.from('profiles').select('*').eq('id', user.id).single().then(function(res) { window.currentProfile = res.data; });
  });
}

function _itemState(i) { return i.item_state || (i.is_checked ? 'checked' : 'unchecked'); }
function _enrich(list, items, members) {
  var checked = 0, completed = 0;
  for (var k = 0; k < items.length; k++) {
    var st = _itemState(items[k]);
    if (st !== 'unchecked') checked++;
    if (st === 'completed') completed++;
  }
  return Object.assign({}, list, { total: items.length, checked: checked, completedCount: completed, members: members || [], hasNew: false });
}
function _sortLists(lists) {
  return lists.map(function(l, i) { return [l, i]; }).sort(function(a, b) {
    var x = a[0].sort_order, y = b[0].sort_order;
    if (x == null && y == null) return a[1] - b[1];
    if (x == null) return 1;
    if (y == null) return -1;
    return (x - y) || (a[1] - b[1]);
  }).map(function(p) { return p[0]; });
}
// Solo repinta si algo cambió (evita parpadeos y cerrar menús abiertos)
function _renderIfChanged(enriched) {
  var sig = JSON.stringify(enriched) + '|' + currentLang + '|' + (window.currentUser && window.currentUser.id);
  if (sig === window._listsSig) return;
  if (_dragId) { window._listsSig = null; return; }
  window._listsSig = sig;
  renderLists(enriched);
}

window.renderListsFromCache = function() {
  var home = LCache.get('home');
  if (!home || !home.uid || !home.lists) return false;
  if (!window.currentUser) window.currentUser = { id: home.uid };
  if (!home.lists.length) { renderEmpty(); return true; }
  _renderIfChanged(home.lists.map(function(l) {
    var c = LCache.get('list_' + l.id) || {};
    return _enrich(l, c.items || [], c.members || []);
  }));
  return true;
};

// Listas del usuario en UNA consulta (con respaldo al método de 2 pasos)
function _fetchMyLists(uid) {
  return db.from('list_members').select('list_id, lists(*)').eq('user_id', uid).then(function(res) {
    if (!res.error) return { data: (res.data || []).map(function(m) { return m.lists; }).filter(Boolean) };
    if (isNetErr(res.error)) return { error: res.error };
    return db.from('list_members').select('list_id').eq('user_id', uid).then(function(r1) {
      if (r1.error) return { error: r1.error };
      var ids = (r1.data || []).map(function(m) { return m.list_id; });
      if (!ids.length) return { data: [] };
      return db.from('lists').select('*').in('id', ids).then(function(r2) {
        return r2.error ? { error: r2.error } : { data: r2.data || [] };
      });
    });
  });
}

// Carga la pantalla principal Y precarga el contenido de todas las listas:
// 1 consulta para las listas + 3 en paralelo (ítems, miembros, categorías),
// sin importar cuántas listas haya. Cada lista queda guardada en caché para
// que abrirla sea instantáneo.
window._listsReq = 0;
window.loadLists = function() {
  var req = ++window._listsReq, uid = currentUser.id;
  return _fetchMyLists(uid).then(function(res) {
    if (req !== window._listsReq) return;
    if (res.error) { console.error('loadLists:', res.error); if (!window._listsSig) renderLoadError(); return; }
    var lists = _sortLists(res.data.filter(function(l) { return !l.deleted_at; }));
    if (!lists.length) { LCache.set('home', { uid: uid, lists: [], ts: Date.now() }); window._listsSig = null; renderEmpty(); return; }
    var ids = lists.map(function(l) { return l.id; });
    return Promise.all([
      fetchAllRows(function() {
        return db.from('items').select('*, categories(name_es, name_en, icon)').in('list_id', ids)
          .order('created_at', { ascending: true }).order('id', { ascending: true });
      }),
      db.from('list_members').select('list_id, user_id, role, profiles(display_name, email, avatar_url)').in('list_id', ids),
      db.from('categories').select('*').order('is_default', { ascending: false })
    ]).then(function(r) {
      if (req !== window._listsReq) return;
      var itemsOk = !r[0].error, membersOk = !r[1].error;
      if (r[0].error) console.error('loadLists items:', r[0].error);
      if (r[1].error) console.error('loadLists members:', r[1].error);
      var byItems = {}, byMembers = {};
      ids.forEach(function(id) { byItems[id] = []; byMembers[id] = []; });
      lfFixItemNames(r[0].data);
      (r[0].data || []).forEach(function(i) { if (byItems[i.list_id]) byItems[i.list_id].push(i); });
      (r[1].data || []).forEach(function(m) { if (byMembers[m.list_id]) byMembers[m.list_id].push(m); });
      var enriched = lists.map(function(l) {
        var c = LCache.get('list_' + l.id) || {};
        var items = itemsOk ? byItems[l.id] : (c.items || []);
        var members = membersOk ? byMembers[l.id] : (c.members || []);
        LCache.set('list_' + l.id, { uid: uid, list: l, items: items, members: members, ts: Date.now() });
        return _enrich(l, items, members);
      });
      LCache.set('home', { uid: uid, lists: lists, ts: Date.now() });
      if (r[2].data && r[2].data.length) LCache.set('cats', r[2].data);
      // Limpiar caché de listas que ya no existen
      LCache.keys().forEach(function(k) { if (k.indexOf('list_') === 0 && ids.indexOf(k.slice(5)) === -1) LCache.del(k); });
      _renderIfChanged(enriched);
    });
  });
}

window.renderLoadError = function() {
  var el = document.getElementById('page-content');
  if (!el) return;
  el.innerHTML = '<div id="lists-container"><div class="empty-state">' +
    '<div class="empty-icon">📡</div>' +
    '<h3>' + (currentLang === 'es' ? 'Sin conexión' : 'No connection') + '</h3>' +
    '<button class="btn btn-outline" onclick="loadLists()">' + (currentLang === 'es' ? 'Reintentar' : 'Retry') + '</button>' +
    '</div></div>';
}

// Refrescar al volver a la app (desde una lista, otra pestaña o segundo plano)
document.addEventListener('visibilitychange', function() {
  if (!document.hidden && window.currentUser && window._listsReq) loadLists();
});
window.addEventListener('pageshow', function(e) {
  if (e.persisted && window.currentUser) { window.renderListsFromCache(); loadLists(); }
});

window.renderEmpty = function() {
  var el = document.getElementById('page-content');
  if (!el) return;
  el.innerHTML = '<div id="lists-container"><div class="empty-state">' +
    '<div class="empty-icon">🛒</div>' +
    '<h3>' + t('noLists') + '</h3>' +
    '<p>' + t('noListsHint') + '</p>' +
    '</div></div>';
}

window.renderLists = function(lists) {
  window._listsById = {};
  lists.forEach(function(l) { window._listsById[l.id] = l; });
  var html = lists.map(function(list) {
    var pct = list.total > 0 ? Math.round((list.checked / list.total) * 100) : 0;
    var currentUid = window.currentUser && window.currentUser.id;
    var avatars = list.members.filter(function(m) { return m.user_id !== currentUid; }).slice(0,5).map(function(m) {
      var name = (m.profiles && m.profiles.display_name) || '?';
      var url = m.profiles && m.profiles.avatar_url;
      if (url) return '<div class="avatar" style="background:' + avatarColor(name) + ';padding:0;overflow:hidden"><img src="' + esc(url) + '" width="100%" height="100%" style="object-fit:cover;border-radius:50%;display:block"></div>';
      return '<div class="avatar" style="background:' + avatarColor(name) + '">' + avatarInitials(name) + '</div>';
    }).join('');
    return '<div class="list-card" id="card-' + list.id + '"' +
      ' draggable="true"' +
      ' ondragstart="dragStart(event, \'' + list.id + '\')"' +
      ' ondragend="dragEnd(event)"' +
      ' onclick="goToList(\'' + list.id + '\')">' +
      '<div class="list-card-name">' + esc(list.name) + '</div>' +
      '<div class="list-card-progress">' +
        '<div class="progress-dot"></div>' +
        (function() {
        var checkedOnly = list.checked - list.completedCount;
        var _isLight = document.body.classList.contains('light');
        var _red = _isLight ? '#d83838' : '#c04040';
        var _trackBg = _isLight ? '#ede8e8' : '#404040';
        var track = 'style="border-radius:9999px;overflow:hidden;background:' + _trackBg + '"';
        if (pct === 0) {
          return '<div class="progress-track" ' + track + '><div class="progress-fill" style="display:none"></div></div>';
        } else if (list.completedCount === 0) {
          return '<div class="progress-track" ' + track + '><div class="progress-fill" style="width:' + pct + '%;background:var(--brand);border-radius:0 9999px 9999px 0"></div></div>';
        } else if (checkedOnly === 0) {
          return '<div class="progress-track" ' + track + '><div class="progress-fill" style="width:' + pct + '%;background:' + _red + ';border-radius:0 9999px 9999px 0"></div></div>';
        } else {
          return '<div class="progress-track" ' + track + '><div class="progress-fill" style="display:flex;width:' + pct + '%;height:100%;background:none;border-radius:0">' +
            '<div style="flex:' + checkedOnly + ';background:var(--brand);border-radius:0 9999px 9999px 0"></div>' +
            '<div style="flex:' + list.completedCount + ';background:' + _red + ';border-radius:9999px"></div>' +
            '</div></div>';
        }
      })() +
        '<span class="progress-count">' + list.checked + '/' + list.total + '</span>' +
      '</div>' +
      '<div class="list-card-footer">' +
        '<div class="avatar-stack">' + avatars + '</div>' +
        (list.hasNew ? '<span class="badge-new-items">' + t('newItems') + '</span>' : '') +
      '</div>' +
      '<div class="card-menu-wrap dropdown-wrap" onclick="event.stopPropagation()">' +
        '<button class="kebab-btn" onclick="toggleCardMenu(\'menu-' + list.id + '\')">⋮</button>' +
        '<div class="dropdown-menu hidden card-menu" id="menu-' + list.id + '">' +
          '<button class="dropdown-item" onclick="openRename(\'' + list.id + '\')"><svg width="14" height="14" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M8.29289 3.70711L1 11V15H5L12.2929 7.70711L8.29289 3.70711Z" style="fill:var(--brand-icon)"/><path d="M9.70711 2.29289L13.7071 6.29289L15.1716 4.82843C15.702 4.29799 16 3.57857 16 2.82843C16 1.26633 14.7337 0 13.1716 0C12.4214 0 11.702 0.297995 11.1716 0.828428L9.70711 2.29289Z" style="fill:var(--brand-icon)"/></svg> ' + t('rename') + '</button>' +
          '<button class="dropdown-item" onclick="openInvite(\'' + list.id + '\')"><svg width="14" height="14" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M11 6C12.6569 6 14 4.65685 14 3C14 1.34315 12.6569 0 11 0C9.34315 0 8 1.34315 8 3C8 3.22371 8.02449 3.44169 8.07092 3.65143L4.86861 5.65287C4.35599 5.24423 3.70652 5 3 5C1.34315 5 0 6.34315 0 8C0 9.65685 1.34315 11 3 11C3.70652 11 4.35599 10.7558 4.86861 10.3471L8.07092 12.3486C8.02449 12.5583 8 12.7763 8 13C8 14.6569 9.34315 16 11 16C12.6569 16 14 14.6569 14 13C14 11.3431 12.6569 10 11 10C10.2935 10 9.644 10.2442 9.13139 10.6529L5.92908 8.65143C5.97551 8.44169 6 8.22371 6 8C6 7.77629 5.97551 7.55831 5.92908 7.34857L9.13139 5.34713C9.644 5.75577 10.2935 6 11 6Z" style="fill:var(--brand-icon)"/></svg> ' + t('share') + '</button>' +
          '<button class="dropdown-item" onclick="duplicateList(\'' + list.id + '\')"><svg width="14" height="14" viewBox="0 0 20 20" xmlns="http://www.w3.org/2000/svg" fill="none"><path fill-rule="evenodd" d="M4 2a2 2 0 00-2 2v9a2 2 0 002 2h2v2a2 2 0 002 2h9a2 2 0 002-2V8a2 2 0 00-2-2h-2V4a2 2 0 00-2-2H4zm9 4V4H4v9h2V8a2 2 0 012-2h5zM8 8h9v9H8V8z" style="fill:var(--brand-icon)"/></svg> ' + t('duplicate') + '</button>' +
          (list.owner_id === currentUser.id
            ? '<button class="dropdown-item danger" onclick="confirmDeleteList(\'' + list.id + '\')"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M4 6H20M16 6L15.7294 5.18807C15.4671 4.40125 15.3359 4.00784 15.0927 3.71698C14.8779 3.46013 14.6021 3.26132 14.2905 3.13878C13.9376 3 13.523 3 12.6936 3H11.3064C10.477 3 10.0624 3 9.70951 3.13878C9.39792 3.26132 9.12208 3.46013 8.90729 3.71698C8.66405 4.00784 8.53292 4.40125 8.27064 5.18807L8 6M18 6V16.2C18 17.8802 18 18.7202 17.673 19.362C17.3854 19.9265 16.9265 20.3854 16.362 20.673C15.7202 21 14.8802 21 13.2 21H10.8C9.11984 21 8.27976 21 7.63803 20.673C7.07354 20.3854 6.6146 19.9265 6.32698 19.362C6 18.7202 6 17.8802 6 16.2V6M14 10V17M10 10V17" stroke="#ef4444" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg> ' + t('deleteList') + '</button>'
            : '<button class="dropdown-item danger" onclick="confirmLeaveList(\'' + list.id + '\')"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M15 3H19C19.5304 3 20.0391 3.21071 20.4142 3.58579C20.7893 3.96086 21 4.46957 21 5V19C21 19.5304 20.7893 20.0391 20.4142 20.4142C20.0391 20.7893 19.5304 21 19 21H15M10 17L15 12M15 12L10 7M15 12H3" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="stroke:var(--brand-icon)"/></svg> ' + t('leaveList') + '</button>') +
        '</div>' +
      '</div>' +
    '</div>';
  }).join('');
  var el = document.getElementById('page-content');
  // Animación de entrada solo en el primer pintado de la pantalla
  var anim = !window._listsAnimated; window._listsAnimated = true;
  if (el) el.innerHTML = '<div id="lists-container" class="' + (anim ? 'view-enter' : '') + '" style="padding-top:8px">' + html + '</div>';
}

window.goToList = function(id) {
  localStorage.setItem('last_visit_' + id, new Date().toISOString());
  location.href = 'list.html?id=' + id;
}

window.toggleCardMenu = function(menuId) {
  function closeAll(exceptId) {
    document.querySelectorAll('.dropdown-menu').forEach(function(m) { if (m.id !== exceptId) m.classList.add('hidden'); });
    document.querySelectorAll('.list-card.menu-open').forEach(function(c) {
      var m = c.querySelector('.card-menu');
      if (!m || m.id !== exceptId) c.classList.remove('menu-open');
    });
  }
  closeAll(menuId);
  var menu = document.getElementById(menuId);
  if (!menu) return;
  menu.classList.toggle('hidden');
  var card = menu.closest('.list-card');
  if (menu.classList.contains('hidden')) { if (card) card.classList.remove('menu-open'); return; }
  // La tarjeta con el menú abierto va por encima de las demás (antes el menú quedaba debajo de la siguiente tarjeta)
  if (card) card.classList.add('menu-open');
  // Si hacia abajo chocaría con la barra inferior, el menú se abre hacia arriba
  menu.classList.remove('up');
  var nav = document.querySelector('.bottom-nav');
  var limit = nav ? nav.getBoundingClientRect().top - 8 : window.innerHeight - 8;
  if (menu.getBoundingClientRect().bottom > limit) menu.classList.add('up');
  setTimeout(function() {
    document.addEventListener('click', function handler() {
      menu.classList.add('hidden');
      if (card) card.classList.remove('menu-open');
      document.removeEventListener('click', handler);
    });
  }, 0);
}

window.openNewList = function() {
  document.getElementById('modal-new-list').classList.remove('hidden');
  document.getElementById('new-list-name').value = '';
  setTimeout(function(){ document.getElementById('new-list-name').focus(); }, 100);
  applyTranslations();
}
window.closeNewList = function() { document.getElementById('modal-new-list').classList.add('hidden'); }

window.createList = function() {
  var name = document.getElementById('new-list-name').value.trim();
  if (!name) return;
  var btn = document.getElementById('btn-create');
  var span = btn.querySelector('span');
  btn.disabled = true; span.textContent = t('creating');
  var nextOrder = document.querySelectorAll('.list-card').length;
  db.from('lists').insert({ name: name, owner_id: currentUser.id, sort_order: nextOrder }).select().single().then(function(res) {
    btn.disabled = false; span.textContent = t('createList');
    if (res.error) { showToast(t('errorGeneral'), 'error'); return; }
    // Sembrar caché para que la lista nueva abra al instante
    LCache.set('list_' + res.data.id, { uid: currentUser.id, list: res.data, items: [], members: [], ts: Date.now() });
    var home = LCache.get('home');
    if (home && home.lists) { home.lists.push(res.data); LCache.set('home', home); }
    closeNewList(); goToList(res.data.id);
  });
}

window.openRename = function(id, currentName) {
  window.activeListId = id;
  if (currentName == null) currentName = (window._listsById && window._listsById[id] && window._listsById[id].name) || '';
  document.getElementById('rename-input').value = currentName;
  document.getElementById('modal-rename').classList.remove('hidden');
  setTimeout(function(){ document.getElementById('rename-input').focus(); }, 100);
}
window.confirmRename = function() {
  var name = document.getElementById('rename-input').value.trim();
  if (!name || !activeListId) return;
  db.from('lists').update({ name: name }).eq('id', activeListId).then(function() {
    document.getElementById('modal-rename').classList.add('hidden'); loadLists();
  });
}

window.openInvite = function(id) {
  window.activeListId = id;
  document.getElementById('invite-email-input').value = '';
  document.getElementById('invite-msg').textContent = '';
  document.getElementById('modal-invite').classList.remove('hidden');
  setTimeout(function(){ document.getElementById('invite-email-input').focus(); }, 100);
}
window.sendInvite = function() {
  var email = document.getElementById('invite-email-input').value.trim().toLowerCase();
  if (!email || !email.includes('@')) return;
  var btn = document.getElementById('btn-send-invite');
  var span = btn.querySelector('span');
  btn.disabled = true; span.textContent = t('sending');
  db.from('invitations').insert({ list_id: activeListId, invited_by: currentUser.id, invited_email: email }).then(function(res) {
    btn.disabled = false; span.textContent = t('sendInvite');
    if (res.error) { showToast(t('errorGeneral'), 'error'); return; }
    document.getElementById('modal-invite').classList.add('hidden');
    showToast(t('inviteSent'), 'success');
  });
}

window.duplicateList = function(id) {
  db.from('lists').select('*').eq('id', id).single().then(function(res) {
    if (!res.data) return;
    var original = res.data;
    db.from('lists').insert({ name: original.name + ' ' + t('listCopy'), owner_id: currentUser.id }).select().single().then(function(res2) {
      if (!res2.data) return;
      db.from('items').select('*').eq('list_id', id).then(function(itemsRes) {
        if (itemsRes.data && itemsRes.data.length) {
          var newItems = itemsRes.data.map(function(i) {
            return { list_id: res2.data.id, name: i.name, quantity: i.quantity, category_id: i.category_id, added_by: currentUser.id };
          });
          db.from('items').insert(newItems).then(function(){ loadLists(); showToast('✓', 'success'); });
        } else { loadLists(); showToast('✓', 'success'); }
      });
    });
  });
}

// SOFT DELETE — manda a papelera en vez de borrar
window.confirmDeleteList = function(id) {
  window.activeListId = id;
  document.getElementById('confirm-title').textContent = t('deleteList');
  document.getElementById('confirm-msg').textContent = currentLang === 'es'
    ? '¿Mover esta lista a la papelera?'
    : 'Move this list to trash?';
  document.getElementById('btn-confirm-ok').textContent = t('delete');
  document.getElementById('btn-confirm-ok').onclick = function() {
    db.from('lists').update({
      deleted_at: new Date().toISOString(),
      deleted_by: currentUser.id
    }).eq('id', activeListId).then(function() {
      document.getElementById('modal-confirm').classList.add('hidden');
      loadLists();
      showToast(t('sentToTrash'), 'success');
    });
  };
  document.getElementById('modal-confirm').classList.remove('hidden');
}

window.confirmLeaveList = function(id) {
  window.activeListId = id;
  document.getElementById('confirm-title').textContent = t('leaveList');
  document.getElementById('confirm-msg').textContent = currentLang === 'es' ? '¿Seguro que quieres dejar esta lista?' : 'Are you sure you want to leave this list?';
  document.getElementById('btn-confirm-ok').textContent = t('yes');
  document.getElementById('btn-confirm-ok').onclick = function() {
    db.from('list_members').delete().eq('list_id', activeListId).eq('user_id', currentUser.id).then(function() {
      document.getElementById('modal-confirm').classList.add('hidden'); loadLists();
    });
  };
  document.getElementById('modal-confirm').classList.remove('hidden');
}

window.loadNotifications = function() {
  db.from('notifications').select('*').eq('user_id', currentUser.id).eq('is_read', false)
    .order('created_at', { ascending: false }).limit(20).then(function(res) {
    var notifs = res.data || [];
    var unreadCount = notifs.filter(function(n){ return !n.is_read; }).length;
    updateNotifBadge(unreadCount);
    var list = document.getElementById('notif-list');
    if (!list) return;
    if (!notifs.length) {
      list.innerHTML = '<div style="padding:20px;text-align:center;color:var(--text-3);font-size:var(--fs-sm)">' + t('noNotifications') + '</div>';
      return;
    }
    list.innerHTML = notifs.map(function(n) {
      var d = n.data || {}; var text = '';
      if (n.type === 'invitation_received') text = '<strong>' + esc(d.from_name) + '</strong> ' + t('invitationReceived') + ' <strong>' + esc(d.list_name) + '</strong>';
      else if (n.type === 'invitation_accepted') text = '<strong>' + esc(d.from_name) + '</strong> ' + t('invitationAccepted') + ' <strong>' + esc(d.list_name) + '</strong>';
      else if (n.type === 'invitation_rejected') text = '<strong>' + esc(d.from_name) + '</strong> ' + t('invitationRejected') + ' <strong>' + esc(d.list_name) + '</strong>';
      var actions = n.type === 'invitation_received'
        ? '<div class="notif-actions"><button class="btn btn-brand btn-sm" onclick="respondInvite(\'' + d.invitation_id + '\',\'accepted\',\'' + n.id + '\')">' + t('accept') + '</button><button class="btn btn-outline btn-sm" onclick="respondInvite(\'' + d.invitation_id + '\',\'rejected\',\'' + n.id + '\')">' + t('reject') + '</button></div>'
        : '';
      return '<div class="notif-item ' + (n.is_read ? '' : 'unread') + '" id="notif-' + n.id + '">' +
        '<div class="notif-text">' + text + '</div>' +
        '<div class="notif-time">' + timeAgo(n.created_at) + '</div>' + actions + '</div>';
    }).join('');
  });
}

window.updateNotifBadge = function(count) {
  ['notif-badge','nav-badge'].forEach(function(id) {
    var el = document.getElementById(id);
    if (!el) return;
    el.textContent = count; el.classList.toggle('hidden', count === 0);
  });
}

window.respondInvite = function(invitationId, status, notifId) {
  db.from('invitations').update({ status: status, responded_at: new Date().toISOString() }).eq('id', invitationId).then(function() {
    db.from('notifications').update({ is_read: true }).eq('id', notifId).then(function() {
      loadNotifications();
      if (status === 'accepted') { loadLists(); showToast('✓', 'success'); }
    });
  });
}

window.subscribeNotifs = function() {
  db.channel('notifs:' + currentUser.id)
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'notifications', filter: 'user_id=eq.' + currentUser.id }, function() { loadNotifications(); })
    .subscribe();
}

// Drag & Drop
var _dragId = null;
function removePlaceholder() { var ph = document.getElementById('drag-placeholder'); if (ph && ph.parentNode) ph.parentNode.removeChild(ph); }
function _containerDragOver(e) {
  e.preventDefault(); e.dataTransfer.dropEffect = 'move';
  var dragEl = document.getElementById('card-' + _dragId); if (!dragEl) return;
  var allCards = Array.from(document.querySelectorAll('.list-card'));
  var dragIdx = allCards.findIndex(function(c) { return c.id === 'card-' + _dragId; });
  var cards = allCards.filter(function(c) { return c !== dragEl; });
  var insertBefore = null;
  for (var i = 0; i < cards.length; i++) {
    var rect = cards[i].getBoundingClientRect();
    if (e.clientY < rect.top + rect.height / 2) { insertBefore = cards[i]; break; }
  }
  var insertIdx = insertBefore ? allCards.indexOf(insertBefore) : allCards.length;
  if (insertIdx === dragIdx || insertIdx === dragIdx + 1) { removePlaceholder(); return; }
  var ph = document.getElementById('drag-placeholder');
  if (!ph) {
    ph = document.createElement('div'); ph.id = 'drag-placeholder';
    ph.style.cssText = 'height:' + dragEl.offsetHeight + 'px;margin:0 12px 10px;border-radius:16px;background:rgba(var(--brand-rgb),0.12);border:2px dashed var(--brand);pointer-events:none;box-sizing:border-box;';
  }
  var parent = dragEl.parentNode;
  if (insertBefore) { if (ph.nextSibling !== insertBefore) parent.insertBefore(ph, insertBefore); }
  else { if (parent.lastChild !== ph) parent.appendChild(ph); }
}
function _containerDrop(e) {
  e.preventDefault();
  var container = document.getElementById('page-content');
  if (container) { container.removeEventListener('dragover', _containerDragOver); container.removeEventListener('drop', _containerDrop); }
  var ph = document.getElementById('drag-placeholder'); var dragEl = document.getElementById('card-' + _dragId);
  if (ph && dragEl && ph.parentNode) { ph.parentNode.insertBefore(dragEl, ph); removePlaceholder(); } else { removePlaceholder(); }
  document.querySelectorAll('.list-card').forEach(function(c) { c.style.transform=''; c.style.opacity=''; });
  // Guardar el orden: todas las listas en paralelo (antes era una por una)
  var order = Array.from(document.querySelectorAll('.list-card')).map(function(c) { return c.id.replace('card-', ''); });
  Promise.all(order.map(function(id, i) { return db.from('lists').update({ sort_order: i * 10 }).eq('id', id); }));
  var home = LCache.get('home');
  if (home && home.lists) {
    home.lists.forEach(function(l) { var i = order.indexOf(l.id); if (i > -1) l.sort_order = i * 10; });
    home.lists = _sortLists(home.lists); LCache.set('home', home);
  }
  _dragId = null;
}
window.dragStart = function(e, id) {
  _dragId = id; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', id);
  setTimeout(function() { var el = document.getElementById('card-' + id); if (el) { el.style.opacity = '0.25'; el.style.transform = 'scale(0.97)'; } }, 0);
  var container = document.getElementById('page-content');
  if (container) { container.addEventListener('dragover', _containerDragOver); container.addEventListener('drop', _containerDrop); }
};
window.dragEnd = function(e) {
  var container = document.getElementById('page-content');
  if (container) { container.removeEventListener('dragover', _containerDragOver); container.removeEventListener('drop', _containerDrop); }
  removePlaceholder(); document.querySelectorAll('.list-card').forEach(function(c) { c.style.transform=''; c.style.opacity=''; }); _dragId = null;
};

window.initNotifBtn = function() {
  var btn = document.getElementById('notif-btn');
  if (!btn || btn._inited) return; btn._inited = true;
  btn.addEventListener('click', function(e) {
    e.stopPropagation();
    var panel = document.getElementById('notif-panel'); if (!panel) return;
    panel.classList.toggle('hidden');
    if (!panel.classList.contains('hidden')) {
      window.loadNotifications();
      setTimeout(function() {
        db.from('notifications').update({ is_read: true }).eq('user_id', window.currentUser.id).eq('is_read', false).then(function() { window.updateNotifBadge(0); });
      }, 1500);
      setTimeout(function() { document.addEventListener('click', function h() { panel.classList.add('hidden'); document.removeEventListener('click', h); }); }, 0);
    }
  });
}

window.timeAgo = function(dateStr) {
  var lang = localStorage.getItem('lang') || 'es';
  var diff = Date.now() - new Date(dateStr).getTime();
  var mins = Math.floor(diff / 60000); var hours = Math.floor(diff / 3600000); var days = Math.floor(diff / 86400000);
  if (lang === 'es') {
    if (mins < 1) return 'ahora mismo'; if (mins < 60) return 'hace ' + mins + ' min';
    if (hours < 24) return 'hace ' + hours + ' h'; return 'hace ' + days + ' d';
  } else {
    if (mins < 1) return 'just now'; if (mins < 60) return mins + 'm ago';
    if (hours < 24) return hours + 'h ago'; return days + 'd ago';
  }
}

if (typeof requireAuth === 'function') { window.startApp(); }
else { window.addEventListener('load', function() { window.startApp(); }); }
