
/**
 * Conecta – Tablet fija en el vehículo (modo kiosko)
 * ---------------------------------------------------------------------------
 * - Vinculación única con el conductor (ID o código de vinculación).
 * - Polling cada 12 s a ConectaAPI.estadoConductor():
 *     EN_LINEA / OCUPADO  -> bienvenida, "¿Quiénes somos?", tarjeta del conductor y QR.
 *     DESCONECTADO        -> pantalla de reposo "Vehículo fuera de servicio".
 * - El QR apunta a ConectaCore.pasajeroUrl(driverId)
 *   (https://[usuario].github.io/Conecta-beta-/pasajero/?driver_id=[ID]).
 * - Wake Lock API: mantiene la pantalla encendida, con reintento automático
 *   (al volver a la pestaña, al tocar la pantalla y cada 30 s).
 * - Ajustes ocultos: mantener presionado el logo ~2 s.
 * Requiere: core.js y api.js cargados antes.
 */
(function () {
  'use strict';

  const Core = window.ConectaCore;
  const API = window.ConectaAPI;

  const ROL = 'tablet';
  const POLL_MS = 12000;                    // entre 10 y 15 s según el flujo de negocio
  const MENU_PRESS_MS = 1800;               // pulsación larga para abrir ajustes
  const WAKE_REVISION_MS = 30000;
  const RECARGA_MS = 6 * 60 * 60 * 1000;    // recarga preventiva (toma nuevas versiones de la app)
  const VISTAS = ['vinculacion', 'activa', 'reposo', 'menu'];

  const S = {
    sesion: null,        // { id_conductor, codigo, perfil }
    perfil: null,
    vista: null,         // vista actual (sin contar el menú)
    menuAbierto: false
  };
  const R = {};
  let poller = null;

  /* ------------------------------- helpers ------------------------------- */
  function cargarRefs() {
    const mapa = {
      formVinculo: 'form-vinculo', codigo: 'codigo', vinculoError: 'vinculo-error', btnVincular: 'btn-vincular',
      avatar: 't-avatar', nombre: 't-nombre', badge: 't-badge', auto: 't-auto', record: 't-record', calif: 't-calif',
      qr: 'qr', nota: 'kiosk-nota',
      menuInfo: 'menu-info', menuPantalla: 'menu-pantalla',
      btnFullscreen: 'btn-fullscreen', btnTema: 'btn-tema', btnActualizar: 'btn-actualizar',
      btnDesvincular: 'btn-desvincular', btnCerrarMenu: 'btn-cerrar-menu'
    };
    Object.keys(mapa).forEach((k) => { R[k] = document.getElementById(mapa[k]); });
    VISTAS.forEach((v) => { R['vista_' + v] = document.getElementById('vista-' + v); });
  }

  function setText(el, valor) {
    const t = String(valor == null ? '' : valor);
    if (el.textContent !== t) el.textContent = t;
  }

  function iniciales(nombre) {
    const partes = String(nombre || '').trim().split(/\s+/).filter(Boolean);
    return ((partes[0] || 'C').charAt(0) + (partes[1] ? partes[1].charAt(0) : '')).toUpperCase();
  }

  function setChip(nombre, visible, texto) {
    Core.$$('[data-chip="' + nombre + '"]').forEach((el) => {
      if (texto) el.textContent = texto;
      el.hidden = !visible;
    });
  }

  function ocupar(btn, activo) {
    btn.disabled = activo;
    btn.classList.toggle('is-loading', activo);
  }

  /** Muestra una vista; si el menú está abierto, solo recuerda a cuál volver. */
  function fijarVista(nombre) {
    S.vista = nombre;
    if (S.menuAbierto) return;
    VISTAS.forEach((v) => { R['vista_' + v].hidden = v !== nombre; });
  }

  /* ------------------------------- Wake Lock ------------------------------- */
  const Wake = {
    sentinel: null,
    soportado: 'wakeLock' in navigator,

    activo() { return !!this.sentinel && !this.sentinel.released; },

    async pedir() {
      if (!this.soportado || document.visibilityState !== 'visible' || this.activo()) {
        this.pintar();
        return this.activo();
      }
      try {
        const s = await navigator.wakeLock.request('screen');
        this.sentinel = s;
        s.addEventListener('release', () => {
          if (this.sentinel === s) this.sentinel = null;
          this.pintar();
        });
      } catch (err) {
        this.sentinel = null; // denegado (ahorro de batería, sin gesto, etc.): se reintenta después
      }
      this.pintar();
      return this.activo();
    },

    pintar() {
      const ok = this.activo();
      setChip('pantalla', !ok, this.soportado
        ? 'Toca la pantalla para mantenerla encendida'
        : 'Este navegador no puede mantener la pantalla encendida');
      if (R.menuPantalla) {
        setText(R.menuPantalla, ok
          ? 'Pantalla: se mantiene encendida ✔'
          : (this.soportado
            ? 'Pantalla: puede apagarse. Toca la pantalla para reintentar.'
            : 'Pantalla: tu navegador no soporta Wake Lock; ajusta el tiempo de apagado del dispositivo.'));
      }
    },

    init() {
      this.pedir();
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') this.pedir();
      });
      document.addEventListener('pointerdown', () => { if (!this.activo()) this.pedir(); }, { passive: true });
      setInterval(() => { if (!this.activo()) this.pedir(); }, WAKE_REVISION_MS);
    }
  };

  /* ------------------------------- pantallas ------------------------------- */
  function pintarActiva(c) {
    setText(R.avatar, iniciales(c.nombre));
    setText(R.nombre, c.nombre);
    setText(R.auto, [c.auto, c.placas].filter(Boolean).join(' · '));
    setText(R.record, c.record_viajes);
    setText(R.calif, (Number(c.calificacion) || 0).toFixed(1) + ' ★');

    const ocupado = c.estado === 'OCUPADO';
    R.badge.className = 'cx-badge cx-badge--' + c.estado.toLowerCase();
    setText(R.badge, ocupado ? 'En viaje' : 'Disponible');
    R.nota.hidden = !ocupado;

    try {
      // QR -> ConectaCore.pasajeroUrl(driverId); solo se repinta si cambia el contenido.
      const url = Core.pasajeroUrl(c.id_conductor);
      if (R.qr.getAttribute('data-qr') !== url) Core.qr.render(R.qr, url);
    } catch (err) {
      console.error('[Conecta] No se pudo generar el QR:', err);
      R.qr.textContent = 'QR no disponible';
    }
    document.title = 'Tablet – ' + c.nombre;
  }

  function aplicarPerfil(c) {
    S.perfil = c;
    if (S.sesion) S.sesion = Core.Session.update(ROL, { perfil: c });
    if (c.estado === 'DESCONECTADO') {
      fijarVista('reposo');
    } else {
      pintarActiva(c);
      fijarVista('activa');
    }
  }

  /* ------------------------------- polling ------------------------------- */
  async function consultar() {
    const s = S.sesion;
    if (!s) return;
    const r = await API.estadoConductor(s.id_conductor);
    if (S.sesion !== s) return;
    setChip('red', false);
    aplicarPerfil(r.conductor);
  }

  function manejarErrorPoll(err, fallos) {
    if (err && err.code === 'CONDUCTOR_NO_ENCONTRADO') {
      desvincular('El conductor vinculado ya no existe. Vincula la tablet de nuevo.');
      return;
    }
    if (fallos >= 2) setChip('red', true);
  }

  function iniciarPolling() {
    if (!poller) poller = Core.poller(consultar, POLL_MS, { onError: manejarErrorPoll });
    poller.start();
  }

  /* ------------------------------- vinculación ------------------------------- */
  function mostrarErrorVinculo(msg) {
    R.vinculoError.textContent = msg;
    R.vinculoError.hidden = false;
  }

  async function onVincular(ev) {
    ev.preventDefault();
    const codigo = R.codigo.value.trim();
    R.vinculoError.hidden = true;
    if (!codigo) {
      mostrarErrorVinculo('Ingresa el ID del conductor o su código de vinculación.');
      return;
    }
    ocupar(R.btnVincular, true);
    try {
      const r = await API.vincularTablet(codigo);
      S.sesion = Core.Session.set(ROL, { id_conductor: r.conductor.id_conductor, codigo: codigo, perfil: r.conductor });
      R.codigo.value = '';
      aplicarPerfil(r.conductor);
      iniciarPolling();
      Wake.pedir();
      Core.toast('Tablet vinculada con ' + r.conductor.nombre, 'success');
    } catch (err) {
      mostrarErrorVinculo(Core.mensajeError(err));
    } finally {
      ocupar(R.btnVincular, false);
    }
  }

  function desvincular(mensaje) {
    if (poller) poller.stop();
    Core.Session.clear(ROL);
    S.sesion = null;
    S.perfil = null;
    R.qr.removeAttribute('data-qr');
    R.qr.replaceChildren();
    setChip('red', false);
    document.title = 'Tablet – Conecta';
    cerrarMenu();
    fijarVista('vinculacion');
    if (mensaje) Core.toast(mensaje, 'warn', 6000);
  }

  /* ------------------------------- ajustes ocultos ------------------------------- */
  function armarPulsacionLarga(el, ms, accion) {
    let t = null;
    const cancelar = () => { clearTimeout(t); t = null; };
    el.addEventListener('pointerdown', () => { cancelar(); t = setTimeout(accion, ms); });
    ['pointerup', 'pointerleave', 'pointercancel'].forEach((ev) => el.addEventListener(ev, cancelar));
    el.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  function abrirMenu() {
    if (S.menuAbierto) return;
    S.menuAbierto = true;
    setText(R.menuInfo, S.sesion && S.perfil
      ? 'Vinculada a ' + S.perfil.nombre + ' (' + S.sesion.id_conductor + ')'
      : 'Esta tablet aún no está vinculada.');
    R.btnDesvincular.hidden = !S.sesion;
    Wake.pintar();
    VISTAS.forEach((v) => { R['vista_' + v].hidden = v !== 'menu'; });
  }

  function cerrarMenu() {
    if (!S.menuAbierto) return;
    S.menuAbierto = false;
    VISTAS.forEach((v) => { R['vista_' + v].hidden = v !== S.vista; });
  }

  async function alternarPantallaCompleta() {
    const d = document;
    const el = d.documentElement;
    try {
      const enFs = d.fullscreenElement || d.webkitFullscreenElement;
      if (!enFs) {
        if (el.requestFullscreen) await el.requestFullscreen();
        else if (el.webkitRequestFullscreen) el.webkitRequestFullscreen();
        else throw new Error('sin soporte');
        if (window.screen.orientation && window.screen.orientation.lock) {
          try { await window.screen.orientation.lock('landscape'); } catch (e) { /* no soportado */ }
        }
      } else if (d.exitFullscreen) {
        await d.exitFullscreen();
      } else if (d.webkitExitFullscreen) {
        d.webkitExitFullscreen();
      }
    } catch (err) {
      Core.toast('Tu navegador no permitió la pantalla completa.', 'warn');
    }
  }

  /* ------------------------------- arranque ------------------------------- */
  function init() {
    cargarRefs();
    Core.theme.init();
    Core.registerSW();
    Wake.init();

    R.formVinculo.addEventListener('submit', onVincular);
    Core.$$('[data-menu-trigger]').forEach((el) => armarPulsacionLarga(el, MENU_PRESS_MS, abrirMenu));

    R.btnCerrarMenu.addEventListener('click', cerrarMenu);
    R.btnFullscreen.addEventListener('click', alternarPantallaCompleta);
    R.btnTema.addEventListener('click', () => { Core.theme.toggle(); });
    R.btnActualizar.addEventListener('click', () => {
      cerrarMenu();
      if (poller && poller.isRunning()) {
        poller.tick();
        Core.toast('Actualizando…', 'info', 1500);
      } else {
        window.location.reload();
      }
    });
    R.btnDesvincular.addEventListener('click', async () => {
      const si = await Core.confirmar('¿Desvincular esta tablet del conductor?', { si: 'Desvincular', no: 'Cancelar' });
      if (si) desvincular('Tablet desvinculada.');
    });

    window.addEventListener('online', () => { if (poller && poller.isRunning()) poller.tick(); });

    // Recarga preventiva para tomar nuevas versiones sin intervención (no interrumpe los ajustes).
    setTimeout(() => { if (!S.menuAbierto) window.location.reload(); }, RECARGA_MS);

    const guardada = Core.Session.get(ROL);
    if (guardada && guardada.id_conductor) {
      S.sesion = guardada;
      if (guardada.perfil) aplicarPerfil(guardada.perfil); // muestra lo último conocido mientras llega la primera consulta
      else fijarVista('reposo');
      iniciarPolling();
    } else {
      fijarVista('vinculacion');
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
