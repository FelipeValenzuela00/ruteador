/* Ruteador — interfaz */
{
  const C = window.Core, G = window.Geo;
  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const K_CFG = 'ruteador.config.v1', K_DIA = 'ruteador.dia.v1';
  const leer = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
  const escribir = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { } };

  const cfg = Object.assign({ origen: '', llegada: '', min: 12, tanda: 9, crit: 'distancia', zona: '' }, leer(K_CFG, {}));
  // estado del día: sobrevive a recargar la página
  let dia = leer(K_DIA, null) || { paradas: [], horarios: [], orden: [], horas: {}, tandaAct: 0, origen: null, llegada: null, avisos: [], aprox: false, desdeUbicacion: false };
  let ocupado = false;

  /* ---------- ajustes ---------- */
  const campos = { cfgOrigen: 'origen', cfgLlegada: 'llegada', cfgMin: 'min', cfgTanda: 'tanda', cfgCrit: 'crit', zona: 'zona' };
  for (const [id, k] of Object.entries(campos)) {
    $(id).value = cfg[k];
    $(id).addEventListener('change', () => { cfg[k] = $(id).type === 'number' ? Math.max(+$(id).min || 0, Math.min(+$(id).max || 99, +$(id).value || 0)) : $(id).value; $(id).value = cfg[k]; escribir(K_CFG, cfg); });
  }
  const ahora = () => { const d = new Date(); return d.getHours() * 60 + d.getMinutes(); };
  const minDeInput = v => { const m = /^(\d{1,2}):(\d{2})/.exec(v || ''); return m ? +m[1] * 60 + +m[2] : null; };

  /* ---------- estado / progreso ---------- */
  function estado(msg, frac) {
    $('estado').textContent = msg || '';
    $('barra').hidden = frac == null; if (frac != null) $('barra').firstElementChild.style.width = Math.round(frac * 100) + '%';
  }

  /* ---------- puntos con horario (filas editables) ---------- */
  function filaHorario(hora = '', lugar = '') {
    const d = document.createElement('div'); d.className = 'hor';
    d.innerHTML = `<input type="time" aria-label="Hora" value="${esc(hora)}"><input aria-label="Lugar" placeholder="Cabildo y Juramento" value="${esc(lugar)}"><button type="button" aria-label="Quitar">✕</button>`;
    d.lastElementChild.onclick = () => d.remove();
    $('horarios').appendChild(d);
  }
  $('addHor').onclick = () => filaHorario();
  const leerHorarios = () => [...$('horarios').children].map(d => { const [h, l] = d.querySelectorAll('input'); return { hora: minDeInput(h.value), lugar: l.value.trim() }; }).filter(h => h.hora != null && h.lugar);

  /* ---------- dictado por voz ---------- */
  // Dictado: frase por frase (en Android el modo continuo repite frases); en la lista se reinicia solo hasta tocar de nuevo
  function microfono(btn, destino, alTerminar) {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) { btn.onclick = () => estado('Este navegador no dicta: usá el micrófono del teclado del celular.'); return; }
    const lista = destino.tagName === 'TEXTAREA';
    let rec = null, activo = false;
    const arrancar = () => {
      rec = new SR(); rec.lang = 'es-AR'; rec.continuous = false; rec.interimResults = false;
      rec.onresult = e => {
        const r = e.results[e.results.length - 1];
        if (!r || !r.isFinal) return;
        const t = r[0].transcript.trim(); if (!t) return;
        if (lista) { destino.value += (destino.value && !destino.value.endsWith('\n') ? '\n' : '') + t; destino.dispatchEvent(new Event('input')); }
        else destino.value = t;
        if (lista) estado('Anotado: ' + t + ' — seguí dictando o tocá el micrófono para terminar.');
      };
      rec.onerror = e => { if (e.error === 'not-allowed' || e.error === 'service-not-allowed') { activo = false; estado('Permití el micrófono para esta página (candado de la barra de direcciones).'); } };
      rec.onend = () => {
        if (activo && lista) { try { arrancar(); return; } catch { } }
        activo = false; btn.classList.remove('on'); rec = null;
        if (!lista && alTerminar && destino.value) alTerminar();
      };
      rec.start();
    };
    btn.onclick = () => {
      if (activo) { activo = false; if (rec) rec.stop(); btn.classList.remove('on'); estado(''); return; }
      activo = true; btn.classList.add('on'); estado(lista ? 'Escuchando… dictá una dirección por vez.' : 'Escuchando…');
      try { arrancar(); } catch (e) { activo = false; btn.classList.remove('on'); estado('No pude usar el micrófono: ' + e.message); }
    };
  }
  // el texto dictado se guarda mientras escribís: si se recarga la página, no se pierde
  const K_BORR = 'ruteador.borrador.v1';
  $('txt').value = $('txt').value || leer(K_BORR, '');
  $('txt').addEventListener('input', () => escribir(K_BORR, $('txt').value));
  microfono($('mic'), $('txt'));
  microfono($('cmdMic'), $('cmdTxt'), () => ejecutar($('cmdTxt').value));

  /* ---------- geocodificar y armar ---------- */
  async function geoUna(texto, etiqueta) {
    const r = C.parsearDictado(texto, null);
    const p = r.paradas[0];
    if (!p) throw new Error(`No entendí la ${etiqueta}: "${texto}"`);
    if (!p.zona) p.zona = 'CABA';
    const g = await G.geocodificar([p]);
    if (p.estado !== 'ok') throw new Error(`No encontré la ${etiqueta}: "${texto}"`);
    return p;
  }

  function unirRepetidas(lista, avisos) {
    const out = [];
    for (const p of lista) {
      const igual = out.find(q => (p.lat != null && q.lat === p.lat && q.lon === p.lon) ||
        (p.lat == null && q.zona === p.zona && C.nucleo(q.calle).join(' ') === C.nucleo(p.calle).join(' ') && q.altura === p.altura && q.cruce === p.cruce));
      if (igual) {
        igual.paquetes += p.paquetes; igual.primero = igual.primero || p.primero;
        avisos.push({ t: `Repetida: ${p.texto} → una sola parada con ${igual.paquetes} paquetes.`, c: 'ok' });
      } else out.push(p);
    }
    return out;
  }

  async function armar() {
    if (ocupado) return;
    if (!cfg.origen.trim()) { estado('Primero escribí tu punto de salida en Ajustes (queda guardado en este teléfono).'); $('ajustes').open = true; $('cfgOrigen').focus(); return; }
    ocupado = true; $('calc').disabled = true;
    const avisos = [];
    try {
      const zonaDef = cfg.zona || null;
      const r = C.parsearDictado($('txt').value, zonaDef);
      r.avisos.forEach(a => avisos.push({ t: a, c: 'bad' }));
      for (const h of r.horarios) filaHorario(C.hhmm(h.hora), h.altura == null ? `${h.calle} y ${h.cruce}` : `${h.calle} ${h.altura}` + (h.barrio ? ' ' + h.barrio : ''));
      if (r.horarios.length) $('txt').value = $('txt').value.split('\n').filter(l => !/\ba las\s+\d/i.test(l)).join('\n');
      let ps = unirRepetidas(r.paradas, avisos);
      const hs = [];
      for (const h of leerHorarios()) {
        const q = C.parsearDictado(h.lugar, zonaDef).paradas[0];
        if (q) hs.push({ ...q, hora: h.hora, paquetes: 0, texto: h.lugar, esHorario: true }); else avisos.push({ t: `No entendí el lugar del horario "${h.lugar}".`, c: 'bad' });
      }
      if (!ps.length && !hs.length) { estado('No hay direcciones para armar.'); return; }
      if (!G.catalogoListo()) {
        estado('Bajando los nombres oficiales de calles (solo la primera vez)…', 0);
        try { await G.cargarCatalogo(false, m => estado(m)); } catch { avisos.push({ t: 'No pude bajar el catálogo de calles: corrijo los nombres con menos precisión.', c: '' }); }
      }
      estado('Buscando direcciones…', 0);
      const hist = G.historial(); // lo conocido ANTES de hoy, para detectar números mal entendidos
      const t0 = Date.now();
      const todas = ps.concat(hs);
      const g = await G.geocodificar(todas, { progreso: (a, b) => estado(`Buscando direcciones… ${a}/${b}`, a / b), zonaPreferida: zonaDef || 'CABA' });
      g.avisos.forEach(a => avisos.push({ t: a, c: /No encontré/.test(a) ? 'bad' : '' }));
      const deCache = todas.filter(p => p.deCache).length;
      for (const p of todas) if (p.corregida && !p.corregida.recordada) avisos.push({ t: `Corregí "${p.corregida.de}" → ${p.corregida.a}`, c: p.corregida.dudosa ? '' : 'ok' });
      const noEncontradas = todas.filter(p => p.estado !== 'ok').map(p => ({ texto: p.texto + (p.paquetes > 1 ? ' x' + p.paquetes : ''), orig: p.texto, paquetes: p.paquetes, primero: p.primero }));
      ps = unirRepetidas(ps.filter(p => p.estado === 'ok'), avisos);
      marcarSugerencias(ps, hist);
      estado('Ubicando salida y llegada…');
      const origen = await geoUna(cfg.origen, 'salida');
      const llegada = cfg.llegada.trim() ? await geoUna(cfg.llegada, 'llegada') : null;
      ps.forEach((p, i) => { p.id = 'p' + Date.now().toString(36) + i; p.entregada = false; });
      hs.filter(h => h.estado === 'ok').forEach((h, i) => { h.id = 'h' + i; });
      const primeros = ps.filter(p => p.primero);
      if (primeros.length > 1) { avisos.push({ t: `Marcaste ${primeros.length} como "primero": respeto la primera (${primeros[0].texto}).`, c: '' }); primeros.slice(1).forEach(p => p.primero = false); }
      dia = { noEncontradas, origenActual: null, paradas: ps, horarios: hs.filter(h => h.estado === 'ok'), orden: [], horas: {}, tandaAct: 0, origen, llegada, avisos, aprox: false, desdeUbicacion: false,
        inicio: minDeInput($('salida').value) ?? ahora(), seg: ((Date.now() - t0) / 1000).toFixed(1), deCache };
      await optimizarDia();
    } catch (e) {
      estado('Error: ' + e.message);
    } finally { ocupado = false; $('calc').disabled = false; }
  }

  async function optimizarDia(msg) {
    fijarOrigenActual();
    const activas = dia.paradas.filter(p => !p.entregada);
    const nodos = activas.concat(dia.horarios.filter(h => !h.entregada));
    estado('Calculando distancias por calle…');
    const desdeP = dia.origenActual || dia.origen;
    const pts = [desdeP, ...nodos, ...(dia.llegada ? [dia.llegada] : [])];
    const m = await G.matriz(pts);
    dia.aprox = m.aprox;
    estado('Buscando el mejor orden…');
    await new Promise(r => setTimeout(r, 30));
    const hor = {}; nodos.forEach((p, i) => { if (p.esHorario) hor[i + 1] = p.hora; });
    const iPrim = nodos.findIndex(p => p.primero && !dia.desdeUbicacion);
    const M = cfg.crit === 'tiempo' ? m.T : m.D;
    const pesoOcio = cfg.crit === 'tiempo' ? 60 : 350; // 1 minuto parado "vale" ~1 min o ~350 m de manejo
    const sol = C.optimizar(M, m.T, { llegada: dia.llegada ? undefined : false, primero: iPrim >= 0 ? iPrim + 1 : null, horarios: hor, inicio: dia.inicio ?? ahora(),
      minPorParada: cfg.min, pesoOcio, tiempoMs: 1200 + nodos.length * 40 });
    dia.orden = sol.orden.map(i => nodos[i - 1].id);
    dia.horas = {}; sol.orden.forEach(i => { dia.horas[nodos[i - 1].id] = sol.horas[i]; });
    dia.km = cfg.crit === 'tiempo' ? null : sol.costo / 1000;
    dia.tarde = sol.tarde.map(i => nodos[i - 1].id);
    dia.tandaAct = 0;
    escribir(K_DIA, dia);
    estado(msg || '');
    pintar();
    G.trazado([dia.origenActual || dia.origen, ...ordenadas(), dia.llegada].filter(Boolean)).then(t => { dia.km = t.km ?? dia.km; dia.min = t.min; pintarMapa(t.linea); pintarResumen(); });
  }

  const porId = id => dia.paradas.find(p => p.id === id) || dia.horarios.find(p => p.id === id);
  // en la lista y las tandas van las paradas del orden vigente; al recalcular, las entregadas quedan afuera
  const ordenadas = () => dia.orden.map(porId).filter(Boolean);
  // al recalcular, se sale de la última entregada (si no hay GPS ni "estoy en")
  function fijarOrigenActual() {
    if (dia.desdeUbicacion) return;
    const hechas = ordenadas().filter(p => p.entregada);
    if (hechas.length) dia.origenActual = hechas[hechas.length - 1];
  }
  const dirTxt = p => p.cruceOficial || (p.altura == null && p.cruce) ? `${p.calleOficial || C.nombreLindo(p.calle)} y ${p.cruceOficial || C.nombreLindo(p.cruce)}` : `${p.calleOficial || C.nombreLindo(p.calle)} ${p.altura}`;

  /* ---------- revisión: números y nombres dudosos ---------- */
  function marcarSugerencias(ps, hist) {
    for (const p of ps) {
      const s = C.numeroParecido(p.calleOficial || p.calle, p.altura, hist);
      p.sugerencia = s ? { calle: s.calle, altura: s.altura, barrio: s.barrio || '' } : null;
    }
  }
  function lejaniaDeHoy() {
    const ps = ordenadas().filter(p => !p.entregada && !p.esHorario);
    const L = C.lejanas([...ps, ...(dia.llegada ? [dia.llegada] : [])]);
    const out = {}; ps.forEach((p, i) => { if (L[i]) out[p.id] = L[i]; });
    return out;
  }
  function paraRevisar() {
    const lej = lejaniaDeHoy(), items = [];
    for (const p of ordenadas()) {
      if (p.entregada || p.esHorario || p.revisada) continue;
      const motivos = [];
      if (p.sugerencia) motivos.push(`¿No será ${p.sugerencia.calle} ${p.sugerencia.altura}? Ahí ya entregaste antes; el micrófono pudo entender mal el número.`);
      if (lej[p.id]) motivos.push(`Queda lejos de todas las demás (la más cercana a ${String(lej[p.id]).replace('.', ',')} km). Revisá el número.`);
      if (p.corregida && p.corregida.dudosa) motivos.push(`Nombre dudoso: dijiste "${p.corregida.de}" y usé ${p.corregida.a}.`);
      else if (p.corregida && p.corregida.recordada) motivos.push(`Usé una corrección guardada: "${p.corregida.de}" → ${p.corregida.a}.`);
      if (motivos.length) items.push({ p, motivos, nivel: p.sugerencia || lej[p.id] ? '' : 'w' });
    }
    return items;
  }
  function pintarRevision() {
    const items = paraRevisar(), ne = dia.noEncontradas || [];
    if (!items.length && !ne.length) { $('rev').innerHTML = ''; return; }
    $('rev').innerHTML = `<h3>Revisá antes de salir (${items.length + ne.length})</h3><ul class="rev">` +
      ne.map((n, k) => `<li data-ne="${k}"><b>No encontrada: ${esc(n.texto)}</b><p>No está en la zona. Corregila o descartala.</p>
        <div class="row"><button data-a="corr">Corregir</button><button data-a="desc">Descartar</button></div></li>`).join('') +
      items.map(({ p, motivos, nivel }) => `<li class="${nivel}" data-id="${esc(p.id)}"><b>${esc(dirTxt(p))}</b> <small>${esc(p.barrioOficial || '')}</small>
        ${motivos.map(m => `<p>${esc(m)}</p>`).join('')}
        <div class="row">${p.sugerencia ? `<button class="main" data-a="usar">Usar ${esc(p.sugerencia.calle + ' ' + p.sugerencia.altura)}</button>` : ''}
          <button data-a="bien">Está bien</button><button data-a="corr">Corregir</button>
          ${p.corregida ? '<button data-a="olv">Olvidar corrección</button>' : ''}</div></li>`).join('') + '</ul>';
  }
  $('rev').addEventListener('click', async e => {
    const a = e.target.dataset.a; if (!a) return;
    const li = e.target.closest('li');
    if (li.dataset.ne != null) {
      const k = +li.dataset.ne, n = dia.noEncontradas[k];
      const resuelta = () => { dia.noEncontradas.splice(k, 1); dia.avisos = dia.avisos.filter(x => !x.t.includes(`"${n.orig || n.texto}"`)); };
      if (a === 'desc') { resuelta(); escribir(K_DIA, dia); pintar(); }
      if (a === 'corr') pedirTexto(li, n.texto, async txt => { resuelta(); await sumar(txt); });
      return;
    }
    const p = porId(li.dataset.id); if (!p) return;
    if (a === 'bien') { p.revisada = true; escribir(K_DIA, dia); pintarRevision(); pintar(); }
    if (a === 'usar') await reemplazar(p, `${p.sugerencia.calle} ${p.sugerencia.altura}`);
    if (a === 'corr') pedirTexto(li, p.texto || dirTxt(p), txt => reemplazar(p, txt));
    if (a === 'olv') { G.olvidar(p.corregida.de); infoCache(); estado(`Olvidé la corrección de "${p.corregida.de}". Si está mal, tocá Corregir.`); p.corregida = { ...p.corregida, dudosa: true, recordada: false }; escribir(K_DIA, dia); pintarRevision(); }
  });
  function pedirTexto(li, valor, alGuardar) {
    if (li.querySelector('input')) return;
    const d = document.createElement('div');
    d.innerHTML = `<input aria-label="Dirección corregida" value="${esc(valor)}"><div class="row"><button class="main">Guardar</button><button>Cancelar</button></div>`;
    li.appendChild(d); const inp = d.querySelector('input'); inp.focus(); inp.select();
    const [ok, no] = d.querySelectorAll('button');
    no.onclick = () => d.remove();
    ok.onclick = async () => { const t = inp.value.trim(); if (t) { ok.disabled = true; await alGuardar(t); } };
    inp.addEventListener('keydown', ev => { if (ev.key === 'Enter') ok.click(); });
  }
  /** Cambia una parada por otra dirección, conservando paquetes y "primero". */
  async function reemplazar(p, txt) {
    const r = C.parsearDictado(txt, p.zona || cfg.zona || null), q = r.paradas[0];
    if (!q) { estado(`No entendí "${txt}".`); return; }
    if (q.paquetes === 1 && p.paquetes > 1) q.paquetes = p.paquetes;
    q.primero = q.primero || p.primero;
    estado('Buscando…');
    const hist = G.historial();
    await G.geocodificar([q], { zonaPreferida: p.zona || 'CABA' });
    if (q.estado !== 'ok') { estado(`No encontré "${txt}". La parada anterior queda como estaba.`); return; }
    marcarSugerencias([q], hist.filter(h => !(h.altura === q.altura && C.nucleo(h.calle).join(' ') === C.nucleo(q.calleOficial).join(' '))));
    if (txt.trim() && q.sugerencia) q.sugerencia = null; // lo elegiste a mano: no volver a preguntar
    q.id = 'p' + Date.now().toString(36); q.entregada = false; q.revisada = true;
    const i = dia.paradas.indexOf(p);
    if (i >= 0) dia.paradas[i] = q; else dia.paradas.push(q);
    dia.avisos.push({ t: `Cambié ${dirTxt(p)} por ${dirTxt(q)}.`, c: 'ok' });
    await optimizarDia(`Cambié ${dirTxt(p)} por ${dirTxt(q)} y recalculé.`);
  }

  /* ---------- pintar ---------- */
  function pintarResumen() {
    const ps = ordenadas(), paq = ps.filter(p => !p.entregada).reduce((a, p) => a + (p.paquetes || 0), 0);
    const hechas = dia.paradas.filter(p => p.entregada).length;
    const items = [[ps.filter(p => !p.esHorario && !p.entregada).length, 'paradas por hacer'], [paq, 'paquetes']];
    if (hechas) items.push([hechas, 'entregadas']);
    if (dia.km) items.push([dia.km.toFixed(1).replace('.', ','), 'km por calle' + (dia.aprox ? ' (aprox.)' : '')]);
    if (dia.min) items.push([Math.round(dia.min), 'min de manejo']);
    $('resumen').innerHTML = items.map(([v, l]) => `<div><b>${esc(v)}</b><span>${esc(l)}</span></div>`).join('');
  }
  function pintar() {
    ['res', 'secMapa', 'secTandas', 'secCarga'].forEach(id => $(id).hidden = false);
    pintarResumen();
    const av = dia.avisos.slice();
    if (dia.aprox) av.unshift({ t: 'El servidor de rutas no respondió: el orden usa distancias aproximadas. Probá "recalcular" en un rato.', c: 'bad' });
    for (const id of dia.tarde || []) { const h = porId(id); av.unshift({ t: `No llego a ${dirTxt(h)} a las ${C.hhmm(h.hora)} ni yendo directo.`, c: 'bad' }); }
    if (dia.seg) av.push({ t: `Busqué ${dia.paradas.length + dia.horarios.length} direcciones en ${dia.seg.replace('.', ',')} s (${dia.deCache} ya estaban guardadas).`, c: 'ok' });
    $('avisos').innerHTML = av.map(a => `<li class="${a.c || ''}">${esc(a.t)}</li>`).join('');
    const ps = ordenadas(), lej = lejaniaDeHoy();
    const nRev = paraRevisar().length + (dia.noEncontradas || []).length;
    if (nRev) $('avisos').insertAdjacentHTML('afterbegin', `<li class="bad"><b>${nRev} para revisar</b> antes de salir: mirá la lista "Revisá antes de salir" acá abajo.</li>`);
    pintarRevision();
    $('lista').innerHTML = ps.map((p, i) => {
      const tags = [];
      if (p.esHorario) tags.push(`<span class="tag w">a las ${C.hhmm(p.hora)}</span>`);
      if (p.primero) tags.push('<span class="tag">va primero</span>');
      if (p.corregida) tags.push(`<span class="tag ${p.corregida.dudosa ? 'w' : ''}">${p.corregida.dudosa ? 'nombre dudoso — ' : ''}dictado: ${esc(p.corregida.de)}</span>`);
      if (p.sugerencia && !p.revisada) tags.push(`<span class="tag r">¿${esc(p.sugerencia.calle + ' ' + p.sugerencia.altura)}?</span>`);
      if (lej[p.id] && !p.revisada) tags.push(`<span class="tag r">lejos del resto: revisá el número</span>`);
      const eta = dia.horas[p.id] != null ? `~${C.hhmm(dia.horas[p.id])}` : '';
      return `<li data-id="${esc(p.id)}" class="${p.entregada ? 'hecha' : ''}">
        <span class="num ${p.esHorario ? 'h' : ''}">${i + 1}</span>
        <div><div class="dir">${esc(dirTxt(p))}</div>
          <div class="det">${esc([p.barrioOficial || p.barrio, C.ZONAS[p.zona]?.nombre !== (p.barrioOficial || p.barrio) ? C.ZONAS[p.zona]?.nombre : '', p.esHorario ? '' : p.cp ? 'CP ' + p.cp : 'CP ?', p.esHorario ? '' : `${p.paquetes} paq.`, eta].filter(Boolean).join(' · '))}</div>
          <div>${tags.join('')}</div></div>
        <div class="acc">${p.esHorario ? '' : `<input type="checkbox" aria-label="Entregada" ${p.entregada ? 'checked' : ''} data-a="ok">`}
          <button data-a="cp" aria-label="Editar CP">CP</button><button data-a="x" aria-label="Sacar">Sacar</button></div></li>`;
    }).join('');
    pintarTandas(); pintarCarga(); infoCache();
    if (window.L && !mapa) pintarMapa(null);
  }
  $('lista').addEventListener('click', e => {
    const li = e.target.closest('li'); if (!li) return; const p = porId(li.dataset.id); const a = e.target.dataset.a;
    if (a === 'ok') { p.entregada = e.target.checked; escribir(K_DIA, dia); li.classList.toggle('hecha', p.entregada); pintarCarga(); }
    if (a === 'x') sacar(p);
    if (a === 'cp') editarCP(li, p);
  });
  function editarCP(li, p) {
    const det = li.querySelector('.det');
    det.innerHTML = `<span class="row"><input inputmode="numeric" maxlength="4" style="width:90px" value="${esc(p.cp || '')}" aria-label="CP"><button>Guardar</button></span>`;
    const inp = det.querySelector('input'); inp.focus();
    det.querySelector('button').onclick = () => { if (/^\d{4}$/.test(inp.value)) { p.cp = inp.value; G.editarCP(p, p.cp); escribir(K_DIA, dia); } pintar(); };
  }

  let mapa = null, capa = null;
  function pintarMapa(linea) {
    if (!window.L) { $('mapa').textContent = 'No se pudo cargar el mapa (sin internet).'; return; }
    if (!mapa) {
      mapa = L.map('mapa', { zoomControl: true });
      L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' }).addTo(mapa);
    }
    if (capa) capa.remove();
    capa = L.layerGroup().addTo(mapa);
    const ps = ordenadas();
    const pin = (p, txt, cls) => L.marker([p.lat, p.lon], { icon: L.divIcon({ className: '', html: `<div class="pin ${cls}" style="width:26px;height:26px">${txt}</div>`, iconSize: [26, 26], iconAnchor: [13, 13] }) })
      .bindPopup(`<b>${esc(txt)}</b> ${esc(p === (dia.origenActual || dia.origen) ? 'Salida' : p === dia.llegada ? 'Llegada' : dirTxt(p))}`).addTo(capa);
    const o = dia.origenActual || dia.origen;
    const ln = linea || [o, ...ps, dia.llegada].filter(Boolean).map(p => [p.lat, p.lon]);
    L.polyline(ln, { color: '#00a862', weight: 4, opacity: .85 }).addTo(capa);
    pin(o, 'S', 'o'); if (dia.llegada) pin(dia.llegada, 'F', 'o');
    ps.forEach((p, i) => pin(p, i + 1, p.esHorario ? 'h' : p.entregada ? 'd' : ''));
    mapa.fitBounds(L.latLngBounds(ln), { padding: [20, 20] });
    setTimeout(() => mapa.invalidateSize(), 50);
  }

  function lasTandas() { return C.tandas(dia.origenActual || dia.origen, ordenadas(), cfg.tanda); }
  function pintarTandas() {
    const ts = lasTandas();
    $('tandas').innerHTML = ts.map((t, k) => `<div class="tanda ${k === dia.tandaAct ? 'act' : ''}" id="t${k}">
      <h3>Tanda ${k + 1} de ${ts.length} · paradas ${t.primero}–${t.ultimo}</h3>
      <p>Desde: ${esc(C.etiqueta(t.desde))}</p>
      <p>${t.puntos.map((p, i) => `${t.primero + i}. ${esc(dirTxt(p))}`).join(' · ')}</p>
      <div class="row"><a class="btn ${k === dia.tandaAct ? 'main' : ''}" href="${esc(t.link)}" target="_blank" rel="noopener">Abrir en Google Maps</a>
      <button data-k="${k}" data-a="copiar">Copiar link</button>
      ${k === dia.tandaAct && k < ts.length - 1 ? '<button data-a="sig">Siguiente</button>' : ''}</div></div>`).join('') +
      (ts.length && dia.llegada ? `<p><small>Al terminar: <a href="${esc(C.linkMaps(ordenadas().slice(-1)[0] || dia.origen, [dia.llegada]))}" target="_blank" rel="noopener">ir a ${esc(C.etiqueta(dia.llegada))}</a></small></p>` : '');
  }
  $('tandas').addEventListener('click', e => {
    const a = e.target.dataset.a;
    if (a === 'copiar') copiar(lasTandas()[+e.target.dataset.k].link, 'Link copiado');
    if (a === 'sig') siguiente();
  });
  function siguiente() {
    const ts = lasTandas();
    if (dia.tandaAct >= ts.length - 1) { estado('Ya estás en la última tanda.'); return; }
    ts[dia.tandaAct].puntos.forEach(p => { p.entregada = true; });
    dia.tandaAct++; dia.desdeUbicacion = false; dia.origenActual = ts[dia.tandaAct - 1].puntos.slice(-1)[0]; escribir(K_DIA, dia); pintar();
    $('t' + dia.tandaAct).scrollIntoView({ behavior: 'smooth', block: 'center' });
    estado(`Tanda ${dia.tandaAct + 1}: marqué la anterior como entregada.`);
  }

  function filasCarga() { return C.ordenCarga(ordenadas().filter(p => !p.esHorario && !p.entregada)); }
  function pintarCarga() {
    $('carga').innerHTML = filasCarga().map((p, i) => `<tr><td class="n">${i + 1}</td><td>${p.nEntrega}</td><td>${esc(dirTxt(p))}<br><small>${esc(p.barrioOficial || p.barrio || '')}</small></td><td>${esc(p.cp || '?')}</td><td>${p.paquetes}</td></tr>`).join('');
  }

  /* ---------- copiar ---------- */
  async function copiar(txt, ok) { try { await navigator.clipboard.writeText(txt); estado(ok); } catch { prompt('Copiá:', txt); } }
  $('copiarLista').onclick = () => copiar(ordenadas().map((p, i) => `${i + 1}. ${dirTxt(p)}, ${p.barrioOficial || p.barrio || ''} (CP ${p.cp || '?'})${p.esHorario ? ' — a las ' + C.hhmm(p.hora) : ' — ' + p.paquetes + ' paq.'}`).join('\n'), 'Lista copiada');
  $('copiarCarga').onclick = () => copiar('ORDEN DE CARGA (primero = último en entregar)\n' + filasCarga().map((p, i) => `${i + 1}. [entrega ${p.nEntrega}] ${dirTxt(p)} — CP ${p.cp || '?'} — ${p.paquetes} paq.`).join('\n'), 'Orden de carga copiado');

  /* ---------- comandos ---------- */
  function buscarParada(txt) {
    const n = +txt.replace(/\D/g, '');
    const ps = ordenadas();
    if (/^\s*\d{1,2}\s*$/.test(txt) && ps[n - 1]) return ps[n - 1]; // "sacá 5" = parada número 5
    const q = C.parsearDictado(txt, null).paradas[0];
    let best = null, bs = 0;
    for (const p of ps) {
      const s = C.similitud(q ? q.calle : txt, p.calleOficial || p.calle) + (q && q.altura === p.altura ? 1 : 0) - (q && q.altura && q.altura !== p.altura ? 0.5 : 0);
      if (s > bs) { bs = s; best = p; }
    }
    return bs > 1.5 || (!q?.altura && bs > 0.75) ? best : null;
  }
  async function sacar(p) {
    dia.paradas = dia.paradas.filter(x => x !== p); dia.horarios = dia.horarios.filter(x => x !== p);
    dia.avisos.push({ t: `Saqué ${dirTxt(p)}.`, c: 'ok' });
    await optimizarDia(`Saqué ${dirTxt(p)} y recalculé.`);
  }
  async function sumar(txt) {
    const r = C.parsearDictado(txt, cfg.zona || null);
    if (!r.paradas.length && !r.horarios.length) { estado(`No entendí "${txt}".`); return; }
    estado('Buscando…');
    const nuevos = r.paradas.concat(r.horarios.map(h => ({ ...h, esHorario: true })));
    const hist = G.historial();
    const g = await G.geocodificar(nuevos, { zonaPreferida: cfg.zona || 'CABA' });
    marcarSugerencias(nuevos.filter(p => p.estado === 'ok' && !p.esHorario), hist);
    for (const p of nuevos.filter(p => p.estado !== 'ok')) (dia.noEncontradas = dia.noEncontradas || []).push({ texto: p.texto, orig: p.texto, paquetes: p.paquetes });
    g.avisos.forEach(a => dia.avisos.push({ t: a, c: /No encontré/.test(a) ? 'bad' : '' }));
    let sum = 0;
    for (const p of nuevos.filter(p => p.estado === 'ok')) {
      if (p.corregida) dia.avisos.push({ t: `Corregí "${p.corregida.de}" → ${p.corregida.a}`, c: 'ok' });
      const ya = dia.paradas.find(q => q.lat === p.lat && q.lon === p.lon);
      if (ya && !p.esHorario) { ya.paquetes += p.paquetes; ya.entregada = false; dia.avisos.push({ t: `${dirTxt(ya)} ya estaba: ahora ${ya.paquetes} paquetes.`, c: 'ok' }); sum++; continue; }
      p.id = (p.esHorario ? 'h' : 'p') + Date.now().toString(36) + sum; p.entregada = false;
      (p.esHorario ? dia.horarios : dia.paradas).push(p); sum++;
    }
    if (sum) await optimizarDia(`Sumé ${sum} y recalculé.`); else pintar();
  }
  async function desde(origen) {
    dia.origenActual = origen; dia.desdeUbicacion = true;
    // lo de tandas anteriores se da por entregado
    dia.inicio = ahora();
    await optimizarDia('Recalculé desde donde estás, con las paradas que faltan.');
  }
  function desdeAca() {
    if (!navigator.geolocation) { estado('Sin GPS: escribí "estoy en <dirección>".'); return; }
    estado('Buscando tu ubicación…');
    navigator.geolocation.getCurrentPosition(
      pos => desde({ lat: pos.coords.latitude, lon: pos.coords.longitude, esUbicacion: true, calleOficial: 'Mi ubicación' }),
      () => estado('No pude leer el GPS: escribí "estoy en <dirección>".'), { enableHighAccuracy: true, timeout: 15000 });
  }
  $('desdeAca').onclick = desdeAca;
  async function ejecutar(txt) {
    txt = (txt || '').trim(); if (!txt) return;
    if (!dia.origen) { estado('Primero armá el recorrido.'); return; }
    const c = C.parsearComando(txt);
    $('cmdTxt').value = '';
    try {
      if (c.cmd === 'siguiente') siguiente();
      else if (c.cmd === 'carga') $('secCarga').scrollIntoView({ behavior: 'smooth' });
      else if (c.cmd === 'sacar') { const p = buscarParada(c.arg); if (p) await sacar(p); else estado(`No encontré "${c.arg}" en el recorrido.`); }
      else if (c.cmd === 'entregada') { const p = c.arg ? buscarParada(c.arg) : null; if (p) { p.entregada = true; escribir(K_DIA, dia); pintar(); } }
      else if (c.cmd === 'desdeAca') desdeAca();
      else if (c.cmd === 'desde') { const o = await geoUna(c.arg, 'ubicación'); await desde(o); }
      else if (c.cmd === 'sumar') await sumar(c.arg);
    } catch (e) { estado('Error: ' + e.message); }
  }
  $('cmdOk').onclick = () => ejecutar($('cmdTxt').value);
  $('cmdTxt').addEventListener('keydown', e => { if (e.key === 'Enter') ejecutar($('cmdTxt').value); });

  /* ---------- caché ---------- */
  function infoCache() {
    $('infoCache').textContent = `${G.tamCache()} direcciones guardadas en este navegador.`;
    const ap = G.listaAprendidas();
    $('aprendidas').innerHTML = ap.length ? `<p><b>Correcciones guardadas (${ap.length})</b> — si alguna está mal, olvidala:</p><ul class="apr">` +
      ap.map(a => `<li><span>"${esc(a.dictado)}" → ${esc(a.oficial)}</span><button data-d="${esc(a.dictado)}">Olvidar</button></li>`).join('') + '</ul>' : '';
  }
  $('aprendidas').addEventListener('click', e => { const d = e.target.dataset.d; if (d != null) { G.olvidar(d); infoCache(); estado(`Olvidé la corrección de "${d}".`); } });
  $('expCache').onclick = () => {
    const blob = new Blob([JSON.stringify({ ...JSON.parse(G.exportar()), config: cfg })], { type: 'application/json' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `ruteador-cache-${new Date().toLocaleDateString('es-AR').replace(/\//g, '-')}.json`; a.click();
  };
  $('impCache').onchange = async e => {
    const f = e.target.files[0]; if (!f) return;
    try {
      const txt = await f.text(), d = JSON.parse(txt), n = G.importar(txt);
      let extra = '';
      if (d.config && typeof d.config === 'object') {
        for (const [id, k] of Object.entries(campos)) if (d.config[k] != null) { cfg[k] = d.config[k]; $(id).value = cfg[k]; }
        escribir(K_CFG, cfg); extra = ` y tus ajustes (salida: ${cfg.origen || '—'}; llegada: ${cfg.llegada || '—'})`;
      }
      estado(`Cargué ${G.tamCache()} direcciones${extra}.`); infoCache();
    } catch { estado('Ese archivo no es una copia válida.'); }
    e.target.value = '';
  };
  $('catalogo').onclick = async () => { estado('Actualizando nombres de calles…'); try { await G.cargarCatalogo(true, m => estado(m)); estado('Nombres de calles actualizados.'); } catch (e) { estado('No pude actualizar: ' + e.message); } };
  $('borrarCache').onclick = () => { if (confirm('¿Vaciar todas las direcciones guardadas?')) { G.borrarCache(); infoCache(); } };
  infoCache();

  $('calc').onclick = armar;
  $('limpiar').onclick = () => { $('txt').value = ''; escribir(K_BORR, ''); $('horarios').innerHTML = ''; };
  // retomar el día si se recargó la página
  if (dia.origen && dia.orden.length) { pintar(); G.trazado([dia.origenActual || dia.origen, ...ordenadas(), dia.llegada].filter(Boolean)).then(t => pintarMapa(t.linea)); }
}
