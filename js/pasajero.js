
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
  var modoAcceso = 'registro';
  var viajeActual = null;
  var ultimoViajeMostrado = null;
  var cuentaRegresiva = null;
  var viajeVistoActivo = false;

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

  var VISTAS = ['vista-cargando', 'vista-acceso', 'vista-solicitud', 'vista-viaje', 'vista-resultado'];

  function mostrarVista(id) {
    VISTAS.forEach(function (v) {
      var el = $('#' + v);
      if (el) el.hidden = (v !== id);
    });
  }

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
      $('#card-conductor').hidden = true;
    });
  }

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

  function detenerCountdown() {
    if (cuentaRegresiva) {
      cuentaRegresiva.stop();
      cuentaRegresiva = null;
    }
  }

  function renderViajeActivo(v, timeoutMs) {
    viajeActual = v;
    mostrarVista('vista-viaje');

    $('#v-origen').textContent = v.origen;
    $('#v-destino').textContent = v.destino;
    $('#v-tarifa').textContent = Core.fmt.moneda(v.tarifa);

    var badge = $('#v-badge');
    var ring = $('#v-ring');
    var titulo = $('#v-titulo');
    var texto = $('#v-texto');
    var cardCond = $('#v-conductor');
    var btnCancelar = $('#btn-cancelar');

    badge.className = 'cx-badge cx-badge--' + String(v.estado || '').toLowerCase();

    if (v.estado === 'PENDIENTE_DIRECTO') {
      badge.textContent = 'Esperando respuesta';
      titulo.textContent = 'Esperando a tu conductor…';
      texto.textContent = 'Si no responde en 30 segundos, tu solicitud pasará automáticamente a todos los conductores.';
      cardCond.hidden = true;
      btnCancelar.hidden = false;

      ring.hidden = false;
      var totalSeg = Math.max(1, Math.round((timeoutMs || 30000) / 1000));
      var segRest = v.segundos_restantes != null ? v.segundos_restantes : totalSeg;
      var deadline = Date.now() + segRest * 1000;

      detenerCountdown();
      cuentaRegresiva = Core.countdown(deadline, function (seg) {
        $('#v-ring-txt').textContent = String(seg);
        ring.style.setProperty('--p', Math.max(0, Math.min(100, (seg / totalSeg) * 100)) + '%');
      }, function () {
        poller.tick();
      });
    } else {
      detenerCountdown();
      ring.hidden = true;

      if (v.estado === 'POOL_GENERAL') {
        badge.textContent = 'Buscando conductor';
        titulo.textContent = 'Buscando conductor disponible…';
        texto.textContent = 'Tu solicitud es visible para todos los conductores en línea.';
        cardCond.hidden = true;
        btnCancelar.hidden = false;
      } else if (v.estado === 'EN_CAMINO') {
        badge.textContent = 'Conductor en camino';
        titulo.textContent = '¡Tu conductor va en camino!';
        texto.textContent = 'Prepárate en el punto de origen.';
        btnCancelar.hidden = false;
        mostrarConductorAsignado(v.conductor);
      } else if (v.estado === 'EN_CURSO') {
        badge.textContent = 'Viaje en curso';
        titulo.textContent = 'Viaje en curso';
        texto.textContent = 'Disfruta tu trayecto hacia el destino.';
        btnCancelar.hidden = true;
        mostrarConductorAsignado(v.conductor);
      }
    }
  }

  function mostrarConductorAsignado(c) {
    var cardCond = $('#v-conductor');
    if (!c) {
      cardCond.hidden = true;
      return;
    }
    cardCond.hidden = false;
    $('#v-c-avatar').textContent = (c.nombre || 'C').charAt(0).toUpperCase();
    $('#v-c-nombre').textContent = c.nombre || 'Conductor';
    $('#v-c-meta').textContent = [c.auto, c.placas].filter(Boolean).join(' · ');
    $('#v-c-estrellas').textContent = Core.fmt.estrellas(c.calificacion);

    var btnLlamar = $('#v-c-llamar');
    if (c.telefono) {
      btnLlamar.hidden = false;
      btnLlamar.href = 'tel:' + String(c.telefono).replace(/\s+/g, '');
    } else {
      btnLlamar.hidden = true;
    }
  }

  $('#btn-cancelar').addEventListener('click', function () {
    if (!viajeActual) return;
    var ses = Core.Session.get('pasajero');
    if (!ses) return;

    Core.confirmar('¿Seguro que deseas cancelar este viaje?', { si: 'Sí, cancelar', no: 'Volver' }).then(function (ok) {
      if (!ok) return;
      var btn = $('#btn-cancelar');
      btn.disabled = true;
      API.cancelarViajePasajero(ses.id_pasajero, ses.pin, viajeActual.id_viaje).then(function (data) {
        detenerCountdown();
        viajeActual = null;
        viajeVistoActivo = false;
        Core.toast('Viaje cancelado.', 'info');
        mostrarResultado(data.viaje);
        poller.setInterval(12000);
      }).catch(function (err) {
        Core.toast(Core.mensajeError(err), 'error');
      }).then(function () {
        btn.disabled = false;
      });
    });
  });

  function mostrarResultado(v) {
    ultimoViajeMostrado = v.id_viaje;
    mostrarVista('vista-resultado');
    var terminado = v.estado === 'FINALIZADO';
    $('#r-titulo').textContent = terminado ? '¡Viaje finalizado!' : 'Viaje cancelado';
    $('#r-texto').textContent = terminado
      ? 'Gracias por viajar con Conecta.'
      : 'La solicitud fue cancelada.';
    $('#r-origen').textContent = v.origen;
    $('#r-destino').textContent = v.destino;
    $('#r-tarifa').textContent = Core.fmt.moneda(v.tarifa);
    $('#r-conductor').textContent = v.conductor ? ('Conductor: ' + v.conductor.nombre) : 'Sin conductor asignado';
  }

  $('#btn-nuevo').addEventListener('click', function () {
    mostrarVista('vista-solicitud');
    poller.tick();
  });

  function renderHistorial(lista) {
    var sec = $('#sec-historial');
    var ul = $('#lista-historial');
    var cerrados = (lista || []).filter(function (v) {
      return v.estado === 'FINALIZADO' || v.estado === 'CANCELADO';
    });
    if (!cerrados.length) {
      sec.hidden = true;
      return;
    }
    sec.hidden = false;
    ul.innerHTML = '';
    cerrados.slice(0, 5).forEach(function (v) {
      var li = Core.el('li', { class: 'cx-card cx-card--soft cx-stack-sm' }, [
        Core.el('div', { class: 'cx-row cx-row--between' }, [
          Core.el('span', { class: 'cx-small cx-muted', text: Core.fmt.fechaHora(v.creado_en) }),
          Core.el('span', { class: 'cx-strong', text: Core.fmt.moneda(v.tarifa) })
        ]),
        Core.el('div', { class: 'cx-small', text: v.origen + ' → ' + v.destino }),
        Core.el('div', { class: 'cx-small cx-muted', text: v.estado === 'FINALIZADO' ? 'Finalizado' : 'Cancelado' })
      ]);
      ul.appendChild(li);
    });
  }

  var poller = Core.poller(function () {
    var ses = Core.Session.get('pasajero');
    if (!ses) return;
    return API.listarViajesPasajero(ses.id_pasajero, ses.pin).then(function (data) {
      if (data.activo) {
        viajeVistoActivo = true;
        poller.setInterval(5000);
        renderViajeActivo(data.activo, data.timeout_directo_ms || 30000);
      } else {
        detenerCountdown();
        var recienCerrado = viajeVistoActivo && data.ultimo && data.ultimo.id_viaje !== ultimoViajeMostrado;
        viajeActual = null;
        viajeVistoActivo = false;
        poller.setInterval(12000);

        if (recienCerrado) {
          mostrarResultado(data.ultimo);
        } else if ($('#vista-resultado').hidden) {
          mostrarVista('vista-solicitud');
        }
        renderHistorial(data.historial);
      }
    });
  }, 6000);

  function iniciarSesionActiva() {
    var ses = Core.Session.get('pasajero');
    if (!ses) {
      $('#btn-salir').hidden = true;
      mostrarVista('vista-acceso');
      return;
    }
    $('#btn-salir').hidden = false;
    $('#saludo').textContent = 'Hola, ' + ses.nombre;
    mostrarVista('vista-cargando');
    poller.start(true);
  }

  cargarConductorQR();
  iniciarSesionActiva();
})(window);
