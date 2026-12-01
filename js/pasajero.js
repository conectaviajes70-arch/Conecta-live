/**
 * Conecta – Lógica de la interfaz del Pasajero
 * Conecta con pasajero/index.html, js/core.js y js/api.js
 */
(function (global) {
  'use strict';

  var Core = global.ConectaCore;
  var API = global.ConectaAPI;
  var $ = Core.$;

  var driverId = Core.getParam('driver_id') || '';
  var modoAcceso = 'registro'; // 'registro' | 'login'
  var viajeActual = null;
  var ultimoViajeMostrado = null;
  var cuentaRegresiva = null;
  var viajeVistoActivo = false;

  /* ======================================================================
   *  INICIALIZACIÓN Y TEMA / RED
   * ==================================================================== */
  Core.theme.init();
  Core.registerSW();

  function actualizarIconoTema() {
    var btn = $('#btn-tema');
    if (btn) btn.textContent = Core.theme.efectivo() === 'noche' ? '☀️' : '🌙';
  }
  actualizarIconoTema();

  $('#btn-tema').addEventListener('click', function () {
    Core.theme.toggle();
    actualizarIconoTema();
  });

  function actualizarChipRed() {
    var chip = $('#chip-red');
    if (!chip) return;
    if (global.navigator.onLine) {
      chip.hidden = true;
    } else {
      chip.hidden = false;
      chip.setAttribute('data-state', 'error');
      chip.textContent = 'Sin conexión';
    }
  }
  global.addEventListener('online', actualizarChipRed);
  global.addEventListener('offline', actualizarChipRed);
  actualizarChipRed();

  /* ======================================================================
   *  NAVEGACIÓN ENTRE VISTAS
   * ==================================================================== */
  var VISTAS = ['vista-cargando', 'vista-acceso', 'vista-solicitud', 'vista-viaje', 'vista-resultado'];

  function mostrarVista(id) {
    VISTAS.forEach(function (v) {
      var el = $('#' + v);
      if (el) el.hidden = (v !== id);
    });
  }

  /* ======================================================================
   *  TARJETA DEL CONDUCTOR DEL QR (?driver_id=)
   * ==================================================================== */
  function cargarConductorQR() {
    if (!driverId) return;
    API.estadoConductor(driverId).then(function (data) {
      var c = data && data.conductor;
      if (!c) return;
      var card = $('#card-conductor');
      card.hidden = false;
      $('#c-avatar').textContent = (c.nombre || 'C').charAt(0).toUpperCase();
      $('#c-nombre').textContent = c.nombre || 'Conductor';
      $('#c-meta').textContent = [c.auto, c.placas, Core.fmt.estrellas(c.calificacion)].filter(Boolean).join(' · ');

      var badge = $('#c-badge');
      var nota = $('#c-nota');
      badge.hidden = false;
      if (c.estado === 'EN_LINEA') {
        badge.className = 'cx-badge cx-badge--en_linea';
        badge.textContent = 'Disponible';
        nota.hidden = false;
        nota.textContent = 'Tu solicitud irá directo a este conductor (tiene 30 s para aceptar).';
      } else {
        badge.className = 'cx-badge cx-badge--ocupado';
        badge.textContent = c.estado === 'OCUPADO' ? 'Ocupado' : 'No disponible';
        nota.hidden = false;
        nota.textContent = 'Este conductor no está disponible ahora; tu viaje se enviará a otros conductores cercanos.';
      }
    }).catch(function () {
      // Si el ID del QR no existe, se oculta sin bloquear el flujo
      $('#card-conductor').hidden = true;
    });
  }

  /* ======================================================================
   *  ACCESO: REGISTRO RÁPIDO / LOGIN
   * ==================================================================== */
  function cambiarTabAcceso(modo) {
    modoAcceso = modo;
    var esReg = modo === 'registro';
    $('#tab-registro').setAttribute('aria-selected', esReg ? 'true' : 'false');
    $('#tab-login').setAttribute('aria-selected', esReg ? 'false' : 'true');
    $('#campo-nombre').hidden = !esReg;
    $('#a-pin').setAttribute('autocomplete', esReg ? 'new-password' : 'current-password');
    $('#a-pin-hint').hidden = !esReg;
    $('#btn-acceso').textContent = esReg ? 'Crear cuenta y continuar' : 'Entrar';
    $('#acceso-error').hidden = true;
  }

  $('#tab-registro').addEventListener('click', function () { cambiarTabAcceso('registro'); });
  $('#tab-login').addEventListener('click', function () { cambiarTabAcceso('login'); });

  $('#form-acceso').addEventListener('submit', function (e) {
    e.preventDefault();
    var errEl = $('#acceso-error');
    var btn = $('#btn-acceso');
    errEl.hidden = true;

    var nombre = ($('#a-nombre').value || '').trim();
    var telefono = ($('#a-telefono').value || '').trim();
    var pin = $('#a-pin').value || '';

    if (modoAcceso === 'registro' && nombre.length < 2) {
      errEl.textContent = 'Escribe tu nombre (mínimo 2 caracteres).';
      errEl.hidden = false;
      return;
    }
    if (telefono.replace(/\D/g, '').length < 8) {
      errEl.textContent = 'Ingresa un teléfono válido de al menos 8 dígitos.';
      errEl.hidden = false;
      return;
    }
    if (pin.length < 4) {
      errEl.textContent = 'El PIN debe tener al menos 4 caracteres.';
      errEl.hidden = false;
      return;
    }

    btn.disabled = true;
    var prom = modoAcceso === 'registro'
      ? API.registrarPasajero(nombre, telefono, pin)
      : API.loginPasajero(telefono, pin);

    prom.then(function (data) {
      var pas = data.pasajero;
      Core.Session.set('pasajero', {
        id_pasajero: pas.id_pasajero,
        nombre: pas.nombre,
        telefono: pas.telefono,
        pin: pin
      });
      Core.toast('¡Bienvenido, ' + pas.nombre + '!', 'success');
      iniciarSesionActiva();
    }).catch(function (err) {
      errEl.textContent = Core.mensajeError(err);
      errEl.hidden = false;
    }).then(function () {
      btn.disabled = false;
    });
  });

  $('#btn-salir').addEventListener('click', function () {
    if (viajeActual) {
      Core.toast('Cancela tu viaje activo antes de cerrar sesión.', 'warn');
      return;
    }
    Core.confirmar('¿Cerrar sesión en este dispositivo?', { si: 'Salir', no: 'Cancelar' }).then(function (ok) {
      if (!ok) return;
      poller.stop();
      detenerCountdown();
      Core.Session.clear('pasajero');
      $('#btn-salir').hidden = true;
      mostrarVista('vista-acceso');
    });
  });

  /* ======================================================================
   *  GEOLOCALIZACIÓN PARA ORIGEN
   * ==================================================================== */
  $('#btn-ubicacion').addEventListener('click', function () {
    var btn = $('#btn-ubicacion');
    if (!global.navigator.geolocation) {
      Core.toast('Tu navegador no soporta ubicación automática.', 'warn');
      return;
    }
    btn.disabled = true;
    btn.textContent = '📍 Obteniendo ubicación…';
    global.navigator.geolocation.getCurrentPosition(function (pos) {
      var lat = pos.coords.latitude.toFixed(5);
      var lng = pos.coords.longitude.toFixed(5);
      var input = $('#s-origen');
      if (!input.value.trim()) {
        input.value = 'Mi ubicación (' + lat + ', ' + lng + ')';
      } else {
        input.value = input.value.trim() + ' [' + lat + ', ' + lng + ']';
      }
      Core.toast('Ubicación agregada al origen.', 'success');
      btn.disabled = false;
      btn.textContent = '📍 Usar mi ubicación';
    }, function () {
      Core.toast('No se pudo obtener tu ubicación. Escríbela manualmente.', 'error');
      btn.disabled = false;
      btn.textContent = '📍 Usar mi ubicación';
    }, { enableHighAccuracy: true, timeout: 10000 });
  });

  /* ======================================================================
   *  CREAR SOLICITUD DE VIAJE
   * ==================================================================== */
  $('#form-viaje').addEventListener('submit', function (e) {
    e.preventDefault();
    var ses = Core.Session.get('pasajero');
    if (!ses) return;

    var errEl = $('#solicitud-error');
    var btn = $('#btn-solicitar');
    errEl.hidden = true;

    var origen = ($('#s-origen').value || '').trim();
    var destino = ($('#s-destino').value || '').trim();
    var tarifa = Number($('#s-tarifa').value);

    if (origen.length < 3) {
      errEl.textContent = 'Escribe un origen válido.';
      errEl.hidden = false;
      return;
    }
    if (destino.length < 3) {
      errEl.textContent = 'Escribe un destino válido.';
      errEl.hidden = false;
      return;
    }
    if (!isFinite(tarifa) || tarifa <= 0) {
      errEl.textContent = 'Ingresa una tarifa mayor a 0.';
      errEl.hidden = false;
      return;
    }

    btn.disabled = true;
    btn.textContent = 'Solicitando…';

    var payload = {
      id_pasajero: ses.id_pasajero,
      pin: ses.pin,
      origen: origen,
      destino: destino,
      tarifa: tarifa
    };
    if (driverId) payload.driver_id = driverId;

    API.crearViaje(payload).then(function (data) {
      if (data.motivo_fallback === 'CONDUCTOR_NO_DISPONIBLE') {
        Core.toast('El conductor no estaba disponible; se envió a todos los conductores.', 'warn', 4500);
      } else if (data.modo === 'DIRECTO') {
        Core.toast('Solicitud enviada directo a tu conductor.', 'success');
      } else {
        Core.toast('Solicitud enviada a conductores cercanos.', 'success');
      }
      $('#form-viaje').reset();
      viajeVistoActivo = true;
      renderViajeActivo(data.viaje, data.timeout_directo_ms || 30000);
      poller.setInterval(5000);
      poller.tick();
    }).catch(function (err) {
      errEl.textContent = Core.mensajeError(err);
      errEl.hidden = false;
    }).then(function () {
      btn.disabled = false;
      btn.textContent = 'Solicitar viaje';
    });
  });

  /* ======================================================================
   *  SEGUIMIENTO DEL VIAJE ACTIVO Y COUNTDOWN
   * ==================================================================== */
  function detenerCountdown() {
