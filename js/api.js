
/**
 * Conecta – Cliente HTTP para Google Apps Script
 * ---------------------------------------------------------------------------
 * - POST con Content-Type "text/plain;charset=utf-8" (petición "simple": evita
 *   el preflight OPTIONS, que Apps Script no soporta).
 * - GET solo para lecturas públicas; los parámetros van en la query string.
 * - Todas las respuestas del backend son {ok, data} | {ok:false, code, error}.
 * - Expone  window.ConectaAPI  (cargar después de core.js, antes de los JS de rol).
 */
(function (global) {
  'use strict';

  /* ======================= CONFIGURACIÓN ======================= */
  // Pega aquí la URL de tu implementación web de Apps Script (termina en /exec).
  // También puede definirse sin editar este archivo con:
  //   window.CONECTA_API_URL = '...'   (antes de cargar api.js)
  //   ConectaAPI.setApiUrl('...')      (se guarda en localStorage)
  var API_URL = 'https://script.google.com/macros/s/AKfycbw2gItVX7CDZSUeHQpMIJpXlb0gM_FoB7ADXIN8pz4l6u4Ye3ktze2Mqr3L-lyc5Ibx/exec';
  var TIMEOUT_MS = 20000;
  var STORAGE_KEY = 'conecta:api_url';
  /* ============================================================= */

  function ConectaApiError(code, message, extra) {
    var err = new Error(message || 'Error desconocido');
    err.name = 'ConectaApiError';
    err.code = code || 'ERROR';
    err.extra = extra || null;
    return err;
  }

  function getApiUrl() {
    var override = global.CONECTA_API_URL;
    if (!override) {
      try { override = global.localStorage.getItem(STORAGE_KEY); } catch (e) { override = null; }
    }
    return override || API_URL;
  }

  function setApiUrl(url) {
    try {
      if (url) global.localStorage.setItem(STORAGE_KEY, url);
      else global.localStorage.removeItem(STORAGE_KEY);
    } catch (e) { /* almacenamiento no disponible */ }
  }

  function esperar(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  /** fetch con timeout. */
  function fetchConTimeout(url, options) {
    var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timer = ctrl ? setTimeout(function () { ctrl.abort(); }, TIMEOUT_MS) : null;
    if (ctrl) options.signal = ctrl.signal;
    return fetch(url, options).then(
      function (res) { if (timer) clearTimeout(timer); return res; },
      function (err) { if (timer) clearTimeout(timer); throw err; }
    );
  }

  /**
   * Petición genérica.
   * @param {'GET'|'POST'} metodo
   * @param {string} action  acción del backend
   * @param {Object} [payload]
   * @param {{retries?: number}} [opts]  reintentos solo ante fallos de red/timeout
   * @returns {Promise<Object>} contenido de "data"
   */
  function request(metodo, action, payload, opts) {
    var base = getApiUrl();
    if (!base || base.indexOf('TU_DEPLOYMENT_ID') >= 0) {
      return Promise.reject(ConectaApiError('API_NO_CONFIGURADA',
        'Falta configurar API_URL en js/api.js con la URL de tu Apps Script (/exec).'));
    }
    var retries = (opts && typeof opts.retries === 'number') ? opts.retries : (metodo === 'GET' ? 2 : 0);
    payload = payload || {};

    function intento(restantes) {
      var url = base;
      var init = { method: metodo, redirect: 'follow', cache: 'no-store', credentials: 'omit' };

      if (metodo === 'GET') {
        var qs = new URLSearchParams();
        qs.set('action', action);
        Object.keys(payload).forEach(function (k) {
          if (payload[k] !== undefined && payload[k] !== null) qs.set(k, String(payload[k]));
        });
        qs.set('_t', String(Date.now()));
        url += (url.indexOf('?') >= 0 ? '&' : '?') + qs.toString();
      } else {
        init.headers = { 'Content-Type': 'text/plain;charset=utf-8' };
        init.body = JSON.stringify(Object.assign({}, payload, { action: action }));
      }

      return fetchConTimeout(url, init).then(function (res) {
        return res.text().then(function (texto) {
          var json;
          try { json = JSON.parse(texto); } catch (e) {
            throw ConectaApiError('RESPUESTA_INVALIDA',
              'El servidor devolvió una respuesta inesperada (revisa la implementación del Apps Script y su acceso "Cualquier usuario").',
              { status: res.status });
          }
          if (!json || json.ok !== true) {
            throw ConectaApiError((json && json.code) || 'ERROR_API', (json && json.error) || 'Error del servidor.');
          }
          return json.data;
        });
      }).catch(function (err) {
        if (err && err.name === 'ConectaApiError') throw err;
        var abortado = err && err.name === 'AbortError';
        if (restantes > 0) {
          return esperar(600).then(function () { return intento(restantes - 1); });
        }
        throw ConectaApiError(abortado ? 'TIMEOUT' : 'SIN_CONEXION',
          abortado ? 'El servidor tardó demasiado en responder.' : 'Sin conexión con el servidor.');
      });
    }

    return intento(retries);
  }

  function get(action, params, opts) { return request('GET', action, params, opts); }
  function post(action, payload, opts) { return request('POST', action, payload, opts); }

  /* ------------------------ Métodos de negocio ------------------------ */

  var ConectaAPI = {
    ConectaApiError: ConectaApiError,
    getApiUrl: getApiUrl,
    setApiUrl: setApiUrl,
    get: get,
    post: post,

    ping: function () { return get('ping'); },

    // ---- Conductor ----
    loginConductor: function (identificador, pin) {
      return post('login_conductor', { identificador: identificador, pin: pin });
    },
    cambiarEstadoConductor: function (idConductor, pin, estado) {
      return post('cambiar_estado_conductor', { id_conductor: idConductor, pin: pin, estado: estado });
    },
    /** Consulta del conductor (alertas directas, pool y viaje activo). También actúa como latido. */
    listarViajesConductor: function (idConductor, pin) {
      return post('listar_viajes', { rol: 'conductor', id_conductor: idConductor, pin: pin }, { retries: 1 });
    },
    aceptarViaje: function (idConductor, pin, idViaje) {
      return post('actualizar_viaje', { id_conductor: idConductor, pin: pin, id_viaje: idViaje, accion: 'ACEPTAR' });
    },
    rechazarViaje: function (idConductor, pin, idViaje) {
      return post('actualizar_viaje', { id_conductor: idConductor, pin: pin, id_viaje: idViaje, accion: 'RECHAZAR' });
    },
    tomarViaje: function (idConductor, pin, idViaje) {
      return post('actualizar_viaje', { id_conductor: idConductor, pin: pin, id_viaje: idViaje, accion: 'TOMAR' });
    },
    /** estado: 'EN_CURSO' | 'FINALIZADO' | 'CANCELADO' */
    cambiarEstadoViaje: function (idConductor, pin, idViaje, estado) {
      return post('actualizar_viaje', { id_conductor: idConductor, pin: pin, id_viaje: idViaje, accion: estado });
    },

    // ---- Tablet ----
    vincularTablet: function (codigoOId) {
      return post('vincular_tablet', { codigo: codigoOId });
    },
    /** Polling de la tablet: perfil público + estado efectivo del conductor. */
    estadoConductor: function (idConductor) {
      return get('estado_conductor', { id_conductor: idConductor });
    },

    // ---- Pasajero ----
    registrarPasajero: function (nombre, telefono, pin) {
      return post('registro_pasajero', { nombre: nombre, telefono: telefono, pin: pin });
    },
    loginPasajero: function (telefono, pin) {
      return post('login_pasajero', { telefono: telefono, pin: pin });
    },
    /** datos: {id_pasajero, pin, origen, destino, tarifa, driver_id?} */
    crearViaje: function (datos) {
      return post('crear_viaje', datos);
    },
    listarViajesPasajero: function (idPasajero, pin) {
      return post('listar_viajes', { rol: 'pasajero', id_pasajero: idPasajero, pin: pin }, { retries: 1 });
    },
    cancelarViajePasajero: function (idPasajero, pin, idViaje) {
      return post('actualizar_viaje', { id_pasajero: idPasajero, pin: pin, id_viaje: idViaje, accion: 'CANCELADO' });
    }
  };

  global.ConectaAPI = ConectaAPI;
})(window);
