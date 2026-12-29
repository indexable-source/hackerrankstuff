// Shared street map: OpenFreeMap vector tiles in Leaflet. No API key. Needs leaflet, maplibre-gl and leaflet-maplibre-gl.
(function (root) {
  'use strict';
  var STYLE = 'https://tiles.openfreemap.org/styles/liberty';

  // Adds the street map to a Leaflet map. onError runs once when the map cannot load.
  function addBasemap(map, onError) {
    var failed = false;
    function fail(msg) {
      if (failed) return;
      failed = true;
      if (typeof onError === 'function') onError(msg);
    }
    try {
      var layer = root.L.maplibreGL({
        style: STYLE,
        attribution: '<a href="https://openfreemap.org">OpenFreeMap</a> &copy; <a href="https://www.openmaptiles.org/">OpenMapTiles</a> &copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
      }).addTo(map);
      var gl = layer.getMaplibreMap();
      gl.on('error', function (e) {
        if (!gl.isStyleLoaded()) fail((e && e.error && e.error.message) || 'Map did not load');
      });
      return layer;
    } catch (err) {
      fail(err && err.message);
      return null;
    }
  }

  root.ResQMap = { addBasemap: addBasemap };
})(window);
