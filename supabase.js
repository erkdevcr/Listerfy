// =============================================
// LISTERFY — Supabase client & core helpers
// =============================================

const SUPABASE_URL  = 'https://onbexzwvbnumwuawesuu.supabase.co';
const SUPABASE_ANON = 'sb_publishable_ez03kD82qJwruoL1Pojxhw_v8pSLdlR';

const { createClient } = supabase;
const db = createClient(SUPABASE_URL, SUPABASE_ANON);

async function getSession() {
  const { data } = await db.auth.getSession();
  return data.session;
}

async function requireAuth() {
  const session = await getSession();
  if (!session) { window.location.href = 'index.html'; return null; }
  return session.user;
}

function showToast(message, type, duration) {
  type = type || 'info'; duration = duration || 3500;
  var container = document.getElementById('toast-container');
  if (!container) return;
  var icons = { success: '✓', error: '✕', info: 'ℹ' };
  var toast = document.createElement('div');
  toast.className = 'toast toast-' + type;
  toast.innerHTML = '<span>' + (icons[type]||'') + '</span><span>' + message + '</span>';
  container.appendChild(toast);
  setTimeout(function() {
    toast.classList.add('hiding');
    toast.addEventListener('animationend', function() { toast.remove(); });
  }, duration);
}

function timeAgo(dateStr) {
  var lang = localStorage.getItem('lang') || 'es';
  var diff = Date.now() - new Date(dateStr).getTime();
  var mins = Math.floor(diff/60000), hours = Math.floor(diff/3600000), days = Math.floor(diff/86400000);
  if (lang === 'es') {
    if (mins < 1) return 'ahora mismo';
    if (mins < 60) return 'hace ' + mins + ' min';
    if (hours < 24) return 'hace ' + hours + ' h';
    return 'hace ' + days + ' d';
  } else {
    if (mins < 1) return 'just now';
    if (mins < 60) return mins + 'm ago';
    if (hours < 24) return hours + 'h ago';
    return days + 'd ago';
  }
}


// =============================================
// Caché local + helpers de red
// Patrón "stale-while-revalidate": se pinta al instante lo guardado
// y se refresca desde Supabase en segundo plano.
// =============================================
var LCache = {
  P: 'lf_cache_',
  get: function(k) { try { return JSON.parse(localStorage.getItem(this.P + k)); } catch(e) { return null; } },
  set: function(k, v) {
    var s;
    try { s = JSON.stringify(v); localStorage.setItem(this.P + k, s); }
    catch(e) {
      // Sin espacio: soltar las listas cacheadas y reintentar una vez
      try {
        var self = this;
        this.keys().forEach(function(x) { if (x.indexOf('list_') === 0 && x !== k) self.del(x); });
        if (s) localStorage.setItem(this.P + k, s);
      } catch(e2) {}
    }
  },
  del: function(k) { try { localStorage.removeItem(this.P + k); } catch(e) {} },
  keys: function() {
    var out = [];
    try {
      for (var i = 0; i < localStorage.length; i++) {
        var k = localStorage.key(i);
        if (k && k.indexOf(this.P) === 0) out.push(k.slice(this.P.length));
      }
    } catch(e) {}
    return out;
  },
  clear: function() { var self = this; this.keys().forEach(function(k) { self.del(k); }); }
};

// Al cerrar sesión no debe quedar nada del usuario anterior
db.auth.onAuthStateChange(function(event) { if (event === 'SIGNED_OUT') LCache.clear(); });

// true si el error es de conexión (no un rechazo real del servidor)
function isNetErr(e) {
  return !!e && !e.code && /fetch|network|load failed/i.test(String(e.message || e));
}

// Trae todas las filas paginando de 1000 en 1000 (límite por defecto de Supabase).
// build() debe devolver una consulta nueva cada vez.
async function fetchAllRows(build) {
  var out = [], from = 0, size = 1000;
  while (true) {
    var res = await build().range(from, from + size - 1);
    if (res.error) return { data: null, error: res.error };
    out = out.concat(res.data || []);
    if (!res.data || res.data.length < size) break;
    from += size;
  }
  return { data: out, error: null };
}

// =============================================
// Artículos siempre en minúscula (incluida la inicial)
// Los que ya existían con mayúsculas —o los que agregue alguien con una
// versión vieja de la app— se corrigen al cargarlos: en pantalla y en Supabase.
// =============================================
function lfLowerName(v) { v = String(v == null ? '' : v); try { return v.toLocaleLowerCase('es'); } catch(e) { return v.toLowerCase(); } }
var _lfFixedNames = {};
function lfFixItemNames(items) {
  (items || []).forEach(function(i) {
    if (!i || typeof i.name !== 'string') return;
    var low = lfLowerName(i.name);
    if (low === i.name) return;
    i.name = low;
    if (!i.id || _lfFixedNames[i.id]) return;
    _lfFixedNames[i.id] = true;
    db.from('items').update({ name: low }).eq('id', i.id).then(function(r) {
      if (r && r.error) delete _lfFixedNames[i.id];   // se reintenta en la próxima carga
    });
  });
  return items;
}
