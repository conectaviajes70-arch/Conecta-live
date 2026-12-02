/**
 * Conecta – Interfaz del Pasajero
 * ---------------------------------------------------------------------------
 * - Lee ?driver_id= de la URL (QR de la tablet) y muestra el conductor.
 * - Registro rápido / login (teléfono + PIN); la sesión queda en localStorage.
 * - Crea el viaje: con driver_id válido y conductor en línea nace como
 *   PENDIENTE_DIRECTO (30 s para responder); sin driver_id (o si el conductor
 *   no está disponible) nace como POOL_GENERAL. El backend hace el fallback.
 * - Seguimiento en tiempo real (polling): cuenta regresiva de 30 s, búsqueda en
 *   el pool, conductor en camino, viaje en curso, finalizado o cancelado.
 * - Permite cancelar mientras el viaje no esté en curso.
 * Requiere: core.js y api.js cargados antes.
 */
(function () {
  'use strict';

  const Core = window.ConectaCore;
  const API = window.ConectaAPI;

  const ROL = 'pasajero';
  const POLL_DIRECTO_MS = 3000;
  const POLL_ACTIVO_MS = 5000;
  const TITULO_BASE = 'Pasajero – Conecta';
  const VISTAS = ['cargando', 'acceso', 'solicitud', 'viaje', 'resultado'];
  const ETIQUETA_CONDUCTOR = { EN_LINEA: 'En línea', OCUPADO: 'Ocupado', DESCONECTADO: 'Desconectado' };

  /* ----------------------------- estado local ----------------------------- */
  const S = {
    sesion: null,         // { id_pasajero, nombre, telefono, pin }
    modo: 'registro',     // 'registro' | 'login'
    vista: null,
    driverId: null,       // ?driver_id= validado
    driverPerfil: null,   // perfil público del conductor del QR
    viaje: null,          // viaje activo que se está siguiendo
    canceloYo: false,
    timeoutMs: 30000,
    skew: 0,
    cd: null,             // cuenta regresiva { deadline, h }
    claveHistorial: ''
  };
  const R = {};
  let poller = null;

  /* ------------------------------- helpers ------------------------------- */
  function cargarRefs() {
    const mapa = {
      chipRed: 'chip-red', btnTema: 'btn-tema', btnSalir: 'btn-salir',
      cardConductor: 'card-conductor', cAvatar: 'c-avatar', cNombre: 'c-nombre', cMeta: 'c-meta', cBadge: 'c-badge', cNota: 'c-nota',
      tabRegistro: 'tab-registro', tabLogin: 'tab-login', formAcceso: 'form-acceso', campoNombre: 'campo-nombre',
      aNombre: 'a-nombre', aTelefono: 'a-telefono', aPin: 'a-pin', aPinHint: 'a-pin-hint',
      accesoError: 'acceso-error', btnAcceso: 'btn-acceso',
      saludo: 'saludo', formViaje: 'form-viaje', sOrigen: 's-origen', btnUbicacion: 'btn-ubicacion',
      sDestino: 's-destino', sTarifa: 's-tarifa', solicitudError: 'solicitud-error', btnSolicitar: 'btn-solicitar',
      secHistorial: 'sec-historial', listaHistorial: 'lista-historial',
      vBadge: 'v-badge', vRing: 'v-ring', vRingTxt: 'v-ring-txt', vTitulo: 'v-titulo', vTexto: 'v-texto',
      vConductor: 'v-conductor', vCAvatar: 'v-c-avatar', vCNombre: 'v-c-nombre', vCMeta: 'v-c-meta',
      vCEstrellas: 'v-c-estrellas', vCLlamar: 'v-c-llamar',
      vOrigen: 'v-origen', vDestino: 'v-destino', vTarifa: 'v-tarifa', btnCancelar: 'btn-cancelar',
      rTitulo: 'r-titulo', rTexto: 'r-texto', rOrigen: 'r-origen', rDestino: 'r-destino',
      rConductor: 'r-conductor', rTarifa: 'r-tarifa', btnNuevo: 'btn-nuevo'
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

  function soloDigitos(x) { return String(x == null ? '' : x).replace(/\D/g, ''); }

  function mostrarError(el, msg) {
    if (!msg) { el.hidden = true; return; }
    el.textContent = msg;
    el.hidden = false;
  }

  function ocupar(btn, activo) {
    btn.disabled = activo;
    btn.classList.toggle('is-loading', activo);
  }

  function mostrarChipRed(visible) { R.chipRed.hidden = !visible; }

  function mostrarVista(nombre) {
    S.vista = nombre;
    VISTAS.forEach((v) => { R['vista_' + v].hidden = v !== nombre; });
    R.cardConductor.hidden = !(S.driverId && (nombre === 'acceso' || nombre === 'solicitud'));
    R.btnSalir.hidden = !S.sesion;
    if (nombre !== 'viaje') document.title = TITULO_BASE;
  }

  function leerDriverId() {
    const crudo = (Core.getParam('driver_id') || '').trim();
    return /^[A-Za-z0-9_\-]{1,40}$/.test(crudo) ? crudo : null;
  }

  function avisarAceptado() {
    Core.audio.beep(880, 180, 0.3);
    setTimeout(() => Core.audio.beep(1175, 220, 0.3), 200);
    if (navigator.vibrate) navigator.vibrate([200, 100, 200]);
  }

  /* ----------------------------- conductor del QR ----------------------------- */
  function pintarConductorQR() {
    if (!S.driverId) { R.cardConductor.hidden = true; return; }
    const p = S.driverPerfil;
    setText(R.cAvatar, p ? iniciales(p.nombre) : '🚗');
    setText(R.cNombre, p ? p.nombre : 'Conductor ' + S.driverId);
    setText(R.cMeta, p ? [p.auto, p.placas].filter(Boolean).join(' · ') : '');
    if (p) {
      R.cBadge.hidden = false;
      R.cBadge.className = 'cx-badge cx-badge--' + p.estado.toLowerCase();
      setText(R.cBadge, ETIQUETA_CONDUCTOR[p.estado] || p.estado);
      if (p.estado !== 'EN_LINEA') {
        R.cNota.hidden = false;
        setText(R.cNota, 'Este conductor no está disponible por ahora: tu solicitud se enviará a todos los conductores en línea.');
      } else {
        R.cNota.hidden = true;
      }
    }
    R.cardConductor.hidden = !(S.vista === 'acceso' || S.vista === 'solicitud');
  }

  async function cargarConductorQR() {
    if (!S.driverId) return;
    pintarConductorQR();
    try {
      const r = await API.estadoConductor(S.driverId);
      S.driverPerfil = r.conductor;
      pintarConductorQR();
    } catch (err) {
      if (err && err.code === 'CONDUCTOR_NO_ENCONTRADO') {
        S.driverId = null;
        S.driverPerfil = null;
        R.cardConductor.hidden = true;
        Core.toast('El código QR no corresponde a un conductor válido. Tu viaje se enviará a todos los conductores en línea.', 'warn', 6000);
      }
      /* errores de red: se deja la tarjeta mínima; el backend valida igualmente al crear el viaje */
    }
  }

  /* ----------------------------- acceso (registro / login) ----------------------------- */
  function setModo(modo) {
    S.modo = modo;
    const registro = modo === 'registro';
    R.tabRegistro.setAttribute('aria-selected', registro ? 'true' : 'false');
    R.tabLogin.setAttribute('aria-selected', registro ? 'false' : 'true');
    R.campoNombre.hidden = !registro;
    R.aPin.setAttribute('autocomplete', registro ? 'new-password' : 'current-password');
    R.aPinHint.hidden = !registro;
    setText(R.btnAcceso, registro ? 'Crear cuenta y continuar' : 'Entrar');
    mostrarError(R.accesoError, '');
  }

  async function onAcceso(ev) {
    ev.preventDefault();
    mostrarError(R.accesoError, '');
    const nombre = R.aNombre.value.trim();
    const telefono = R.aTelefono.value.trim();
    const pin = R.aPin.value;
    const digitos = soloDigitos(telefono);

    if (S.modo === 'registro' && nombre.length < 2) { mostrarError(R.accesoError, 'Escribe tu nombre (mínimo 2 caracteres).'); return; }
    if (digitos.length < 8 || digitos.length > 15) { mostrarError(R.accesoError, 'Ingresa un teléfono válido (8 a 15 dígitos).'); return; }
    if (S.modo === 'registro' && (pin.length < 4 || pin.length > 32)) { mostrarError(R.accesoError, 'El PIN o contraseña debe tener entre 4 y 32 caracteres.'); return; }
    if (S.modo === 'login' && !pin) { mostrarError(R.accesoError, 'Ingresa tu PIN o contraseña.'); return; }

    Core.audio.desbloquear();
    ocupar(R.btnAcceso, true);
    try {
      const r = S.modo === 'registro'
        ? await API.registrarPasajero(nombre, telefono, pin)
        : await API.loginPasajero(telefono, pin);
      guardarSesion(r.pasajero, pin);
      R.aPin.value = '';
      if (S.modo === 'registro') Core.toast('¡Cuenta creada! Bienvenido, ' + r.pasajero.nombre.split(' ')[0] + '.', 'success');
      await entrar();
    } catch (err) {
      if (err && err.code === 'TELEFONO_EXISTE') setModo('login');
      mostrarError(R.accesoError, Core.mensajeError(err));
    } finally {
      ocupar(R.btnAcceso, false);
    }
  }

  function guardarSesion(pasajero, pin) {
    S.sesion = Core.Session.set(ROL, {
      id_pasajero: pasajero.id_pasajero,
      nombre: pasajero.nombre,
      telefono: pasajero.telefono,
      pin: pin
    });
    Core.Storage.set('pasajero:ultimo_tel', pasajero.telefono);
  }

  /** Muestra la pantalla correcta según el estado real del servidor (¿hay viaje activo?). */
  async function entrar() {
    setText(R.saludo, 'Hola, ' + String(S.sesion.nombre || '').split(' ')[0]);
    mostrarVista('cargando');
    try {
      await refrescar();
    } catch (err) {
      if (err && err.code === 'CREDENCIALES') {
        cerrarLocal('Tu sesión ya no es válida. Inicia sesión de nuevo.');
        return;
      }
      mostrarChipRed(true);
      if (S.vista === 'cargando') mostrarVista('solicitud');
    }
  }

  function cerrarLocal(mensaje) {
    if (poller) poller.stop();
    detenerCuenta();
    S.sesion = null;
    S.viaje = null;
    S.canceloYo = false;
    S.claveHistorial = '';
    Core.Session.clear(ROL);
    mostrarChipRed(false);
    R.listaHistorial.replaceChildren();
    R.secHistorial.hidden = true;
    R.aPin.value = '';
    const ultimo = Core.Storage.get('pasajero:ultimo_tel', '');
    if (ultimo) R.aTelefono.value = ultimo;
    setModo(ultimo ? 'login' : 'registro');
    mostrarVista('acceso');
    if (mensaje) Core.toast(mensaje, 'warn');
  }

  async function salir() {
    const aviso = S.viaje
      ? 'Tienes un viaje en proceso. Puedes volver a entrar con tu teléfono y PIN para seguirlo. ¿Cerrar sesión?'
      : '¿Cerrar sesión en este dispositivo?';
    const si = await Core.confirmar(aviso, { si: 'Salir', no: 'Cancelar' });
    if (si) cerrarLocal();
  }

  /* ----------------------------- solicitud de viaje ----------------------------- */
  async function onSolicitar(ev) {
    ev.preventDefault();
    mostrarError(R.solicitudError, '');
    const origen = R.sOrigen.value.trim();
    const destino = R.sDestino.value.trim();
    const tarifa = parseFloat(String(R.sTarifa.value).replace(',', '.'));

    if (origen.length < 3) { mostrarError(R.solicitudError, 'Indica tu origen (mínimo 3 caracteres).'); return; }
    if (destino.length < 3) { mostrarError(R.solicitudError, 'Indica tu destino (mínimo 3 caracteres).'); return; }
    if (!isFinite(tarifa) || tarifa <= 0 || tarifa > 100000) { mostrarError(R.solicitudError, 'Ingresa una tarifa válida.'); return; }

    Core.audio.desbloquear();
    ocupar(R.btnSolicitar, true);
    try {
      const s = S.sesion;
      const datos = { id_pasajero: s.id_pasajero, pin: s.pin, origen: origen, destino: destino, tarifa: tarifa };
      if (S.driverId) datos.driver_id = S.driverId; // sin driver_id => POOL_GENERAL
      const r = await API.crearViaje(datos);

      S.timeoutMs = r.timeout_directo_ms || 30000;
      if (r.server_time) S.skew = Number(r.server_time) - Date.now();
      S.viaje = null;
      S.canceloYo = false;

      if (r.modo === 'POOL' && S.driverId && r.motivo_fallback) {
        Core.toast('El conductor no está disponible: enviamos tu solicitud a todos los conductores en línea.', 'info', 5000);
      }
      seguimiento(r.viaje);
      if (!poller.isRunning()) poller.start(false);
    } catch (err) {
      if (err && err.code === 'VIAJE_ACTIVO') {
        Core.toast(Core.mensajeError(err), 'warn');
        entrar();
      } else if (err && err.code === 'CREDENCIALES') {
        cerrarLocal('Tu sesión ya no es válida. Inicia sesión de nuevo.');
      } else {
        mostrarError(R.solicitudError, Core.mensajeError(err));
      }
    } finally {
      ocupar(R.btnSolicitar, false);
    }
  }

  function usarUbicacion() {
    if (!navigator.geolocation) {
      Core.toast('Tu navegador no permite obtener la ubicación.', 'warn');
      return;
    }
    ocupar(R.btnUbicacion, true);
    navigator.geolocation.getCurrentPosition((pos) => {
      ocupar(R.btnUbicacion, false);
      R.sOrigen.value = pos.coords.latitude.toFixed(5) + ', ' + pos.coords.longitude.toFixed(5);
      Core.toast('Ubicación agregada. Puedes cambiarla o añadir una referencia.', 'success');
    }, (err) => {
      ocupar(R.btnUbicacion, false);
      Core.toast(err && err.code === 1
        ? 'Permiso de ubicación denegado. Escribe tu origen manualmente.'
        : 'No se pudo obtener tu ubicación. Escribe tu origen manualmente.', 'warn');
    }, { enableHighAccuracy: true, timeout: 10000, maximumAge: 30000 });
  }

  function pintarHistorial(historial) {
    const items = (historial || []).filter((v) => v.estado === 'FINALIZADO' || v.estado === 'CANCELADO').slice(0, 5);
    const clave = items.map((v) => v.id_viaje + ':' + v.estado).join('|');
    if (clave === S.claveHistorial) return;
    S.claveHistorial = clave;
    R.listaHistorial.replaceChildren();
    items.forEach((v) => {
      R.listaHistorial.appendChild(Core.el('li', { class: 'cx-card cx-card--flat cx-stack-sm' }, [
        Core.el('div', { class: 'cx-row cx-row--between' }, [
          Core.el('span', { class: 'cx-badge cx-badge--' + v.estado.toLowerCase(), text: v.estado === 'FINALIZADO' ? 'Finalizado' : 'Cancelado' }),
          Core.el('span', { class: 'cx-small cx-muted', text: Core.fmt.fechaHora(v.creado_en) })
        ]),
        Core.el('span', { class: 'cx-strong', text: v.origen + ' → ' + v.destino }),
        Core.el('span', { class: 'cx-small cx-muted', text: Core.fmt.moneda(v.tarifa) })
      ]));
    });
    R.secHistorial.hidden = items.length === 0;
  }

  /* ----------------------------- seguimiento del viaje ----------------------------- */
  function detenerCuenta() {
    if (S.cd) { S.cd.h.stop(); S.cd = null; }
  }

  function sincronizarCuenta(segundos) {
    const total = Math.max(1, Math.round(S.timeoutMs / 1000));
    const nuevo = Date.now() + Number(segundos) * 1000;
    if (S.cd && Math.abs(nuevo - S.cd.deadline) <= 1500) return;
    detenerCuenta();
    const cd = { deadline: nuevo, h: null };
    S.cd = cd;
    cd.h = Core.countdown(nuevo, (s) => {
      setText(R.vRingTxt, s);
      R.vRing.style.setProperty('--p', Math.max(0, Math.min(100, (s / total) * 100)).toFixed(1));
    }, () => {
      // Se agotaron los 30 s: el backend lo pasa al pool en la siguiente consulta.
      if (S.viaje && S.viaje.estado === 'PENDIENTE_DIRECTO') setText(R.vTexto, 'El conductor no respondió. Buscando con otros conductores…');
      if (poller && poller.isRunning()) poller.tick();
    });
  }

  function pintarRuta(v) {
    setText(R.vOrigen, v.origen);
    setText(R.vDestino, v.destino);
    setText(R.vTarifa, Core.fmt.moneda(v.tarifa));
  }

  function pintarConductorViaje(c) {
    if (!c) { R.vConductor.hidden = true; return; }
    R.vConductor.hidden = false;
    setText(R.vCAvatar, iniciales(c.nombre));
    setText(R.vCNombre, c.nombre);
    setText(R.vCMeta, [c.auto, c.placas].filter(Boolean).join(' · '));
    setText(R.vCEstrellas, Core.fmt.estrellas(c.calificacion));
    const tel = String(c.telefono || '').replace(/[^\d+]/g, '');
    if (tel) {
      R.vCLlamar.setAttribute('href', 'tel:' + tel);
      R.vCLlamar.hidden = false;
    } else {
      R.vCLlamar.hidden = true;
    }
  }

  function seguimiento(v) {
    const previo = S.viaje ? S.viaje.estado : null;
    S.viaje = v;
    mostrarVista('viaje');
    pintarRuta(v);

    const directo = v.estado === 'PENDIENTE_DIRECTO';
    R.vRing.hidden = !directo;
    R.btnCancelar.hidden = v.estado === 'EN_CURSO';
    R.vBadge.className = 'cx-badge cx-badge--' + v.estado.toLowerCase();
    if (!directo) detenerCuenta();
    if (poller) poller.setInterval(directo ? POLL_DIRECTO_MS : POLL_ACTIVO_MS);

    switch (v.estado) {
      case 'PENDIENTE_DIRECTO': {
        const nombre = S.driverPerfil && S.driverPerfil.id_conductor === v.id_conductor_preferido ? S.driverPerfil.nombre : 'el conductor';
        setText(R.vBadge, 'Esperando al conductor');
        setText(R.vTitulo, 'Esperando respuesta');
        setText(R.vTexto, 'Enviamos tu solicitud a ' + nombre + '. Si no responde en ' + Math.round(S.timeoutMs / 1000) +
          ' segundos, la enviaremos a otros conductores en línea.');
        pintarConductorViaje(null);
        sincronizarCuenta(v.segundos_restantes == null ? Math.round(S.timeoutMs / 1000) : v.segundos_restantes);
        document.title = '⏳ Esperando conductor';
        break;
      }
      case 'POOL_GENERAL':
        setText(R.vBadge, 'Buscando conductor');
        setText(R.vTitulo, 'Buscando conductor…');
        setText(R.vTexto, previo === 'PENDIENTE_DIRECTO'
          ? 'El conductor no respondió. Tu solicitud ya está visible para todos los conductores en línea.'
          : 'Tu solicitud está visible para los conductores en línea. Te avisaremos en cuanto alguien la acepte.');
        pintarConductorViaje(null);
        if (previo === 'PENDIENTE_DIRECTO') Core.toast('El conductor no respondió. Buscamos con otros conductores.', 'info', 4500);
        document.title = '🔎 Buscando conductor';
        break;
      case 'EN_CAMINO':
        setText(R.vBadge, 'Conductor en camino');
        setText(R.vTitulo, '¡Tu conductor va en camino!');
        setText(R.vTexto, 'Prepárate en tu punto de recogida. Puedes llamarlo si necesitas darle indicaciones.');
        pintarConductorViaje(v.conductor);
        if (previo === 'PENDIENTE_DIRECTO' || previo === 'POOL_GENERAL') {
          avisarAceptado();
          Core.toast('¡' + (v.conductor ? v.conductor.nombre : 'Un conductor') + ' aceptó tu viaje!', 'success', 5000);
        }
        document.title = '🚗 Conductor en camino';
        break;
      case 'EN_CURSO':
        setText(R.vBadge, 'Viaje en curso');
        setText(R.vTitulo, 'Viaje en curso');
        setText(R.vTexto, 'Disfruta tu trayecto. Te avisaremos al llegar.');
        pintarConductorViaje(v.conductor);
        document.title = '🛣️ Viaje en curso';
        break;
      default:
        break;
    }
  }

  function mostrarResultado(v) {
    const previo = S.viaje ? S.viaje.estado : null;
    const cancelaste = S.canceloYo;
    detenerCuenta();
    if (poller) poller.stop();
    S.viaje = null;
    S.canceloYo = false;

    if (v.estado === 'FINALIZADO') {
      setText(R.rTitulo, '✅ ¡Llegaste a tu destino!');
      setText(R.rTexto, 'Gracias por viajar con Conecta.');
    } else if (cancelaste) {
      setText(R.rTitulo, 'Viaje cancelado');
      setText(R.rTexto, 'Cancelaste tu solicitud. Puedes pedir otro viaje cuando quieras.');
    } else if (previo === 'EN_CAMINO' || previo === 'EN_CURSO') {
      setText(R.rTitulo, 'El conductor canceló el viaje');
      setText(R.rTexto, 'Lamentamos el inconveniente. Puedes pedir otro viaje ahora.');
    } else {
      setText(R.rTitulo, 'No encontramos conductor');
      setText(R.rTexto, 'Ningún conductor tomó tu solicitud a tiempo. Intenta de nuevo.');
    }
    setText(R.rOrigen, v.origen);
    setText(R.rDestino, v.destino);
    setText(R.rTarifa, Core.fmt.moneda(v.tarifa));
    setText(R.rConductor, v.conductor && v.estado === 'FINALIZADO' ? 'Conductor: ' + v.conductor.nombre : '');
    mostrarVista('resultado');
  }

  async function refrescar() {
    const s = S.sesion;
    if (!s) return null;
    const r = await API.listarViajesPasajero(s.id_pasajero, s.pin);
    if (S.sesion !== s) return null; // cerró sesión durante la petición

    mostrarChipRed(false);
    S.timeoutMs = r.timeout_directo_ms || S.timeoutMs;
    if (r.server_time) S.skew = Number(r.server_time) - Date.now();
    pintarHistorial(r.historial);

    if (r.activo) {
      seguimiento(r.activo);
      if (!poller.isRunning()) poller.start(false);
      return r;
    }
    if (poller.isRunning()) poller.stop();
    if (S.viaje) {
      const fin = (r.ultimo && r.ultimo.id_viaje === S.viaje.id_viaje)
        ? r.ultimo
        : Object.assign({}, S.viaje, { estado: 'CANCELADO' });
      mostrarResultado(fin);
    } else if (S.vista === 'cargando' || S.vista === 'acceso') {
      mostrarVista('solicitud');
    }
    return r;
  }

  function manejarErrorPoll(err, fallos) {
    if (err && err.code === 'CREDENCIALES') {
      cerrarLocal('Tu sesión ya no es válida. Inicia sesión de nuevo.');
      return;
    }
    if (fallos >= 2) mostrarChipRed(true);
  }

  async function onCancelar() {
    if (!S.viaje) return;
    const si = await Core.confirmar('¿Cancelar tu viaje?', { si: 'Cancelar viaje', no: 'Volver' });
    if (!si || !S.viaje) return;
    const s = S.sesion;
    const id = S.viaje.id_viaje;
    ocupar(R.btnCancelar, true);
    S.canceloYo = true;
    try {
      await API.cancelarViajePasajero(s.id_pasajero, s.pin, id);
      Core.toast('Viaje cancelado.', 'warn');
      await refrescar();
    } catch (err) {
      S.canceloYo = false;
      Core.toast(Core.mensajeError(err), 'error');
      if (err && (err.code === 'TRANSICION_INVALIDA' || err.code === 'VIAJE_NO_ENCONTRADO')) {
        try { await refrescar(); } catch (e2) { /* se reintentará en el siguiente ciclo */ }
      }
    } finally {
      ocupar(R.btnCancelar, false);
    }
  }

  function nuevoViaje() {
    R.sOrigen.value = '';
    R.sDestino.value = '';
    mostrarError(R.solicitudError, '');
    mostrarVista('solicitud');
    pintarConductorQR();
    if (S.driverId) cargarConductorQR(); // refresca disponibilidad del conductor del QR
  }

  /* ----------------------------- arranque ----------------------------- */
  function actualizarBotonTema() {
    const noche = Core.theme.efectivo() === 'noche';
    R.btnTema.textContent = noche ? '☀️' : '🌙';
    R.btnTema.setAttribute('aria-label', noche ? 'Cambiar a modo día' : 'Cambiar a modo noche');
  }

  function init() {
    cargarRefs();
    Core.theme.init();
    actualizarBotonTema();
    Core.registerSW();

    poller = Core.poller(refrescar, POLL_ACTIVO_MS, { onError: manejarErrorPoll });

    R.btnTema.addEventListener('click', () => { Core.theme.toggle(); actualizarBotonTema(); });
    R.btnSalir.addEventListener('click', salir);
    R.tabRegistro.addEventListener('click', () => setModo('registro'));
    R.tabLogin.addEventListener('click', () => setModo('login'));
    R.formAcceso.addEventListener('submit', onAcceso);
    R.formViaje.addEventListener('submit', onSolicitar);
    R.btnUbicacion.addEventListener('click', usarUbicacion);
    R.btnCancelar.addEventListener('click', onCancelar);
    R.btnNuevo.addEventListener('click', nuevoViaje);
    window.addEventListener('online', () => { if (poller.isRunning()) poller.tick(); });

    S.driverId = leerDriverId(); // ?driver_id= (QR de la tablet)
    cargarConductorQR();

    const ultimoTel = Core.Storage.get('pasajero:ultimo_tel', '');
    if (ultimoTel) R.aTelefono.value = ultimoTel;

    const guardada = Core.Session.get(ROL);
    if (guardada && guardada.id_pasajero && guardada.pin) {
      S.sesion = guardada;
      entrar();
    } else {
      setModo(ultimoTel ? 'login' : 'registro');
      mostrarVista('acceso');
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();

