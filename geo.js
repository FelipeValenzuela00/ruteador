/* Ruteador — red: geocodificación (USIG → Georef → Nominatim), caché permanente,
   catálogo de calles para corregir el dictado y distancias por calle (OSRM). */
(function (root, factory) {
  const m = factory(root.Core || (typeof require === 'function' ? require('./core.js') : null));
  if (typeof module === 'object' && module.exports) module.exports = m;
  else root.Geo = m;
})(typeof self !== 'undefined' ? self : this, function (C) {
  'use strict';
  const URL_USIG = 'https://servicios.usig.buenosaires.gob.ar/normalizar/';
  const URL_UTILES = 'https://ws.usig.buenosaires.gob.ar/datos_utiles';
  const URL_GEOREF = 'https://apis.datos.gob.ar/georef/api';
  const URL_NOMI = 'https://nominatim.openstreetmap.org';
  const URL_OSRM = 'https://router.project-osrm.org';
  const DEPTO = { VL: { provincia: '06', departamento: '06861' }, SI: { provincia: '06', departamento: '06756' }, CABA: { provincia: '02' } };
  const PARTIDO_USIG = { CABA: ['caba'], VL: ['vicente_lopez', 'vicente lopez'], SI: ['san_isidro', 'san isidro'] };
  // límites aproximados de cada zona (para descartar resultados de afuera)
  const CAJA = { CABA: [-34.706, -58.532, -34.526, -58.335], VL: [-34.565, -58.552, -34.494, -58.461], SI: [-34.528, -58.6, -34.446, -58.488] };
  const enCaja = (z, lat, lon) => { const b = CAJA[z]; return b && lat >= b[0] && lat <= b[2] && lon >= b[1] && lon <= b[3]; };

  /* ---------- almacenamiento ---------- */
  const mem = {};
  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return k in mem ? mem[k] : d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { mem[k] = v; } },
  };
  const K_CACHE = 'ruteador.cache.v1', K_CAT = 'ruteador.catalogo.v1', K_APR = 'ruteador.aprendidas.v1';
  let cache = store.get(K_CACHE, {});
  let aprendidas = store.get(K_APR, {}); // "zona|dictado" → nombre oficial confirmado
  const fallidas = {};
  const guardar = () => { store.set(K_CACHE, cache); store.set(K_APR, aprendidas); };
  const clave = (zona, calle, altura, cruce) => [zona || '*', C.nucleo(calle).join(' '), altura ?? '', cruce ? C.nucleo(cruce).join(' ') : ''].join('|');

  /* ---------- red con reintentos ---------- */
  async function pedir(url, { metodo = 'GET', cuerpo = null, intentos = 3, espera = 8000 } = {}) {
    let err;
    for (let i = 0; i < intentos; i++) {
      const ac = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const t = ac && setTimeout(() => ac.abort(), espera);
      try {
        const r = await fetch(url, { method: metodo, signal: ac && ac.signal, headers: cuerpo ? { 'Content-Type': 'application/json' } : undefined, body: cuerpo ? JSON.stringify(cuerpo) : undefined });
        if (r.status === 429 || r.status >= 500) throw new Error('HTTP ' + r.status);
        const txt = await r.text();
        try { return JSON.parse(txt); } catch { const e = new Error('respuesta no JSON'); e.final = true; throw e; }
      } catch (e) { err = e; if (e.final) break; await new Promise(res => setTimeout(res, 600 * (i + 1) ** 2)); }
      finally { t && clearTimeout(t); }
    }
    throw err;
  }
  async function enParalelo(items, n, fn) {
    const out = new Array(items.length); let i = 0;
    await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); } }));
    return out;
  }

  /* ---------- catálogo de calles (Georef, se baja una vez) ---------- */
  let catalogo = store.get(K_CAT, null);
  async function cargarCatalogo(forzar, aviso) {
    if (catalogo && catalogo.lista && catalogo.lista.length > 500 && !forzar) return catalogo.lista;
    const lista = [], vistos = new Set();
    for (const z of ['CABA', 'VL', 'SI']) {
      let inicio = 0, total = 1;
      while (inicio < total) {
        const q = new URLSearchParams({ ...DEPTO[z], max: 5000, inicio, campos: 'nombre,categoria', aplanar: 'true' });
        const r = await pedir(`${URL_GEOREF}/calles?${q}`, { espera: 20000 });
        total = Math.min(r.total || 0, 10000); inicio += r.cantidad || 5000;
        for (const c of r.calles || []) { const k = z + '|' + c.nombre; if (!vistos.has(k)) { vistos.add(k); lista.push({ nombre: c.nombre, zona: z }); } }
        if (!r.cantidad) break;
      }
      aviso && aviso(`Catálogo: ${z} listo`);
    }
    catalogo = { lista, fecha: Date.now() }; store.set(K_CAT, catalogo);
    return lista;
  }
  const catalogoListo = () => !!(catalogo && catalogo.lista && catalogo.lista.length);

  /** corrige el nombre dictado. Devuelve {nombre, cambio, score, ambigua} o null */
  function corregir(p) {
    const ap = aprendidas[(p.zona || '*') + '|' + C.norm(p.calle)];
    if (ap) return { nombre: ap, cambio: C.nucleo(ap).join(' ') !== C.nucleo(p.calle).join(' '), score: 1, aprendida: true };
    if (!catalogoListo()) return null;
    const zonas = p.zona ? [p.zona] : ['CABA', 'VL', 'SI'];
    const cands = catalogo.lista.filter(c => zonas.includes(c.zona));
    return C.corregirCalle(p.calle, cands, null);
  }

  /* ---------- proveedores ---------- */
  function zonaDePartido(s) {
    const n = C.norm(s || '');
    if (!n) return null;
    if (/caba|capital|ciudad autonoma/.test(n)) return 'CABA';
    if (/vicente lopez/.test(n)) return 'VL';
    if (/san isidro/.test(n)) return 'SI';
    return 'OTRA';
  }
  // USIG: normalizador del GCBA (CABA y partidos del AMBA), muy tolerante con el dictado
  async function usig(p, nombres) {
    if (typeof nombres === 'string') nombres = [nombres];
    for (const n of nombres) {
      let r = await usig1(p, n);
      if (!r.length) continue;
      // USIG busca por prefijo ("lavalle" trae también "Lavalleja"): quedarse con las que más se parecen
      const sc = c => Math.max(C.similitud(n, c.calleUsig || c.calleOficial), C.similitud(p.calle, c.calleUsig || c.calleOficial));
      const mejor = {}; for (const c of r) mejor[c.zona] = Math.max(mejor[c.zona] ?? 0, sc(c));
      return r.filter(c => sc(c) >= mejor[c.zona] - 0.08); // por zona: no descartar la de CABA por la de San Isidro
    }
    return [];
  }
  async function usig1(p, nombre) {
    const zonas = p.zona ? [p.zona] : ['CABA', 'VL', 'SI'];
    const res = [];
    await Promise.all(zonas.map(async z => {
      const base = p.cruce ? `${nombre} y ${p._cruce || p.cruce}` : `${nombre} ${p.altura}`;
      const dir = z === 'CABA' ? base + ', caba' : `${base}, ${C.ZONAS[z].nombre}`;
      const q = new URLSearchParams({ direccion: dir, geocodificar: 'TRUE', srid: '4326', maxOptions: '5' });
      let r; try { r = await pedir(`${URL_USIG}?${q}`, { intentos: 2 }); } catch (e) { return; }
      for (const d of (r && r.direccionesNormalizadas) || []) {
        const zz = zonaDePartido(d.nombre_partido || d.cod_partido);
        if (zz !== z || !d.coordenadas) continue;
        const lat = +d.coordenadas.y, lon = +d.coordenadas.x;
        if (!enCaja(z, lat, lon)) continue;
        if (!p.cruce && d.tipo && !/altura/.test(d.tipo)) continue;
        res.push({ lat, lon, zona: z, calleOficial: C.nombreLindo(d.nombre_calle), calleUsig: d.nombre_calle,
          cruceOficial: d.nombre_calle_cruce ? C.nombreLindo(d.nombre_calle_cruce) : null,
          altura: d.altura || p.altura || null, barrioOficial: z === 'CABA' ? null : (d.nombre_localidad || null), fuente: 'USIG' });
      }
    }));
    // mismo punto con varias localidades (calle límite): se decide después
    const out = [];
    for (const c of res) {
      const igual = out.find(o => o.lat === c.lat && o.lon === c.lon);
      if (!igual) out.push(c);
      else if (igual.barrioOficial !== c.barrioOficial) { (igual.locsPosibles = igual.locsPosibles || [igual.barrioOficial]).push(c.barrioOficial); }
    }
    for (const o of out) if (o.locsPosibles) o.barrioOficial = null;
    return out;
  }
  // Provincia: la localidad sale de USIG; si la calle es límite entre dos, manda lo que dijiste o el mapa
  async function localidadProvincia(p) {
    if (!p.barrioOficial && p.fuente !== 'USIG' && p.altura != null) {
      const r = await usig1({ ...p, cruce: null }, p.calleOficial);
      const c = r.find(c => Math.abs(c.lat - p.lat) < 0.003 && Math.abs(c.lon - p.lon) < 0.003);
      if (c) { p.barrioOficial = c.barrioOficial; p.locsPosibles = c.locsPosibles; }
    }
    if (!p.barrioOficial && p.locsPosibles && p.barrio) {
      const n = C.norm(p.barrio); const l = p.locsPosibles.find(x => C.norm(x) === n); if (l) p.barrioOficial = l;
    }
    if (!p.barrioOficial && !p.locsPosibles && p.barrio) p.barrioOficial = p.barrio;
    if (p.barrioOficial) p.cp = C.cpLocalidad(p.zona, p.barrioOficial);
  }
  async function datosUtiles(r) { // barrio y CP en CABA
    try {
      const q = new URLSearchParams(r.altura != null && !r.cruceOficial ? { calle: r.calleUsig || r.calleOficial, altura: r.altura } : { x: r.lon, y: r.lat });
      const d = await pedir(`${URL_UTILES}?${q}`, { intentos: 2 });
      if (d && d.barrio) r.barrioOficial = C.conAcentos(C.nombreLindo(d.barrio));
      const cp = d && (d.codigo_postal || '').toString().match(/\d{4}/);
      if (cp) r.cp = cp[0];
      if (d && d.codigo_postal_argentino) r.cpa = d.codigo_postal_argentino;
    } catch (e) { /* queda sin CP; se completa con Nominatim */ }
  }
  // Georef (Gobierno nacional): hasta 1000 direcciones en un solo pedido
  async function georefLote(ps) {
    if (!ps.length) return [];
    const consultas = [], idx = [];
    ps.forEach((p, i) => {
      if (p.cruce) return;
      for (const z of (p.zona ? [p.zona] : ['CABA', 'VL', 'SI'])) for (const n of new Set([p.calle, ...(p._nombres || [])].slice(0, 3))) {
        consultas.push({ direccion: `${n} ${p.altura}`, ...DEPTO[z], max: 3, aplanar: true, campos: 'completo' });
        idx.push([i, z]);
      }
    });
    const out = ps.map(() => []);
    if (!consultas.length) return out;
    const r = await pedir(`${URL_GEOREF}/direcciones`, { metodo: 'POST', cuerpo: { direcciones: consultas }, espera: 20000 });
    (r.resultados || []).forEach((res, k) => {
      const [i, z] = idx[k];
      for (const d of res.direcciones || []) {
        const lat = d.ubicacion_lat ?? (d.ubicacion && d.ubicacion.lat), lon = d.ubicacion_lon ?? (d.ubicacion && d.ubicacion.lon);
        if (lat == null || !enCaja(z, lat, lon)) continue;
        const alt = d.altura_valor ?? (d.altura && d.altura.valor);
        if (alt == null) continue;
        if (out[i].some(o => Math.abs(o.lat - lat) < 1e-5 && Math.abs(o.lon - lon) < 1e-5)) continue;
        out[i].push({ lat, lon, zona: z, calleOficial: C.nombreLindo(d.calle_nombre || (d.calle && d.calle.nombre)), altura: alt,
          barrioOficial: null, fuente: 'Georef' });
      }
    });
    return out;
  }
  // Nominatim (OpenStreetMap): último recurso, de a uno y respetando 1 pedido/seg
  let ultimoNomi = 0;
  async function nominatim(p, nombre, reverso) {
    const espera = 1100 - (Date.now() - ultimoNomi); if (espera > 0) await new Promise(r => setTimeout(r, espera));
    ultimoNomi = Date.now();
    if (reverso) {
      const q = new URLSearchParams({ format: 'jsonv2', lat: reverso.lat, lon: reverso.lon, addressdetails: 1, zoom: 18 });
      return pedir(`${URL_NOMI}/reverse?${q}`, { intentos: 1, espera: 6000 });
    }
    const res = [];
    const zs = p.zona ? [p.zona] : ['CABA', 'VL', 'SI'];
    for (const z of [zs]) {
      const b = [Math.min(...z.map(k => CAJA[k][0])), Math.min(...z.map(k => CAJA[k][1])), Math.max(...z.map(k => CAJA[k][2])), Math.max(...z.map(k => CAJA[k][3]))];
      const largo = z.length === 1 ? C.ZONAS[z[0]].largo : 'Buenos Aires';
      const q = new URLSearchParams({ format: 'jsonv2', addressdetails: 1, countrycodes: 'ar', limit: 3, bounded: 1,
        viewbox: `${b[1]},${b[2]},${b[3]},${b[0]}`,
        q: p.cruce ? `${nombre} & ${p.cruce}, ${largo}` : `${nombre} ${p.altura}, ${largo}` });
      let r; try { r = await pedir(`${URL_NOMI}/search?${q}`, { intentos: 1, espera: 6000 }); } catch { continue; }
      ultimoNomi = Date.now();
      for (const d of r || []) {
        const a = d.address || {};
        if (!p.cruce && !a.house_number) continue; // sin número exacto no sirve
        const lat = +d.lat, lon = +d.lon; const zz = z.find(k => enCaja(k, lat, lon)); if (!zz) continue;
        if (zonaDePartido(a.city || a.town || a.county || a.state_district || '') !== zz && zz !== 'CABA' && a.city) continue;
        res.push({ lat, lon, zona: zz, calleOficial: C.nombreLindo(a.road || nombre), altura: p.altura,
          barrioOficial: a.suburb || a.neighbourhood || a.city_district || a.town || null,
          cp: ((a.postcode || '').match(/\d{4}/) || [null])[0], fuente: 'OSM' });
      }
      if (res.length) break;
    }
    return res;
  }

  /* ---------- geocodificar una lista ---------- */
  /** ps: paradas del parser. Devuelve las mismas con lat/lon/calleOficial/barrioOficial/cp/estado y avisos. */
  async function geocodificar(ps, { progreso = () => {}, zonaPreferida = null } = {}) {
    const avisos = [];
    let hechos = 0; const tic = () => progreso(++hechos, ps.length);
    const pend = [];
    for (const p of ps) {
      const c = cache[clave(p.zona, p.calle, p.altura, p.cruce)];
      if (c) {
        Object.assign(p, c, { estado: 'ok', deCache: true });
        const ofi = new Set(C.nucleo(c.calleOficial || ''));
        if (C.nucleo(p.calle).some(w => !ofi.has(w))) p.corregida = { de: p.calle, a: c.calleOficial, recordada: true };
        tic(); continue;
      }
      const corr = corregir(p);
      p._nombres = corr && corr.top && corr.top.length ? corr.top.map(c => c.nombre) : corr && corr.score >= 0.72 ? [corr.nombre] : [];
      p._nombre = p._nombres[0] || p.calle;
      p._corr = corr;
      pend.push(p);
    }
    // 1) USIG en paralelo (6 a la vez)
    await enParalelo(pend, 6, async p => {
      let r = await usig(p, [...new Set([...p._nombres, p.calle])]);
      if (!r.length) { const nu = C.nucleo(p.calle); if (nu.length >= 2) { r = await usig(p, [...new Set([nu.slice(1).join(' '), nu[nu.length - 1]])]); if (r.length) p._apellido = true; } }
      p._cands = r;
      if (r.length) tic();
    });
    // 2) Georef en un solo lote para los que faltan
    const sin = pend.filter(p => !p._cands.length);
    if (sin.length) {
      try { const g = await georefLote(sin); sin.forEach((p, i) => { p._cands = g[i]; if (g[i].length) tic(); }); }
      catch (e) { avisos.push('Georef no respondió; sigo con OpenStreetMap.'); }
    }
    // 3) Nominatim de a uno para lo que todavía falta
    for (const p of pend.filter(p => !p._cands.length)) {
      const kf = clave(p.zona, p.calle, p.altura, p.cruce);
      if (fallidas[kf] > Date.now() - 6 * 3600e3) { p._cands = []; tic(); continue; } // ya falló hace poco: no insistir
      try { p._cands = await nominatim(p, p._nombre); } catch { p._cands = []; }
      if (!p._cands.length) fallidas[kf] = Date.now();
      tic();
    }

    // centro de las paradas sin ambigüedad (para decidir las que existen en dos zonas)
    const firmes = ps.filter(p => p.lat != null).concat(pend.filter(p => (p._cands || []).length && new Set(p._cands.map(c => c.zona)).size === 1).map(p => p._cands[0]));
    const centro = firmes.length ? { lat: firmes.map(c => c.lat).sort((a, b) => a - b)[firmes.length >> 1], lon: firmes.map(c => c.lon).sort((a, b) => a - b)[firmes.length >> 1] } : null;
    const dudosas = [];
    for (const p of pend) {
      let cs = p._cands || [];
      if (p.barrio && cs.length > 1) { const nb = C.norm(p.barrio); const f = cs.filter(c => C.norm(c.barrioOficial || '') === nb); if (f.length) cs = f; }
      const zonas = [...new Set(cs.map(c => c.zona))];
      if (!cs.length) {
        p.estado = 'no';
        const donde = p.zona ? C.ZONAS[p.zona].nombre : 'CABA, Vicente López ni San Isidro';
        avisos.push(`No encontré "${p.texto}" en ${donde}. No busqué afuera.`);
        continue;
      }
      let elegido = cs[0];
      if (zonas.length > 1) {
        const dz = c => C.haversine(c, centro) * (c.zona === zonaPreferida ? 0.35 : 1); // la zona preferida gana salvo que la otra quede a menos de un tercio de la distancia
        const ord = centro ? cs.slice().sort((a, b) => dz(a) - dz(b)) : cs.slice().sort((a, b) => (b.zona === zonaPreferida) - (a.zona === zonaPreferida));
        elegido = ord[0];
        p.otrasZonas = zonas.filter(z => z !== elegido.zona);
        // solo avisar si la otra opción también queda cerca del resto del recorrido
        const otra = ord.find(c => c.zona !== elegido.zona);
        if (!centro || C.haversine(otra, centro) < 2.5 * C.haversine(elegido, centro) + 2000) dudosas.push(`${p.texto} (usé ${C.ZONAS[elegido.zona].nombre}; también existe en ${p.otrasZonas.map(z => C.ZONAS[z].nombre).join(' y ')})`);
      }
      Object.assign(p, elegido, { estado: 'ok' });
      p.calleOficial = C.conAcentos(p.calleOficial, p.texto);
      p.zona = elegido.zona;
      // corrección = alguna palabra dictada no está tal cual en el nombre oficial ("Freire" → "Ramón Freire" no cuenta)
      const ofi = new Set(C.nucleo(p.calleOficial));
      if (C.nucleo(p.calle).some(w => !ofi.has(w))) {
        const sc = p._corr ? p._corr.score : 0;
        // dudosa: poco parecido, dos calles casi igual de parecidas, o encontrada solo por el apellido
        p.corregida = { de: p.calle, a: p.calleOficial, score: Math.round(sc * 100) / 100,
          dudosa: !!(p._apellido || !p._corr || sc < 0.8 || p._corr.ambigua) };
      }
      if (p.barrio && p.barrioOficial && C.norm(p.barrio) !== C.norm(p.barrioOficial) && p.zona !== 'CABA')
        avisos.push(`"${p.texto}": dijiste ${p.barrio}, pero queda en ${p.barrioOficial}.`);
    }
    if (dudosas.length) avisos.push(`Existen en más de una zona, elegí la más cercana al resto: ${dudosas.join('; ')}. Si era la otra, sacala y sumala con la zona.`);
    // barrio + CP: CABA con datos útiles; provincia por localidad; si falta, OSM inverso
    await enParalelo(pend.filter(p => p.estado === 'ok' && p.zona === 'CABA' && (!p.cp || !p.barrioOficial)), 6, datosUtiles);
    await enParalelo(pend.filter(p => p.estado === 'ok' && p.zona !== 'CABA'), 6, localidadProvincia);
    for (const p of pend.filter(p => p.estado === 'ok' && (!p.barrioOficial || (!p.cp && !p.cruceOficial && !p.cruce)))) {
      try {
        const d = await nominatim(null, null, p); const a = (d && d.address) || {};
        if (!p.barrioOficial) p.barrioOficial = p.zona === 'CABA' ? (a.suburb || a.city_district || null) : (a.suburb || a.town || a.village || a.city || null);
        if (!p.cp) p.cp = (p.zona !== 'CABA' ? C.cpLocalidad(p.zona, p.barrioOficial) : null) || ((a.postcode || '').match(/\d{4}/) || [null])[0];
      } catch { /* sin CP */ }
      if (!p.barrioOficial && p.locsPosibles) { p.barrioOficial = p.locsPosibles[0]; p.cp = C.cpLocalidad(p.zona, p.barrioOficial); }
    }
    for (const p of pend) {
      if (p.estado !== 'ok') continue;
      if (p.corregida) aprendidas[(p.zona || '*') + '|' + C.norm(p.corregida.de)] = p.calleUsig || p.calleOficial;
      const datos = { lat: p.lat, lon: p.lon, zona: p.zona, calleOficial: p.calleOficial, cruceOficial: p.cruceOficial || null,
        altura: p.altura, barrioOficial: p.barrioOficial || null, cp: p.cp || null, cpa: p.cpa || null, fuente: p.fuente, fecha: Date.now() };
      cache[clave(p.zona, p.calleOficial, p.altura, p.cruceOficial || p.cruce)] = datos;
      cache[clave(p.zona, p.calle, p.altura, p.cruce)] = datos;
      cache[clave(null, p.calle, p.altura, p.cruce)] = datos;   // para la próxima vez que no se diga la zona
      delete p._cands; delete p._corr; delete p._nombre; delete p._nombres; delete p.locsPosibles; delete p._apellido;
    }
    guardar();
    return { paradas: ps, avisos };
  }

  /* ---------- distancias por calle ---------- */
  async function matriz(pts) {
    const coords = pts.map(p => `${p.lon.toFixed(6)},${p.lat.toFixed(6)}`).join(';');
    try {
      const r = await pedir(`${URL_OSRM}/table/v1/driving/${coords}?annotations=duration,distance`, { espera: 20000 });
      if (r.code !== 'Ok' || !r.distances) throw new Error(r.message || r.code);
      // celdas vacías (punto sin ruta) → aproximación
      const ap = C.matrizAprox(pts);
      const D = r.distances.map((f, i) => f.map((v, j) => (v == null ? ap.D[i][j] * 1.5 : v)));
      const T = r.durations.map((f, i) => f.map((v, j) => (v == null ? ap.T[i][j] * 1.5 : v)));
      return { D, T, aprox: false };
    } catch (e) {
      return C.matrizAprox(pts);
    }
  }
  async function trazado(pts) {
    try {
      const coords = pts.map(p => `${p.lon.toFixed(6)},${p.lat.toFixed(6)}`).join(';');
      const r = await pedir(`${URL_OSRM}/route/v1/driving/${coords}?overview=full&geometries=geojson`, { espera: 20000, intentos: 2 });
      if (r.code === 'Ok') return { linea: r.routes[0].geometry.coordinates.map(([x, y]) => [y, x]), km: r.routes[0].distance / 1000, min: r.routes[0].duration / 60 };
    } catch { }
    return { linea: pts.map(p => [p.lat, p.lon]), km: null, min: null };
  }

  /* ---------- caché: exportar / importar ---------- */
  const exportar = () => JSON.stringify({ version: 1, cache, aprendidas }, null, 0);
  function importar(txt) {
    const d = JSON.parse(txt);
    Object.assign(cache, d.cache || {}); Object.assign(aprendidas, d.aprendidas || {}); guardar();
    return Object.keys(d.cache || {}).length;
  }
  const tamCache = () => new Set(Object.values(cache).map(v => `${v.lat},${v.lon}`)).size;
  function editarCP(p, cp) {
    for (const k of Object.keys(cache)) { const v = cache[k]; if (v.lat === p.lat && v.lon === p.lon) v.cp = cp; }
    guardar();
  }
  function borrarCache() { cache = {}; aprendidas = {}; guardar(); }
  /** Olvida lo aprendido para un nombre dictado (la corrección y las búsquedas guardadas con ese nombre). */
  function olvidar(dictado) {
    const n = C.norm(dictado), nu = C.nucleo(dictado).join(' '); let k = 0;
    for (const a of Object.keys(aprendidas)) if (a.split('|')[1] === n) { delete aprendidas[a]; k++; }
    for (const c of Object.keys(cache)) {
      const v = cache[c], [, calle] = c.split('|');
      if (calle === nu && C.nucleo(v.calleOficial || '').join(' ') !== nu) { delete cache[c]; k++; }
    }
    guardar(); return k;
  }
  /** Direcciones ya conocidas (una por punto), para comparar alturas dictadas. */
  function historial() {
    const vistos = new Set(), out = [];
    for (const v of Object.values(cache)) {
      if (v.altura == null || !v.calleOficial) continue;
      const k = v.lat + ',' + v.lon; if (vistos.has(k)) continue; vistos.add(k);
      out.push({ calle: v.calleOficial, altura: v.altura, zona: v.zona, barrio: v.barrioOficial });
    }
    return out;
  }
  const listaAprendidas = () => Object.entries(aprendidas).map(([k, v]) => ({ clave: k, dictado: k.split('|')[1], zona: k.split('|')[0], oficial: C.nombreLindo(v) }));

  return { geocodificar, matriz, trazado, cargarCatalogo, catalogoListo, corregir, exportar, importar, tamCache, editarCP, borrarCache, olvidar, listaAprendidas, historial,
    _int: { usig, georefLote, nominatim, datosUtiles, clave, enCaja, zonaDePartido } };
});
