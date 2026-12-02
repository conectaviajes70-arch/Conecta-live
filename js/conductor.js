
conductor.js
100%
/**
 * Conecta – Interfaz del Conductor
 * ---------------------------------------------------------------------------
 * - Login (ID o teléfono + PIN) con sesión persistente (ConectaCore.Session).
 * - Switch En línea / Desconectado.
 * - Polling cada 6 s (En línea / Ocupado) o 15 s (Desconectado). Cada consulta
 *   actúa también como latido: si se detiene > 45 s, el backend lo marca
 *   DESCONECTADO.
 * - Alertas prioritarias (PENDIENTE_DIRECTO): sonido, vibración y cuenta
 *   regresiva de 30 s con Aceptar / Rechazar.
 * - Pool general: botón "Tomar viaje" (el backend resuelve la carrera con lock).
 * - Viaje activo: EN_CAMINO -> EN_CURSO -> FINALIZADO / CANCELADO.
 * Requiere: core.js y api.js cargados antes.
 */
(function () {
  'use strict';

  const Core = window.ConectaCore;
  const API = window.ConectaAPI;

  const ROL = 'conductor';
  const POLL_ONLINE_MS = 6000;
  const POLL_OFFLINE_MS = 15000;
  const TITULO_BASE = 'Conductor – Conecta';

  const ETIQUETA_ESTADO = { EN_LINEA: 'En línea', OCUPADO: 'En viaje', DESCONECTADO: 'Desconectado' };
  const ETIQUETA_SWITCH = { EN_LINEA: 'En línea', OCUPADO: 'Ocupado', DESCONECTADO: 'Desconectado' };
  const HINT_ESTADO = {
    EN_LINEA: 'Recibirás alertas de viajes directos y verás los viajes disponibles.',
    OCUPADO: 'Termina o cancela tu viaje activo para volver a estar disponible.',
    DESCONECTADO: 'Activa “En línea” para recibir viajes.'
  };
  const ETIQUETA_VIAJE = { EN_CAMINO: 'Rumbo al pasajero', EN_CURSO: 'En curso' };

  /* ----------------------------- estado local ----------------------------- */
  const S = {
    sesion: null,        // { id_conductor, pin, perfil }
    estado: 'DESCONECTADO',
    cambiando: false,    // cambio de estado en curso (switch)
    timeoutMs: 30000,
    skew: 0,             // reloj del servidor - reloj local (ms)
    poolIds: null,       // ids vistos en el pool (null = aún sin referencia)
    activoClave: '',
    wakeActivado: false
  };
  const directos = new Map(); // id_viaje -> entrada de tarjeta
  const pool = new Map();
  const R = {};
  let poller = null;

  /* ------------------------------- helpers ------------------------------- */
  function cargarRefs() {
    const mapa = {
      chipRed: 'chip-red', btnTema: 'btn-tema', btnSalir: 'btn-salir',
      vistaLogin: 'vista-login', vistaPanel: 'vista-panel',
      formLogin: 'form-login', loginIdent: 'login-ident', loginPin: 'login-pin',
      loginError: 'login-error', btnLogin: 'btn-login',
      saludo: 'saludo', badgeEstado: 'badge-estado', sw: 'sw-linea', swTexto: 'sw-texto',
      estadoHint: 'estado-hint', avisoSonido: 'aviso-sonido', btnSonido: 'btn-sonido',
      secDirectos: 'sec-directos', listaDirectos: 'lista-directos',
      secActivo: 'sec-activo', activoCont: 'activo-cont',
      secPool: 'sec-pool', poolCount: 'pool-count', listaPool: 'lista-pool', poolVacio: 'pool-vacio',
      perfilAvatar: 'perfil-avatar', perfilNombre: 'perfil-nombre', perfilAuto: 'perfil-auto',
      perfilRecord: 'perfil-record', perfilCalif: 'perfil-calif',
      vinculoCodigo: 'vinculo-codigo', vinculoId: 'vinculo-id', btnCopiar: 'btn-copiar'
    };
    Object.keys(mapa).forEach((k) => { R[k] = document.getElementById(mapa[k]); });
  }

  function setText(el, valor) {
    const t = String(valor == null ? '' : valor);
    if (el.textContent !== t) el.textContent = t;
  }

  function iniciales(nombre) {
    const partes = String(nombre || '').trim().split(/\s+/).filter(Boolean);
    return ((partes[0] || 'C').charAt(0) + (partes[1] ? partes[1].charAt(0) : '')).toUpperCase();
  }

  function hace(ms) {
    const min = Math.max(0, Math.floor((Date.now() + S.skew - Number(ms)) / 60000));
    return min < 1 ? 'hace instantes' : 'hace ' + min + ' min';
  }

  function mostrarVista(nombre) {
    R.vistaLogin.hidden = nombre !== 'login';
    R.vistaPanel.hidden = nombre !== 'panel';
    R.btnSalir.hidden = nombre !== 'panel';
  }

  function mostrarChipRed(visible) { R.chipRed.hidden = !visible; }

  /** Ejecuta una acción de botón: bloquea el grupo, muestra spinner y refresca al terminar. */
  async function ejecutar(btn, tarea) {
    if (btn.dataset.ocupado === '1') return;
    const grupo = Array.from(btn.parentNode.querySelectorAll('button'));
    const previos = grupo.map((b) => b.disabled);
    let ok = false;
    btn.dataset.ocupado = '1';
    grupo.forEach((b) => { b.disabled = true; });
    btn.classList.add('is-loading');
    try {
      await tarea();
      ok = true;
    } catch (err) {
      Core.toast(Core.mensajeError(err), 'error');
    } finally {
      btn.classList.remove('is-loading');
      btn.dataset.ocupado = '0';
      // Si tuvo éxito la tarjeta se reemplaza en el próximo refresco: se deja bloqueada para evitar dobles toques.
      if (!ok) grupo.forEach((b, i) => { b.disabled = previos[i]; });
      if (poller) poller.tick();
    }
  }

  async function confirmarYEjecutar(btn, mensaje, opts, tarea) {
    const si = await Core.confirmar(mensaje, opts);
    if (si) ejecutar(btn, tarea);
  }

  /** Mantiene una lista de tarjetas sincronizada con los datos sin recrearlas (conserva cuentas regresivas). */
  function reconciliar(listaEl, mapa, items, crear, actualizar, destruir) {
    const vistos = {};
    items.forEach((v, i) => {
      let e = mapa.get(v.id_viaje);
      if (!e) { e = crear(v); mapa.set(v.id_viaje, e); }
      actualizar(e, v);
      vistos[v.id_viaje] = true;
      const ref = listaEl.children[i];
      if (ref !== e.el) listaEl.insertBefore(e.el, ref || null);
    });
    Array.from(mapa.keys()).forEach((id) => {
      if (!vistos[id]) {
        const e = mapa.get(id);
        if (destruir) destruir(e);
        if (e.el.parentNode) e.el.parentNode.removeChild(e.el);
        mapa.delete(id);
      }
    });
  }

  function crearRuta() {
    const o = Core.el('span', { class: 'cx-strong' });
    const d = Core.el('span', { class: 'cx-strong' });
    const el = Core.el('div', { class: 'cx-trip__route' }, [
      Core.el('span', { class: 'cx-trip__dot' }),
      Core.el('span', {}, [Core.el('span', { class: 'cx-small cx-muted', text: 'Origen' }), Core.el('br'), o]),
      Core.el('span', { class: 'cx-trip__dot cx-trip__dot--dest' }),
      Core.el('span', {}, [Core.el('span', { class: 'cx-small cx-muted', text: 'Destino' }), Core.el('br'), d])
    ]);
    return { el: el, o: o, d: d };
  }

  function cred() { return S.sesion; }

  /* ----------------------------- perfil y estado ----------------------------- */
  function pintarPerfil(p) {
    if (!p) return;
    setText(R.saludo, 'Hola, ' + String(p.nombre || 'conductor').split(' ')[0]);
    setText(R.perfilAvatar, iniciales(p.nombre));
    setText(R.perfilNombre, p.nombre);
    setText(R.perfilAuto, [p.auto, p.placas].filter(Boolean).join(' · '));
    setText(R.perfilRecord, p.record_viajes);
    setText(R.perfilCalif, (Number(p.calificacion) || 0).toFixed(1) + ' ★');
    setText(R.vinculoId, p.id_conductor);
    if (p.codigo_vinculacion) setText(R.vinculoCodigo, p.codigo_vinculacion);
    if (S.sesion) {
      const previo = S.sesion.perfil || {};
      S.sesion = Core.Session.update(ROL, { perfil: Object.assign({}, previo, p) });
    }
  }

  function pintarEstado(est) {
    S.estado = est;
    R.badgeEstado.className = 'cx-badge cx-badge--' + est.toLowerCase();
    setText(R.badgeEstado, ETIQUETA_ESTADO[est] || est);
    R.sw.checked = est !== 'DESCONECTADO';
    R.sw.disabled = est === 'OCUPADO' || S.cambiando;
    setText(R.swTexto, ETIQUETA_SWITCH[est] || est);
    setText(R.estadoHint, HINT_ESTADO[est] || '');
    if (poller) poller.setInterval(est === 'DESCONECTADO' ? POLL_OFFLINE_MS : POLL_ONLINE_MS);
    if (est === 'DESCONECTADO') Core.alerta.detener();
    if (est !== 'DESCONECTADO' && !S.wakeActivado) {
      // Mantiene la pantalla encendida mientras trabaja (el latido depende de que la app siga activa).
      S.wakeActivado = true;
      Core.keepAwake();
    }
  }

  /* ----------------------------- alertas directas ----------------------------- */
  function sincronizarCuenta(e, segundos) {
    if (segundos === null || segundos === undefined) return;
    const total = Math.max(1, Math.round(S.timeoutMs / 1000));
    const nuevo = Date.now() + Number(segundos) * 1000;
    if (e.cd && Math.abs(nuevo - e.deadline) <= 1500) return;
    if (e.cd) e.cd.stop();
    e.deadline = nuevo;
    if (Number(segundos) > 0 && e.btnA.dataset.ocupado !== '1') {
      e.btnA.disabled = false;
      e.btnR.disabled = false;
    }
    e.cd = Core.countdown(nuevo, (s) => {
      setText(e.ringTxt, s);
      e.ring.style.setProperty('--p', Math.max(0, Math.min(100, (s / total) * 100)).toFixed(1));
    }, () => {
      e.btnA.disabled = true;
      e.btnR.disabled = true;
      setText(e.meta, 'Tiempo agotado · pasando a otros conductores…');
    });
  }

  function crearDirecto(v) {
    const ringTxt = Core.el('span', { text: '--' });
    const ring = Core.el('div', { class: 'cx-countdown', role: 'timer', 'aria-label': 'Segundos para aceptar' }, [ringTxt]);
    const nombre = Core.el('span', { class: 'cx-strong' });
    const meta = Core.el('span', { class: 'cx-small cx-muted' });
    const ruta = crearRuta();
    const tarifa = Core.el('div', { class: 'cx-trip__fare' });
    const btnA = Core.el('button', { class: 'cx-btn cx-btn--ok cx-btn--lg cx-btn--block', type: 'button', text: 'Aceptar' });
    const btnR = Core.el('button', { class: 'cx-btn cx-btn--ghost cx-btn--lg cx-btn--block', type: 'button', text: 'Rechazar' });
    const el = Core.el('li', { class: 'cx-trip cx-trip--urgent', 'data-id': v.id_viaje }, [
      Core.el('div', { class: 'cx-row cx-row--between' }, [
        Core.el('div', { class: 'cx-stack-sm cx-grow' }, [
          Core.el('span', { class: 'cx-badge cx-badge--pendiente_directo', text: 'Para ti' }),
          nombre,
          meta
        ]),
        ring
      ]),
      ruta.el,
      tarifa,
      Core.el('div', { class: 'cx-trip__actions' }, [btnA, btnR])
    ]);
    const e = { el: el, ring: ring, ringTxt: ringTxt, nombre: nombre, meta: meta, ruta: ruta, tarifa: tarifa, btnA: btnA, btnR: btnR, cd: null, deadline: 0 };

    btnA.addEventListener('click', () => ejecutar(btnA, async () => {
      Core.alerta.detener();
      const s = cred();
      await API.aceptarViaje(s.id_conductor, s.pin, v.id_viaje);
      Core.toast('Viaje aceptado. ¡Rumbo al pasajero!', 'success');
    }));
    btnR.addEventListener('click', () => ejecutar(btnR, async () => {
      Core.alerta.detener();
      const s = cred();
      await API.rechazarViaje(s.id_conductor, s.pin, v.id_viaje);
      Core.toast('Viaje rechazado: pasa a otros conductores.', 'info');
    }));
    return e;
  }

  function actualizarDirecto(e, v) {
    setText(e.nombre, v.nombre_pasajero || 'Pasajero');
    if (!e.btnA.disabled) setText(e.meta, 'Solicitado a las ' + Core.fmt.hora(v.creado_en));
    setText(e.ruta.o, v.origen);
    setText(e.ruta.d, v.destino);
    setText(e.tarifa, Core.fmt.moneda(v.tarifa));
    sincronizarCuenta(e, v.segundos_restantes);
  }

  function destruirDirecto(e) { if (e.cd) e.cd.stop(); }

  function renderDirectos(items) {
    reconciliar(R.listaDirectos, directos, items, crearDirecto, actualizarDirecto, destruirDirecto);
    R.secDirectos.hidden = items.length === 0;
    if (items.length > 0) {
      if (!Core.alerta.activa()) Core.alerta.iniciar();
      document.title = '🔔 (' + items.length + ') Viaje para ti';
    } else {
      Core.alerta.detener();
      document.title = TITULO_BASE;
    }
  }

  /* ----------------------------- pool general ----------------------------- */
  function crearPool(v) {
    const nombre = Core.el('span', { class: 'cx-strong' });
    const meta = Core.el('span', { class: 'cx-small cx-muted' });
    const ruta = crearRuta();
    const tarifa = Core.el('div', { class: 'cx-trip__fare' });
    const btn = Core.el('button', { class: 'cx-btn cx-btn--lg cx-btn--block', type: 'button', text: 'Tomar viaje' });
    const el = Core.el('li', { class: 'cx-trip', 'data-id': v.id_viaje }, [
      Core.el('div', { class: 'cx-row cx-row--between' }, [
        Core.el('div', { class: 'cx-stack-sm cx-grow' }, [nombre, meta]),
        Core.el('span', { class: 'cx-badge cx-badge--pool_general', text: 'Disponible' })
      ]),
      ruta.el,
      tarifa,
      Core.el('div', { class: 'cx-trip__actions' }, [btn])
    ]);
    btn.addEventListener('click', () => ejecutar(btn, async () => {
      const s = cred();
      await API.tomarViaje(s.id_conductor, s.pin, v.id_viaje);
      Core.toast('¡Viaje tomado! Rumbo al pasajero.', 'success');
    }));
    return { el: el, nombre: nombre, meta: meta, ruta: ruta, tarifa: tarifa, btn: btn };
  }

  function actualizarPool(e, v) {
    setText(e.nombre, v.nombre_pasajero || 'Pasajero');
    setText(e.meta, 'Solicitado ' + hace(v.creado_en) + ' · ' + Core.fmt.hora(v.creado_en));
    setText(e.ruta.o, v.origen);
    setText(e.ruta.d, v.destino);
    setText(e.tarifa, Core.fmt.moneda(v.tarifa));
  }

  function renderPool(items) {
    const visible = S.estado !== 'OCUPADO';
    const lista = visible ? items : [];
    R.secPool.hidden = !visible;
    reconciliar(R.listaPool, pool, lista, crearPool, actualizarPool);
    setText(R.poolCount, lista.length);
    R.poolVacio.hidden = lista.length > 0;
    setText(R.poolVacio, S.estado === 'DESCONECTADO'
      ? 'Conéctate para ver los viajes disponibles.'
      : 'Por ahora no hay viajes disponibles. Te avisaremos cuando llegue uno.');

    if (S.estado !== 'EN_LINEA') { S.poolIds = null; return; }
    if (S.poolIds) {
      const nuevos = lista.filter((v) => !S.poolIds.has(v.id_viaje));
      if (nuevos.length) {
        Core.audio.beep(660, 160, 0.3);
        Core.toast(nuevos.length === 1 ? 'Nuevo viaje disponible' : nuevos.length + ' nuevos viajes disponibles', 'info');
      }
    }
    S.poolIds = new Set(lista.map((v) => v.id_viaje));
  }

  /* ----------------------------- viaje activo ----------------------------- */
  function construirActivo(v) {
    const enCurso = v.estado === 'EN_CURSO';
    const ruta = crearRuta();
    setText(ruta.o, v.origen);
    setText(ruta.d, v.destino);

    const tel = String(v.telefono_pasajero || '').replace(/[^\d+]/g, '');
    const llamar = tel ? Core.el('a', { class: 'cx-btn cx-btn--soft cx-btn--sm', href: 'tel:' + tel, text: '📞 Llamar' }) : null;
    const destinoMapa = enCurso ? v.destino : v.origen;
    const mapa = Core.el('a', {
      class: 'cx-btn cx-btn--ghost cx-btn--block',
      href: 'https://www.google.com/maps/dir/?api=1&destination=' + encodeURIComponent(destinoMapa) + '&travelmode=driving',
      target: '_blank',
      rel: 'noopener',
      text: enCurso ? '🗺️ Navegar al destino' : '🗺️ Navegar al punto de recogida'
    });
    const btnPrincipal = Core.el('button', {
      class: 'cx-btn cx-btn--lg cx-btn--block' + (enCurso ? ' cx-btn--ok' : ''),
      type: 'button',
      text: enCurso ? 'Finalizar viaje' : 'Iniciar viaje'
    });
    const btnCancelar = Core.el('button', { class: 'cx-btn cx-btn--danger cx-btn--lg cx-btn--block', type: 'button', text: 'Cancelar viaje' });

    btnPrincipal.addEventListener('click', () => {
      if (!enCurso) {
        ejecutar(btnPrincipal, async () => {
          const s = cred();
          await API.cambiarEstadoViaje(s.id_conductor, s.pin, v.id_viaje, 'EN_CURSO');
          Core.toast('Viaje iniciado. ¡Buen camino!', 'success');
        });
        return;
      }
      confirmarYEjecutar(btnPrincipal, '¿Finalizar el viaje?', { si: 'Finalizar', no: 'Volver' }, async () => {
        const s = cred();
        await API.cambiarEstadoViaje(s.id_conductor, s.pin, v.id_viaje, 'FINALIZADO');
        Core.toast('Viaje finalizado. Tarifa: ' + Core.fmt.moneda(v.tarifa), 'success', 5000);
      });
    });

    btnCancelar.addEventListener('click', () => {
      confirmarYEjecutar(btnCancelar, '¿Cancelar este viaje? Se avisará al pasajero.', { si: 'Cancelar viaje', no: 'Volver' }, async () => {
        const s = cred();
        await API.cambiarEstadoViaje(s.id_conductor, s.pin, v.id_viaje, 'CANCELADO');
        Core.toast('Viaje cancelado.', 'warn');
      });
    });

    return Core.el('div', { class: 'cx-trip' }, [
      Core.el('div', { class: 'cx-row cx-row--between' }, [
        Core.el('div', { class: 'cx-stack-sm cx-grow' }, [
          Core.el('span', { class: 'cx-badge cx-badge--' + v.estado.toLowerCase(), text: ETIQUETA_VIAJE[v.estado] || v.estado }),
          Core.el('span', { class: 'cx-strong', text: v.nombre_pasajero || 'Pasajero' })
        ]),
        llamar
      ]),
      ruta.el,
      Core.el('div', { class: 'cx-trip__fare', text: Core.fmt.moneda(v.tarifa) }),
      mapa,
      Core.el('div', { class: 'cx-trip__actions' }, [btnPrincipal, btnCancelar])
    ]);
  }

  function renderActivo(v) {
    if (!v) {
      R.secActivo.hidden = true;
      if (S.activoClave) R.activoCont.replaceChildren();
      S.activoClave = '';
      return;
    }
    R.secActivo.hidden = false;
    const clave = v.id_viaje + '|' + v.estado + '|' + (v.telefono_pasajero || '');
    if (clave === S.activoClave) return;
    S.activoClave = clave;
    R.activoCont.replaceChildren(construirActivo(v));
  }

  /* ----------------------------- polling ----------------------------- */
  async function consultar() {
    const s = S.sesion;
    if (!s) return;
    const r = await API.listarViajesConductor(s.id_conductor, s.pin);
    if (S.sesion !== s) return; // cerró sesión durante la petición

    mostrarChipRed(false);
    S.timeoutMs = r.timeout_directo_ms || 30000;
    if (r.server_time) S.skew = Number(r.server_time) - Date.now();
    if (!S.cambiando) pintarEstado(r.estado_conductor);

    renderDirectos(r.directos || []);
    renderActivo(r.activo || null);
    renderPool(r.pool || []);
  }

  function manejarErrorPoll(err, fallos) {
    if (err && err.code === 'CREDENCIALES') {
      cerrarSesionLocal('Tu sesión ya no es válida. Inicia sesión de nuevo.');
      return;
    }
    if (err && err.code === 'DEMASIADOS_INTENTOS') {
      Core.toast(Core.mensajeError(err), 'error');
    }
    if (fallos >= 2) mostrarChipRed(true);
  }

  /* ----------------------------- sesión ----------------------------- */
  function iniciarSesion(conductor, pin) {
    S.sesion = Core.Session.set(ROL, { id_conductor: conductor.id_conductor, pin: pin, perfil: conductor });
    Core.Storage.set('conductor:ultimo_id', conductor.id_conductor);
    pintarPerfil(conductor);
    pintarEstado(conductor.estado);
    mostrarVista('panel');
    poller.start();
  }

  async function refrescarPerfil() {
    const s = S.sesion;
    if (!s) return;
    try {
      const r = await API.loginConductor(s.id_conductor, s.pin);
      if (S.sesion !== s) return;
      pintarPerfil(r.conductor);
      if (!S.cambiando) pintarEstado(r.conductor.estado);
    } catch (err) {
      if (err && err.code === 'CREDENCIALES') cerrarSesionLocal('Tu sesión ya no es válida. Inicia sesión de nuevo.');
    }
  }

  function cerrarSesionLocal(mensaje) {
    if (poller) poller.stop();
    Core.alerta.detener();
    directos.forEach(destruirDirecto);
    directos.clear();
    pool.clear();
    R.listaDirectos.replaceChildren();
    R.listaPool.replaceChildren();
    R.activoCont.replaceChildren();
    R.secDirectos.hidden = true;
    R.secActivo.hidden = true;
    S.sesion = null;
    S.estado = 'DESCONECTADO';
    S.cambiando = false;
    S.poolIds = null;
    S.activoClave = '';
    Core.Session.clear(ROL);
    mostrarChipRed(false);
    document.title = TITULO_BASE;
    R.loginPin.value = '';
    mostrarVista('login');
    if (mensaje) Core.toast(mensaje, 'warn');
  }

  async function salir() {
    if (S.estado === 'OCUPADO') {
      Core.toast('Termina o cancela tu viaje antes de cerrar sesión.', 'warn');
      return;
    }
    const si = await Core.confirmar('¿Cerrar sesión? Quedarás desconectado.', { si: 'Salir', no: 'Cancelar' });
    if (!si) return;
    const s = S.sesion;
    try {
      await API.cambiarEstadoConductor(s.id_conductor, s.pin, 'DESCONECTADO');
    } catch (err) {
      if (err && err.code === 'VIAJE_ACTIVO') {
        Core.toast(Core.mensajeError(err), 'warn');
        return;
      }
      /* otros errores (red): se cierra igualmente; el backend lo marcará desconectado por falta de latido */
    }
    cerrarSesionLocal();
  }

  /* ----------------------------- eventos de UI ----------------------------- */
  function mostrarErrorLogin(msg) {
    R.loginError.textContent = msg;
    R.loginError.hidden = false;
  }

  async function onLogin(ev) {
    ev.preventDefault();
    const ident = R.loginIdent.value.trim();
    const pin = R.loginPin.value;
    R.loginError.hidden = true;
    if (!ident || !pin) {
      mostrarErrorLogin('Ingresa tu ID o teléfono y tu PIN.');
      return;
    }
    Core.audio.desbloquear();
    R.btnLogin.disabled = true;
    R.btnLogin.classList.add('is-loading');
    try {
      const r = await API.loginConductor(ident, pin);
      iniciarSesion(r.conductor, pin);
    } catch (err) {
      mostrarErrorLogin(Core.mensajeError(err));
    } finally {
      R.btnLogin.disabled = false;
      R.btnLogin.classList.remove('is-loading');
    }
  }

  async function onCambiarEstado() {
    const s = S.sesion;
    if (!s) return;
    Core.audio.desbloquear();
    const quiere = R.sw.checked ? 'EN_LINEA' : 'DESCONECTADO';
    S.cambiando = true;
    R.sw.disabled = true;
    try {
      const r = await API.cambiarEstadoConductor(s.id_conductor, s.pin, quiere);
      S.cambiando = false;
      pintarPerfil(r.conductor);
      pintarEstado(r.conductor.estado);
      if (r.conductor.estado === 'DESCONECTADO') {
        renderDirectos([]);
        renderPool([]);
        Core.toast('Estás desconectado.', 'info');
      } else {
        Core.toast('Estás en línea. ¡Buen servicio!', 'success');
      }
      if (poller) poller.tick();
    } catch (err) {
      S.cambiando = false;
      pintarEstado(S.estado);
      Core.toast(Core.mensajeError(err), 'error');
    }
  }

  async function copiarCodigo() {
    const codigo = R.vinculoCodigo.textContent.trim();
    if (!codigo || codigo.indexOf('-') === 0) return;
    try {
      await navigator.clipboard.writeText(codigo);
      Core.toast('Código copiado: ' + codigo, 'success');
    } catch (err) {
      Core.toast('Tu código es ' + codigo, 'info', 6000);
    }
  }

  function actualizarBotonTema() {
    const noche = Core.theme.efectivo() === 'noche';
    R.btnTema.textContent = noche ? '☀️' : '🌙';
    R.btnTema.setAttribute('aria-label', noche ? 'Cambiar a modo día' : 'Cambiar a modo noche');
  }

  /* ----------------------------- arranque ----------------------------- */
  function init() {
    cargarRefs();
    Core.theme.init();
    actualizarBotonTema();
    Core.registerSW();

    poller = Core.poller(consultar, POLL_ONLINE_MS, { pauseWhenHidden: false, onError: manejarErrorPoll });

    R.btnTema.addEventListener('click', () => { Core.theme.toggle(); actualizarBotonTema(); });
    R.btnSalir.addEventListener('click', salir);
    R.formLogin.addEventListener('submit', onLogin);
    R.sw.addEventListener('change', onCambiarEstado);
    R.btnCopiar.addEventListener('click', copiarCodigo);
    R.btnSonido.addEventListener('click', () => { Core.audio.desbloquear(); Core.audio.beep(880, 120, 0.2); R.avisoSonido.hidden = true; });

    // El navegador exige un gesto del usuario para reproducir audio: el primer toque lo desbloquea.
    document.addEventListener('pointerdown', () => {
      Core.audio.desbloquear();
      R.avisoSonido.hidden = true;
    }, { once: true });

    window.addEventListener('online', () => { if (poller.isRunning()) poller.tick(); });

    const ultimo = Core.Storage.get('conductor:ultimo_id', '');
    if (ultimo) R.loginIdent.value = ultimo;

    const guardada = Core.Session.get(ROL);
    if (guardada && guardada.id_conductor && guardada.pin) {
      S.sesion = guardada;
      if (guardada.perfil) {
        pintarPerfil(guardada.perfil);
        pintarEstado(guardada.perfil.estado || 'DESCONECTADO');
      }
      mostrarVista('panel');
      const ctx = Core.audio.ctx();
      R.avisoSonido.hidden = !(ctx && ctx.state === 'suspended');
      refrescarPerfil();
      poller.start();
    } else {
      mostrarVista('login');
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
