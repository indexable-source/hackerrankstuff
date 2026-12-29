// ResQLink real-time sync client (ES2015-safe for Android 8.1 Responder, Android 13 Reporter & Desktop Web).
// Connects over WebSocket to /api/ws and transparently falls back to HTTP polling on restrictive venue Wi-Fi.
(function (root) {
  'use strict';

  function getBaseUrl() {
    if (root.RESQLINK_API_BASE) return String(root.RESQLINK_API_BASE).replace(/\/+$/, '');
    if (root.location && root.location.origin && /^https?:/i.test(root.location.origin)) {
      return root.location.origin;
    }
    return '';
  }

  function wsUrl(role, unitId) {
    var base = getBaseUrl();
    var wsBase = base.replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:');
    var q = '?role=' + encodeURIComponent(role || 'dashboard');
    if (unitId) q += '&unitId=' + encodeURIComponent(unitId);
    return wsBase + '/api/ws' + q;
  }

  function request(method, path, body) {
    var url = getBaseUrl() + path;
    var opts = {
      method: method,
      headers: { 'Accept': 'application/json' }
    };
    if (body !== undefined) {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
    return fetch(url, opts).then(function (res) {
      return res.text().then(function (txt) {
        var data = null;
        try { data = txt ? JSON.parse(txt) : null; } catch (_) { data = { raw: txt }; }
        if (!res.ok) {
          var err = new Error((data && data.error) ? data.error : ('HTTP ' + res.status));
          err.status = res.status;
          err.data = data;
          throw err;
        }
        return data;
      });
    });
  }

  function createClient(options) {
    var role = (options && options.role) || 'dashboard';
    var unitId = (options && options.unitId) || '';
    var onState = (options && options.onState) || function () {};
    var onFrame = (options && options.onFrame) || function () {};
    var onAlert = (options && options.onAlert) || function () {};
    var onStatus = (options && options.onStatus) || function () {};

    var ws = null;
    var closed = false;
    var retryMs = 800;
    var retryTimer = null;
    var pollTimer = null;
    var pingTimer = null;
    var wsConnected = false;

    function notifyStatus(mode) {
      try { onStatus(mode); } catch (_) {}
    }

    function fetchState() {
      return request('GET', '/api/state').then(function (state) {
        if (state && state.incidents) onState(state);
        return state;
      }).catch(function () { return null; });
    }

    function startPolling() {
      if (pollTimer) return;
      pollTimer = setInterval(function () {
        if (!wsConnected && !closed) fetchState();
      }, 2200);
    }

    function stopPolling() {
      if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
    }

    function connectWs() {
      if (closed) return;
      var url = wsUrl(role, unitId);
      if (!/^wss?:/i.test(url) || typeof WebSocket === 'undefined') {
        notifyStatus('polling');
        startPolling();
        fetchState();
        return;
      }
      try {
        ws = new WebSocket(url);
      } catch (_) {
        notifyStatus('polling');
        startPolling();
        return;
      }
      ws.onopen = function () {
        wsConnected = true;
        retryMs = 800;
        stopPolling();
        notifyStatus('live');
        if (pingTimer) clearInterval(pingTimer);
        pingTimer = setInterval(function () {
          if (ws && ws.readyState === 1) {
            try { ws.send(JSON.stringify({ type: 'ping' })); } catch (_) {}
          }
        }, 25000);
      };
      ws.onmessage = function (ev) {
        var msg = null;
        try { msg = JSON.parse(ev.data); } catch (_) { return; }
        if (!msg) return;
        if (msg.type === 'state' && msg.state) onState(msg.state);
        else if (msg.type === 'frame') onFrame(msg);
        else if (msg.type === 'alert') onAlert(msg);
      };
      ws.onclose = function () {
        wsConnected = false;
        if (pingTimer) { clearInterval(pingTimer); pingTimer = null; }
        if (closed) return;
        notifyStatus('reconnecting');
        startPolling();
        retryTimer = setTimeout(function () {
          retryMs = Math.min(8000, Math.round(retryMs * 1.6));
          connectWs();
        }, retryMs);
      };
      ws.onerror = function () {
        try { ws.close(); } catch (_) {}
      };
    }

    fetchState();
    connectWs();

    return {
      setUnitId: function (nextUnitId) {
        unitId = nextUnitId || '';
        if (ws && ws.readyState === 1) {
          try { ws.send(JSON.stringify({ type: 'identify', role: role, unitId: unitId })); } catch (_) {}
        }
      },
      refresh: fetchState,
      close: function () {
        closed = true;
        stopPolling();
        if (retryTimer) clearTimeout(retryTimer);
        if (pingTimer) clearInterval(pingTimer);
        if (ws) try { ws.close(); } catch (_) {}
      }
    };
  }

  var api = {
    getBaseUrl: getBaseUrl,
    createClient: createClient,
    health: function () { return request('GET', '/api/health'); },
    getState: function () { return request('GET', '/api/state'); },
    createIncident: function (payload) { return request('POST', '/api/incidents', payload); },
    sendEvent: function (incidentId, payload) {
      return request('POST', '/api/incidents/' + encodeURIComponent(incidentId) + '/event', payload);
    },
    uploadFrame: function (incidentId, dataUrl) {
      return request('POST', '/api/incidents/' + encodeURIComponent(incidentId) + '/frame', { dataUrl: dataUrl });
    },
    getFrame: function (incidentId) {
      return request('GET', '/api/incidents/' + encodeURIComponent(incidentId) + '/frame');
    },
    getCoverage: function (incidentId) {
      return request('GET', '/api/incidents/' + encodeURIComponent(incidentId) + '/coverage');
    },
    dispatch: function (payload) { return request('POST', '/api/dispatch', payload); },
    updateUnitStatus: function (unitId, payload) {
      return request('POST', '/api/units/' + encodeURIComponent(unitId) + '/status', payload);
    },
    updateUnitLocation: function (unitId, lat, lng) {
      return request('POST', '/api/units/' + encodeURIComponent(unitId) + '/location', { lat: lat, lng: lng });
    },
    simulateStep: function (unitId, payload) {
      return request('POST', '/api/units/' + encodeURIComponent(unitId) + '/simulate-step', payload);
    },
    sendMessage: function (payload) { return request('POST', '/api/messages', payload); },
    resetDemo: function (payload) { return request('POST', '/api/demo/reset', payload || {}); },
    setRehearsal: function (enabled) { return request('POST', '/api/demo/rehearsal', { enabled: Boolean(enabled) }); },
    getRoute: function (params) {
      var q = Object.keys(params).map(function (k) {
        return encodeURIComponent(k) + '=' + encodeURIComponent(params[k]);
      }).join('&');
      return request('GET', '/api/route?' + q);
    },
    getGeminiToken: function (payload) { return request('POST', '/api/gemini/token', payload || {}); },
    aiTriage: function (payload) { return request('POST', '/api/ai/triage', payload || {}); }
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.ResQSync = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this));
