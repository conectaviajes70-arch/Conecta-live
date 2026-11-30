
core.js
100%
/**
 * Conecta – Núcleo compartido (sin dependencias)
 * ---------------------------------------------------------------------------
 * Expone  window.ConectaCore  con:
 *   ROOT_URL, url(), pasajeroUrl()   rutas robustas para GitHub Pages
 *   Storage / Session                localStorage seguro y sesión por rol
 *   toast() / confirmar()            notificaciones y diálogo UI
 *   audio / alerta                   sonido de alerta (WebAudio, sin archivos)
 *   poller() / countdown()           polling sin solapamiento y cuenta regresiva
 *   theme                            modo día / noche
 *   keepAwake() / registerSW()       pantalla activa (kiosko) y Service Worker
 *   qr                               generador de QR (SVG/canvas) autocontenido
 *   fmt, esc, $, $$, el, getParam    helpers varios
 */
(function (global) {
  'use strict';

  var doc = global.document;
  var scriptActual = doc.currentScript;

  var Core = {};

  /* ======================================================================
   *  CONFIG / RUTAS
   * ==================================================================== */
  Core.CONFIG = {
    MONEDA: 'MXN',
    LOCALE: 'es-MX',
    PREFIJO_STORAGE: 'conecta:'
  };

  /**
   * URL raíz del sitio (donde viven index.html, sw.js, manifest.json).
   * Se deduce de la ubicación de este script (/js/core.js), así funciona en
   * https://usuario.github.io/Conecta-beta-/ y en local sin tocar nada.
   */
  Core.ROOT_URL = (function () {
    try {
      if (scriptActual && scriptActual.src) return new URL('../', scriptActual.src).href;
    } catch (e) { /* continúa */ }
    var ruta = global.location.pathname;
    var i = ruta.indexOf('/Conecta-beta-/');
    var base = i >= 0 ? ruta.slice(0, i + '/Conecta-beta-/'.length) : '/';
    return global.location.origin + base;
  })();

  /** Construye una URL absoluta dentro del sitio: Core.url('pasajero/') */
  Core.url = function (rutaRelativa) {
    return new URL(String(rutaRelativa || '').replace(/^\//, ''), Core.ROOT_URL).href;
  };

  /** URL que codifica el QR de la tablet. */
  Core.pasajeroUrl = function (idConductor) {
    return Core.url('pasajero/') + '?driver_id=' + encodeURIComponent(idConductor);
  };

  Core.getParam = function (nombre) {
    try { return new URLSearchParams(global.location.search).get(nombre); } catch (e) { return null; }
  };

  /* ======================================================================
   *  HELPERS DOM / FORMATO
   * ==================================================================== */
  Core.$ = function (sel, ctx) { return (ctx || doc).querySelector(sel); };
  Core.$$ = function (sel, ctx) { return Array.prototype.slice.call((ctx || doc).querySelectorAll(sel)); };

  /** Crea elementos: Core.el('div', {class:'x', onclick: fn}, ['texto', otroEl]) */
  Core.el = function (tag, attrs, hijos) {
    var n = doc.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      var v = attrs[k];
      if (v === undefined || v === null || v === false) return;
      if (k === 'class') n.className = v;
      else if (k === 'text') n.textContent = v;
      else if (k.indexOf('on') === 0 && typeof v === 'function') n.addEventListener(k.slice(2), v);
      else n.setAttribute(k, v === true ? '' : v);
    });
    (hijos || []).forEach(function (h) {
      if (h === null || h === undefined) return;
      n.appendChild(typeof h === 'string' ? doc.createTextNode(h) : h);
    });
    return n;
  };

  Core.esc = function (s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  };

  Core.fmt = {
    moneda: function (n) {
      try {
        return new Intl.NumberFormat(Core.CONFIG.LOCALE, {
          style: 'currency', currency: Core.CONFIG.MONEDA, maximumFractionDigits: 2
        }).format(Number(n) || 0);
      } catch (e) { return '$' + (Number(n) || 0).toFixed(2); }
    },
    hora: function (ms) {
      try {
        return new Date(Number(ms)).toLocaleTimeString(Core.CONFIG.LOCALE, { hour: '2-digit', minute: '2-digit' });
      } catch (e) { return ''; }
    },
    fechaHora: function (ms) {
      try {
        return new Date(Number(ms)).toLocaleString(Core.CONFIG.LOCALE, {
          day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit'
        });
      } catch (e) { return ''; }
    },
    estrellas: function (n) {
      var v = Math.max(0, Math.min(5, Number(n) || 0));
      return '★'.repeat(Math.round(v)) + '☆'.repeat(5 - Math.round(v)) + ' ' + v.toFixed(1);
    },
    mmss: function (seg) {
      seg = Math.max(0, Math.floor(seg));
      return String(Math.floor(seg / 60)).padStart(2, '0') + ':' + String(seg % 60).padStart(2, '0');
    }
  };

  /* ======================================================================
   *  STORAGE + SESIÓN (localStorage con respaldo en memoria)
   * ==================================================================== */
  var memoria = {};
  var Storage = {
    get: function (clave, defecto) {
      var k = Core.CONFIG.PREFIJO_STORAGE + clave;
      try {
        var raw = global.localStorage.getItem(k);
        return raw === null ? defecto : JSON.parse(raw);
      } catch (e) {
        return Object.prototype.hasOwnProperty.call(memoria, k) ? memoria[k] : defecto;
      }
    },
    set: function (clave, valor) {
      var k = Core.CONFIG.PREFIJO_STORAGE + clave;
      memoria[k] = valor;
      try { global.localStorage.setItem(k, JSON.stringify(valor)); } catch (e) { /* modo privado / lleno */ }
    },
    remove: function (clave) {
      var k = Core.CONFIG.PREFIJO_STORAGE + clave;
      delete memoria[k];
      try { global.localStorage.removeItem(k); } catch (e) { /* sin acción */ }
    }
  };
  Core.Storage = Storage;

  /**
   * Sesión por rol: 'conductor' | 'pasajero' | 'tablet'.
   *  conductor -> { id_conductor, pin, perfil }
   *  pasajero  -> { id_pasajero, nombre, telefono, pin }
   *  tablet    -> { id_conductor, codigo }
   * Nota: el PIN se guarda en localStorage por requisito del flujo (sesión persistente).
   */
  Core.Session = {
    get: function (rol) { return Storage.get('session:' + rol, null); },
    set: function (rol, datos) { Storage.set('session:' + rol, datos); return datos; },
    update: function (rol, parcial) {
      var actual = Core.Session.get(rol) || {};
      return Core.Session.set(rol, Object.assign({}, actual, parcial));
    },
    clear: function (rol) { Storage.remove('session:' + rol); },
    /** Devuelve la sesión o redirige a redirigirA (ruta relativa al sitio). */
    require: function (rol, redirigirA) {
      var s = Core.Session.get(rol);
      if (!s && redirigirA) global.location.replace(Core.url(redirigirA));
      return s;
    }
  };

  /* ======================================================================
   *  UI: ESTILOS MÍNIMOS, TOASTS Y CONFIRMACIÓN
   *  (usan variables de conecta.css si existen; si no, valores por defecto)
   * ==================================================================== */
  function inyectarEstilos() {
    if (doc.getElementById('cx-core-styles')) return;
    var css = [
      '.cx-toasts{position:fixed;left:0;right:0;top:max(env(safe-area-inset-top,0px),10px);display:flex;flex-direction:column;align-items:center;gap:8px;z-index:99999;pointer-events:none;padding:0 12px}',
      '.cx-toast{pointer-events:auto;max-width:480px;width:100%;padding:12px 16px;border-radius:12px;font:500 15px/1.35 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#fff;background:var(--cx-toast-bg,#1f2937);box-shadow:0 8px 24px rgba(0,0,0,.28);opacity:0;transform:translateY(-8px);transition:opacity .2s,transform .2s}',
      '.cx-toast.cx-in{opacity:1;transform:none}',
      '.cx-toast-success{background:var(--cx-ok,#15803d)}.cx-toast-error{background:var(--cx-error,#b91c1c)}.cx-toast-warn{background:var(--cx-warn,#b45309)}',
      '.cx-overlay{position:fixed;inset:0;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center;z-index:99998;padding:16px}',
      '.cx-dialog{background:var(--cx-surface,#fff);color:var(--cx-text,#111827);border-radius:16px;max-width:380px;width:100%;padding:20px;box-shadow:0 20px 50px rgba(0,0,0,.35);font:16px/1.4 system-ui,-apple-system,Segoe UI,Roboto,sans-serif}',
      '.cx-dialog p{margin:0 0 16px}.cx-dialog-actions{display:flex;gap:10px;justify-content:flex-end}',
      '.cx-dialog button{font:600 15px system-ui,sans-serif;border:0;border-radius:10px;padding:10px 16px;cursor:pointer;background:var(--cx-primary,#0b5fff);color:#fff}',
      '.cx-dialog button.cx-sec{background:transparent;color:var(--cx-text,#111827);border:1px solid rgba(128,128,128,.5)}'
    ].join('');
    var st = doc.createElement('style');
    st.id = 'cx-core-styles';
    st.textContent = css;
    doc.head.appendChild(st);
  }

  function contenedorToasts() {
    var c = doc.getElementById('cx-toasts');
    if (!c) {
      inyectarEstilos();
      c = Core.el('div', { id: 'cx-toasts', class: 'cx-toasts', role: 'status', 'aria-live': 'polite' });
      doc.body.appendChild(c);
    }
    return c;
  }

  /** Core.toast('Mensaje', 'success'|'error'|'warn'|'info', 3500) */
  Core.toast = function (mensaje, tipo, ms) {
    var cont = contenedorToasts();
    var t = Core.el('div', { class: 'cx-toast cx-toast-' + (tipo || 'info'), text: String(mensaje) });
    cont.appendChild(t);
    global.requestAnimationFrame(function () { t.classList.add('cx-in'); });
    var quitar = function () {
      t.classList.remove('cx-in');
      setTimeout(function () { if (t.parentNode) t.parentNode.removeChild(t); }, 250);
    };
    var timer = setTimeout(quitar, ms || (tipo === 'error' ? 5000 : 3500));
    t.addEventListener('click', function () { clearTimeout(timer); quitar(); });
    return quitar;
  };

  /** Mensaje amigable a partir de un error del API. */
  Core.mensajeError = function (err) {
    if (!err) return 'Ocurrió un error inesperado.';
    return err.message || String(err);
  };

  /** Core.confirmar('¿Cancelar viaje?', {si:'Sí', no:'No'}) -> Promise<boolean> */
  Core.confirmar = function (mensaje, opts) {
    inyectarEstilos();
    opts = opts || {};
    return new Promise(function (resolve) {
      var cerrar = function (valor) {
        if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
        resolve(valor);
      };
      var btnNo = Core.el('button', { class: 'cx-sec', type: 'button', text: opts.no || 'Cancelar', onclick: function () { cerrar(false); } });
      var btnSi = Core.el('button', { type: 'button', text: opts.si || 'Aceptar', onclick: function () { cerrar(true); } });
      var overlay = Core.el('div', { class: 'cx-overlay', role: 'dialog', 'aria-modal': 'true' }, [
        Core.el('div', { class: 'cx-dialog' }, [
          Core.el('p', { text: mensaje }),
          Core.el('div', { class: 'cx-dialog-actions' }, [btnNo, btnSi])
        ])
      ]);
      overlay.addEventListener('click', function (e) { if (e.target === overlay) cerrar(false); });
      doc.body.appendChild(overlay);
      btnSi.focus();
    });
  };

  /* ======================================================================
   *  AUDIO / ALERTA (conductor)
   * ==================================================================== */
  var audioCtx = null;
  var Audio_ = {
    ctx: function () {
      if (!audioCtx) {
        var AC = global.AudioContext || global.webkitAudioContext;
        if (!AC) return null;
        try { audioCtx = new AC(); } catch (e) { return null; }
      }
      return audioCtx;
    },
    /** Llamar dentro de un gesto del usuario (click del login / switch En Línea). */
    desbloquear: function () {
      var c = Audio_.ctx();
      if (c && c.state === 'suspended') c.resume();
    },
    beep: function (frecuencia, duracionMs, volumen) {
      var c = Audio_.ctx();
      if (!c) return;
      try {
        var osc = c.createOscillator();
        var gain = c.createGain();
        osc.type = 'sine';
        osc.frequency.value = frecuencia || 880;
        var t0 = c.currentTime;
        var dur = (duracionMs || 200) / 1000;
        gain.gain.setValueAtTime(0.0001, t0);
        gain.gain.exponentialRampToValueAtTime(volumen || 0.35, t0 + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
        osc.connect(gain);
        gain.connect(c.destination);
        osc.start(t0);
        osc.stop(t0 + dur + 0.02);
      } catch (e) { /* sin acción */ }
    }
  };
  Core.audio = Audio_;

  var alertaTimer = null;
  Core.alerta = {
    /** Sirena de dos tonos + vibración, repetida hasta detener(). */
    iniciar: function () {
      if (alertaTimer) return;
      var ciclo = function () {
        Audio_.beep(988, 180, 0.4);
        setTimeout(function () { Audio_.beep(740, 180, 0.4); }, 220);
        if (global.navigator.vibrate) global.navigator.vibrate([200, 100, 200]);
      };
      ciclo();
      alertaTimer = setInterval(ciclo, 1200);
    },
    detener: function () {
      if (alertaTimer) { clearInterval(alertaTimer); alertaTimer = null; }
      if (global.navigator.vibrate) global.navigator.vibrate(0);
    },
    activa: function () { return alertaTimer !== null; }
  };

  /* ======================================================================
   *  POLLER Y COUNTDOWN
   * ==================================================================== */
  /**
   * Polling sin solapamiento (espera a que termine la petición anterior),
   * con retroceso exponencial ante errores (máx. x4).
   *   var p = Core.poller(async function(){...}, 8000, {onError: fn, pauseWhenHidden: true});
   *   p.start();  p.stop();  p.tick();  p.setInterval(5000);
   */
  Core.poller = function (fn, intervaloMs, opts) {
    opts = opts || {};
    var activo = false;
    var timer = null;
    var enCurso = false;
    var fallos = 0;
    var intervalo = intervaloMs;
    var pausarOculto = opts.pauseWhenHidden !== false;

    function programar() {
      if (!activo) return;
      var espera = intervalo * Math.min(4, Math.pow(2, fallos));
      timer = setTimeout(ejecutar, espera);
    }

    function ejecutar() {
      if (!activo) return;
      if (enCurso || (pausarOculto && doc.hidden)) { programar(); return; }
      enCurso = true;
      Promise.resolve().then(fn).then(function () {
        fallos = 0;
      }).catch(function (err) {
        fallos++;
        if (opts.onError) { try { opts.onError(err, fallos); } catch (e) { /* sin acción */ } }
      }).then(function () {
        enCurso = false;
        programar();
      });
    }

    function alVolverVisible() {
      if (activo && !doc.hidden) { clearTimeout(timer); ejecutar(); }
    }

    return {
      start: function (inmediato) {
        if (activo) return;
        activo = true;
        doc.addEventListener('visibilitychange', alVolverVisible);
        if (inmediato === false) programar(); else ejecutar();
      },
      stop: function () {
        activo = false;
        clearTimeout(timer);
        doc.removeEventListener('visibilitychange', alVolverVisible);
      },
      tick: function () { if (activo) { clearTimeout(timer); ejecutar(); } },
      setInterval: function (ms) { intervalo = ms; },
      isRunning: function () { return activo; }
    };
  };

  /**
   * Cuenta regresiva hacia una marca de tiempo local.
   * Para viajes: deadline = Date.now() + viaje.segundos_restantes * 1000
   * (usa segundos_restantes del servidor para no depender del reloj del teléfono).
   *   var c = Core.countdown(deadline, function(seg){...}, function(){...}); c.stop();
   */
  Core.countdown = function (deadlineMs, onTick, onEnd) {
    var terminado = false;
    var timer = null;
    function paso() {
      var seg = Math.max(0, Math.ceil((deadlineMs - Date.now()) / 1000));
      if (onTick) onTick(seg);
      if (seg <= 0 && !terminado) {
        terminado = true;
        clearInterval(timer);
        if (onEnd) onEnd();
      }
    }
    paso();
    if (!terminado) timer = setInterval(paso, 250);
    return { stop: function () { terminado = true; clearInterval(timer); } };
  };

  /* ======================================================================
   *  TEMA DÍA / NOCHE  ->  <html data-tema="dia|noche">
   * ==================================================================== */
  Core.theme = {
    preferencia: function () { return Storage.get('tema', 'auto'); },
    efectivo: function () {
      var p = Core.theme.preferencia();
      if (p === 'dia' || p === 'noche') return p;
      var h = new Date().getHours();
      return (h >= 19 || h < 6) ? 'noche' : 'dia';
    },
    aplicar: function () {
      var t = Core.theme.efectivo();
      doc.documentElement.setAttribute('data-tema', t);
      var meta = doc.querySelector('meta[name="theme-color"]');
      if (meta) meta.setAttribute('content', t === 'noche' ? '#0b1220' : '#0b5fff');
      return t;
    },
    /** @param {'dia'|'noche'|'auto'} modo */
    set: function (modo) { Storage.set('tema', modo); return Core.theme.aplicar(); },
    toggle: function () { return Core.theme.set(Core.theme.efectivo() === 'noche' ? 'dia' : 'noche'); },
    /** Aplica el tema y, en modo auto, lo reevalúa cada 10 min. */
    init: function () {
      Core.theme.aplicar();
      setInterval(function () { if (Core.theme.preferencia() === 'auto') Core.theme.aplicar(); }, 600000);
    }
  };

  /* ======================================================================
   *  PANTALLA ACTIVA (tablet) Y SERVICE WORKER
   * ==================================================================== */
  var wakeLock = null;
  Core.keepAwake = function () {
    function pedir() {
      if (!global.navigator.wakeLock) return;
      global.navigator.wakeLock.request('screen').then(function (l) { wakeLock = l; }).catch(function () { /* sin acción */ });
    }
    pedir();
    doc.addEventListener('visibilitychange', function () {
      if (!doc.hidden && (!wakeLock || wakeLock.released)) pedir();
    });
  };

  /** Registra sw.js en la raíz del sitio (alcance = ROOT_URL). */
  Core.registerSW = function () {
    if (!('serviceWorker' in global.navigator)) return Promise.resolve(null);
    return global.navigator.serviceWorker
      .register(Core.url('sw.js'), { scope: Core.ROOT_URL })
      .catch(function (e) { console.warn('[Conecta] No se pudo registrar el Service Worker:', e); return null; });
  };

  /* ======================================================================
   *  GENERADOR DE QR (autocontenido: modo byte, corrección M, versiones 1-10)
   *  Basado en el algoritmo estándar ISO/IEC 18004 (Reed-Solomon GF(256),
   *  máscaras 0-7 con penalización). Capacidad: hasta 213 bytes UTF-8.
   * ==================================================================== */
  var QR = (function () {
    var ECC_POR_BLOQUE = [-1, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26];
    var NUM_BLOQUES = [-1, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5];

    function bit(x, i) { return ((x >>> i) & 1) !== 0; }

    function utf8(texto) {
      var s = unescape(encodeURIComponent(texto));
      var out = [];
      for (var i = 0; i < s.length; i++) out.push(s.charCodeAt(i));
      return out;
    }

    function modulosCrudos(ver) {
      var r = (16 * ver + 128) * ver + 64;
      if (ver >= 2) {
        var na = Math.floor(ver / 7) + 2;
        r -= (25 * na - 10) * na - 55;
        if (ver >= 7) r -= 36;
      }
      return r;
    }

    function codewordsDatos(ver) {
      return Math.floor(modulosCrudos(ver) / 8) - ECC_POR_BLOQUE[ver] * NUM_BLOQUES[ver];
    }

    function rsMul(x, y) {
      var z = 0;
      for (var i = 7; i >= 0; i--) {
        z = (z << 1) ^ ((z >>> 7) * 0x11D);
        z ^= ((y >>> i) & 1) * x;
      }
      return z;
    }

    function rsDivisor(grado) {
      var r = [];
      for (var i = 0; i < grado - 1; i++) r.push(0);
      r.push(1);
      var raiz = 1;
      for (var k = 0; k < grado; k++) {
        for (var j = 0; j < r.length; j++) {
          r[j] = rsMul(r[j], raiz);
          if (j + 1 < r.length) r[j] ^= r[j + 1];
        }
        raiz = rsMul(raiz, 0x02);
      }
      return r;
    }

    function rsResto(datos, divisor) {
      var r = divisor.map(function () { return 0; });
      datos.forEach(function (b) {
        var factor = b ^ r.shift();
        r.push(0);
        divisor.forEach(function (coef, i) { r[i] ^= rsMul(coef, factor); });
      });
      return r;
    }

    function agregarEccEntrelazar(datos, ver) {
      var nb = NUM_BLOQUES[ver];
      var eccLen = ECC_POR_BLOQUE[ver];
      var crudos = Math.floor(modulosCrudos(ver) / 8);
      var cortos = nb - (crudos % nb);
      var largoCorto = Math.floor(crudos / nb);
      var bloques = [];
      var div = rsDivisor(eccLen);
      for (var i = 0, k = 0; i < nb; i++) {
        var n = largoCorto - eccLen + (i < cortos ? 0 : 1);
        var dat = datos.slice(k, k + n);
        k += n;
        var ecc = rsResto(dat, div);
        if (i < cortos) dat.push(0);
        bloques.push(dat.concat(ecc));
      }
      var res = [];
      for (var c = 0; c < bloques[0].length; c++) {
        for (var b = 0; b < bloques.length; b++) {
          if (c !== largoCorto - eccLen || b >= cortos) res.push(bloques[b][c]);
        }
      }
      return res;
    }

    function posicionesAlineacion(ver, size) {
      if (ver === 1) return [];
      var na = Math.floor(ver / 7) + 2;
      var paso = ver === 32 ? 26 : Math.ceil((ver * 4 + 4) / (na * 2 - 2)) * 2;
      var r = [6];
      for (var pos = size - 7; r.length < na; pos -= paso) r.splice(1, 0, pos);
      return r;
    }

    function codificar(texto) {
      var bytes = utf8(texto);
      var ver, bitsDatos;
      for (ver = 1; ver <= 10; ver++) {
        var bitsConteo = ver <= 9 ? 8 : 16;
        var necesarios = 4 + bitsConteo + bytes.length * 8;
        if (necesarios <= codewordsDatos(ver) * 8) { bitsDatos = codewordsDatos(ver) * 8; break; }
      }
      if (ver > 10) throw new Error('El texto es demasiado largo para el QR (máx. 213 bytes).');

      var bits = [];
      function push(valor, n) { for (var i = n - 1; i >= 0; i--) bits.push((valor >>> i) & 1); }
      push(0x4, 4);
      push(bytes.length, ver <= 9 ? 8 : 16);
      bytes.forEach(function (b) { push(b, 8); });
      push(0, Math.min(4, bitsDatos - bits.length));
      push(0, (8 - (bits.length % 8)) % 8);
      var datos = [];
      for (var i = 0; i < bits.length; i += 8) {
        var v = 0;
        for (var j = 0; j < 8; j++) v = (v << 1) | bits[i + j];
        datos.push(v);
      }
      for (var pad = 0xEC; datos.length < codewordsDatos(ver); pad ^= 0xEC ^ 0x11) datos.push(pad);

      var size = ver * 4 + 17;
      var mod = [];
      var fn = [];
      for (var y = 0; y < size; y++) {
        mod.push(new Array(size).fill(false));
        fn.push(new Array(size).fill(false));
      }
      function setFn(x, y2, oscuro) { mod[y2][x] = oscuro; fn[y2][x] = true; }

      function dibujarBuscador(cx, cy) {
        for (var dy = -4; dy <= 4; dy++) {
          for (var dx = -4; dx <= 4; dx++) {
            var dist = Math.max(Math.abs(dx), Math.abs(dy));
            var xx = cx + dx, yy = cy + dy;
            if (xx >= 0 && xx < size && yy >= 0 && yy < size) setFn(xx, yy, dist !== 2 && dist !== 4);
          }
        }
      }

      function dibujarAlineacion(cx, cy) {
        for (var dy = -2; dy <= 2; dy++) {
          for (var dx = -2; dx <= 2; dx++) setFn(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
        }
      }

      function dibujarFormato(mascara) {
        // Nivel de corrección M => bits de formato 0b00
        var data = (0 << 3) | mascara;
        var rem = data;
        for (var i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
        var b = ((data << 10) | rem) ^ 0x5412;
        for (var a = 0; a <= 5; a++) setFn(8, a, bit(b, a));
        setFn(8, 7, bit(b, 6));
        setFn(8, 8, bit(b, 7));
        setFn(7, 8, bit(b, 8));
        for (var c = 9; c < 15; c++) setFn(14 - c, 8, bit(b, c));
        for (var d = 0; d < 8; d++) setFn(size - 1 - d, 8, bit(b, d));
        for (var e = 8; e < 15; e++) setFn(8, size - 15 + e, bit(b, e));
        setFn(8, size - 8, true);
      }

      function dibujarVersion() {
        if (ver < 7) return;
        var rem = ver;
        for (var i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1F25);
        var b = (ver << 12) | rem;
        for (var k = 0; k < 18; k++) {
          var v = bit(b, k);
          var a = size - 11 + (k % 3);
          var c = Math.floor(k / 3);
          setFn(a, c, v);
          setFn(c, a, v);
        }
      }

      // Patrones de función
      for (var t = 0; t < size; t++) { setFn(6, t, t % 2 === 0); setFn(t, 6, t % 2 === 0); }
      dibujarBuscador(3, 3);
      dibujarBuscador(size - 4, 3);
      dibujarBuscador(3, size - 4);
      var alin = posicionesAlineacion(ver, size);
      for (var ai = 0; ai < alin.length; ai++) {
        for (var aj = 0; aj < alin.length; aj++) {
          if ((ai === 0 && aj === 0) || (ai === 0 && aj === alin.length - 1) || (ai === alin.length - 1 && aj === 0)) continue;
          dibujarAlineacion(alin[ai], alin[aj]);
        }
      }
      dibujarFormato(0);
      dibujarVersion();

      // Codewords (datos + ECC) en zigzag
      var cw = agregarEccEntrelazar(datos, ver);
      var idx = 0;
      for (var right = size - 1; right >= 1; right -= 2) {
        if (right === 6) right = 5;
        for (var vert = 0; vert < size; vert++) {
          for (var j2 = 0; j2 < 2; j2++) {
            var x = right - j2;
            var arriba = ((right + 1) & 2) === 0;
            var yy2 = arriba ? size - 1 - vert : vert;
            if (!fn[yy2][x] && idx < cw.length * 8) {
              mod[yy2][x] = bit(cw[idx >>> 3], 7 - (idx & 7));
              idx++;
            }
          }
        }
      }

      function aplicarMascara(m) {
        for (var yy3 = 0; yy3 < size; yy3++) {
          for (var xx3 = 0; xx3 < size; xx3++) {
            var inv;
            switch (m) {
              case 0: inv = (xx3 + yy3) % 2 === 0; break;
              case 1: inv = yy3 % 2 === 0; break;
              case 2: inv = xx3 % 3 === 0; break;
              case 3: inv = (xx3 + yy3) % 3 === 0; break;
              case 4: inv = (Math.floor(xx3 / 3) + Math.floor(yy3 / 2)) % 2 === 0; break;
              case 5: inv = (xx3 * yy3) % 2 + (xx3 * yy3) % 3 === 0; break;
              case 6: inv = ((xx3 * yy3) % 2 + (xx3 * yy3) % 3) % 2 === 0; break;
              default: inv = ((xx3 + yy3) % 2 + (xx3 * yy3) % 3) % 2 === 0;
            }
            if (!fn[yy3][xx3] && inv) mod[yy3][xx3] = !mod[yy3][xx3];
          }
        }
      }

      function penalizacion() {
        var total = 0;
        var i, j;
        var lineas = [];
        for (i = 0; i < size; i++) {
          var fila = '', col = '';
          for (j = 0; j < size; j++) { fila += mod[i][j] ? '1' : '0'; col += mod[j][i] ? '1' : '0'; }
          lineas.push(fila, col);
        }
        lineas.forEach(function (s) {
          var run = 1;
          for (var k = 1; k <= s.length; k++) {
            if (k < s.length && s[k] === s[k - 1]) run++;
            else { if (run >= 5) total += 3 + (run - 5); run = 1; }
          }
          ['10111010000', '00001011101'].forEach(function (p) {
            var pos = s.indexOf(p);
            while (pos >= 0) { total += 40; pos = s.indexOf(p, pos + 1); }
          });
        });
        for (i = 0; i < size - 1; i++) {
          for (j = 0; j < size - 1; j++) {
            var c = mod[i][j];
            if (c === mod[i][j + 1] && c === mod[i + 1][j] && c === mod[i + 1][j + 1]) total += 3;
          }
        }
        var oscuros = 0;
        for (i = 0; i < size; i++) for (j = 0; j < size; j++) if (mod[i][j]) oscuros++;
        var celdas = size * size;
        total += (Math.ceil(Math.abs(oscuros * 20 - celdas * 10) / celdas) - 1) * 10;
        return total;
      }

      var mejor = 0, mejorPen = Infinity;
      for (var m = 0; m < 8; m++) {
        aplicarMascara(m);
        dibujarFormato(m);
        var pen = penalizacion();
        if (pen < mejorPen) { mejorPen = pen; mejor = m; }
        aplicarMascara(m);
      }
      aplicarMascara(mejor);
      dibujarFormato(mejor);
      return { size: size, modules: mod };
    }

    return { encode: codificar };
  })();

  function opcionesQR(o) {
    o = o || {};
    return {
      margen: o.margen === undefined ? 4 : o.margen,
      oscuro: o.oscuro || '#000000',
      claro: o.claro || '#ffffff'
    };
  }

  Core.qr = {
    /** Matriz de módulos: { size, modules[y][x] } */
    matriz: function (texto) { return QR.encode(String(texto)); },

    /** Devuelve un string SVG escalable (width/height 100% del contenedor). */
    toSVG: function (texto, o) {
      var op = opcionesQR(o);
      var q = QR.encode(String(texto));
      var total = q.size + op.margen * 2;
      var d = [];
      for (var y = 0; y < q.size; y++) {
        for (var x = 0; x < q.size; x++) {
          if (q.modules[y][x]) d.push('M' + (x + op.margen) + ',' + (y + op.margen) + 'h1v1h-1z');
        }
      }
      return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + total + ' ' + total +
        '" width="100%" height="100%" shape-rendering="crispEdges" role="img" aria-label="Código QR">' +
        '<rect width="100%" height="100%" fill="' + op.claro + '"/>' +
        '<path d="' + d.join('') + '" fill="' + op.oscuro + '"/></svg>';
    },

    /** Inserta el QR (SVG) dentro de un contenedor. */
    render: function (contenedor, texto, o) {
      var nodo = typeof contenedor === 'string' ? doc.querySelector(contenedor) : contenedor;
      if (!nodo) return null;
      nodo.innerHTML = Core.qr.toSVG(texto, o);
      nodo.setAttribute('data-qr', String(texto));
      return nodo;
    },

    /** Dibuja el QR en un <canvas> (px = tamaño en píxeles). */
    toCanvas: function (canvas, texto, o) {
      var op = opcionesQR(o);
      var px = (o && o.px) || 256;
      var q = QR.encode(String(texto));
      var total = q.size + op.margen * 2;
      var escala = Math.floor(px / total) || 1;
      canvas.width = canvas.height = total * escala;
      var ctx = canvas.getContext('2d');
      ctx.fillStyle = op.claro;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = op.oscuro;
      for (var y = 0; y < q.size; y++) {
        for (var x = 0; x < q.size; x++) {
          if (q.modules[y][x]) ctx.fillRect((x + op.margen) * escala, (y + op.margen) * escala, escala, escala);
        }
      }
      return canvas;
    },

    /**
     * Renderiza el QR del pasajero para un conductor. Solo repinta si cambió el
     * contenido (evita parpadeos en el polling de la tablet).
     */
    renderParaConductor: function (contenedor, idConductor, o) {
      var nodo = typeof contenedor === 'string' ? doc.querySelector(contenedor) : contenedor;
      if (!nodo) return null;
      var url = Core.pasajeroUrl(idConductor);
      if (nodo.getAttribute('data-qr') !== url) Core.qr.render(nodo, url, o);
      return url;
    }
  };

  /* ======================================================================
   *  ARRANQUE
   * ==================================================================== */
  Core.theme.aplicar();

  global.ConectaCore = Core;
})(window);
