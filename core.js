/* Ruteador — lógica pura (sin red ni DOM): dictado, zonas, corrección de nombres,
   optimización del recorrido, tandas de Google Maps y orden de carga.
   Funciona en el navegador (window.Core) y en Node (require). */
(function (root, factory) {
  const m = factory();
  if (typeof module === 'object' && module.exports) module.exports = m;
  else root.Core = m;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /* ---------- texto ---------- */
  const deacc = s => String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const norm = s => deacc(s).toLowerCase().replace(/[^a-z0-9ñ]+/g, ' ').trim();

  /* ---------- zonas, barrios y localidades ---------- */
  const ZONAS = {
    CABA: { nombre: 'CABA', largo: 'Ciudad Autónoma de Buenos Aires' },
    VL: { nombre: 'Vicente López', largo: 'Vicente López, Provincia de Buenos Aires' },
    SI: { nombre: 'San Isidro', largo: 'San Isidro, Provincia de Buenos Aires' },
  };
  const COMUNAS = {
    1: ['Retiro', 'San Nicolás', 'Puerto Madero', 'San Telmo', 'Monserrat', 'Constitución'],
    2: ['Recoleta'], 3: ['Balvanera', 'San Cristóbal'],
    4: ['La Boca', 'Barracas', 'Parque Patricios', 'Nueva Pompeya'],
    5: ['Almagro', 'Boedo'], 6: ['Caballito'], 7: ['Flores', 'Parque Chacabuco'],
    8: ['Villa Soldati', 'Villa Riachuelo', 'Villa Lugano'],
    9: ['Liniers', 'Mataderos', 'Parque Avellaneda'],
    10: ['Villa Real', 'Monte Castro', 'Versalles', 'Floresta', 'Vélez Sársfield', 'Villa Luro'],
    11: ['Villa General Mitre', 'Villa Devoto', 'Villa del Parque', 'Villa Santa Rita'],
    12: ['Coghlan', 'Saavedra', 'Villa Urquiza', 'Villa Pueyrredón'],
    13: ['Núñez', 'Belgrano', 'Colegiales'], 14: ['Palermo'],
    15: ['Chacarita', 'Villa Crespo', 'La Paternal', 'Villa Ortúzar', 'Agronomía', 'Parque Chas'],
  };
  // CP de 4 dígitos por localidad (en provincia el CP de 4 dígitos es por localidad).
  const LOCALIDADES = {
    VL: { 'Vicente López': '1638', 'Olivos': '1636', 'La Lucila': '1637', 'Florida': '1602',
      'Florida Oeste': '1604', 'Munro': '1605', 'Carapachay': '1606', 'Villa Martelli': '1603' },
    SI: { 'San Isidro': '1642', 'Martínez': '1640', 'Acassuso': '1641', 'Béccar': '1643',
      'Boulogne Sur Mer': '1609', 'Villa Adelina': '1607' },
  };
  const ALIAS = { // nombres coloquiales → barrio/localidad oficial
    'capital': 'CABA', 'capital federal': 'CABA', 'caba': 'CABA', 'ciudad': 'CABA',
    'ciudad de buenos aires': 'CABA', 'vicente lopez': 'VL', 'partido de vicente lopez': 'VL',
    'san isidro': 'SI', 'partido de san isidro': 'SI',
    'montserrat': 'Monserrat', 'boca': 'La Boca', 'pompeya': 'Nueva Pompeya', 'paternal': 'La Paternal',
    'microcentro': 'San Nicolás', 'once': 'Balvanera', 'barrio norte': 'Recoleta',
    'palermo soho': 'Palermo', 'palermo hollywood': 'Palermo', 'palermo chico': 'Palermo',
    'las canitas': 'Palermo', 'belgrano r': 'Belgrano', 'belgrano c': 'Belgrano',
    'villa devoto': 'Villa Devoto', 'devoto': 'Villa Devoto', 'urquiza': 'Villa Urquiza',
    'villa crespo': 'Villa Crespo', 'lugano': 'Villa Lugano', 'soldati': 'Villa Soldati',
    'velez sarsfield': 'Vélez Sársfield', 'boulogne': 'Boulogne Sur Mer', 'beccar': 'Béccar',
    'martinez': 'Martínez', 'martelli': 'Villa Martelli', 'adelina': 'Villa Adelina', 'lucila': 'La Lucila',
  };
  const LUGARES = {}; // clave normalizada → {zona, barrio|null, comuna?, cp?}
  for (const [c, bs] of Object.entries(COMUNAS)) for (const b of bs) LUGARES[norm(b)] = { zona: 'CABA', barrio: b, comuna: +c };
  for (const z of ['VL', 'SI']) for (const [l, cp] of Object.entries(LOCALIDADES[z])) LUGARES[norm(l)] = { zona: z, barrio: l, cp };
  for (const [k, v] of Object.entries(ALIAS)) {
    if (ZONAS[v]) { if (!LUGARES[k]) LUGARES[k] = { zona: v, barrio: null }; }
    else LUGARES[k] = LUGARES[norm(v)];
  }
  // "vicente lopez" y "san isidro" son partido y localidad a la vez: sin barrio fijo.
  LUGARES['vicente lopez'] = { zona: 'VL', barrio: null };
  LUGARES['san isidro'] = { zona: 'SI', barrio: null };
  const LUGAR_MAX = Math.max(...Object.keys(LUGARES).map(k => k.split(' ').length));
  const buscarLugar = s => LUGARES[norm(s)] || null;
  const cpLocalidad = (zona, loc) => {
    if (!LOCALIDADES[zona] || !loc) return null;
    const n = norm(loc);
    for (const [l, cp] of Object.entries(LOCALIDADES[zona])) if (norm(l) === n || n.startsWith(norm(l))) return cp;
    const a = LUGARES[n]; return a && a.zona === zona ? a.cp || null : null;
  };

  /* ---------- lectura del dictado ---------- */
  const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'setiembre', 'octubre', 'noviembre', 'diciembre'];
  const NUM_PAL = { un: 1, uno: 1, una: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, nueve: 9, diez: 10,
    once: 11, doce: 12, trece: 13, catorce: 14, quince: 15, dieciseis: 16, diecisiete: 17, dieciocho: 18, diecinueve: 19,
    veinte: 20, veintiuno: 21, veintidos: 22, veintitres: 23, veinticuatro: 24, veinticinco: 25, veintiseis: 26,
    veintisiete: 27, veintiocho: 28, veintinueve: 29, treinta: 30, treintaiuno: 31 };
  const RELLENO = new Set(['al', 'numero', 'nro', 'n', 'num', 'altura', 'calle']);
  const PRIMERO = /^(primero|primera|primer)$/;

  function tokenizar(s) {
    s = deacc(s).toLowerCase()
      .replace(/(\d)\s*(?:x|por)\s*(\d)/g, '$1 x $2') // 2040x2
      .replace(/\bn[°º]\s*/g, ' ')
      .replace(/(\d)([a-z])/g, '$1 $2').replace(/([a-z])(\d)/g, '$1 $2')
      .replace(/,/g, ' , ').replace(/[^a-z0-9ñ, ]+/g, ' ');
    const tk = s.split(/\s+/).filter(Boolean);
    const DW = { cero: '0', uno: '1', dos: '2', tres: '3', cuatro: '4', cinco: '5', seis: '6', siete: '7', ocho: '8', nueve: '9' };
    for (let i = 0; i < tk.length; i++) {
      let j = i; while (j < tk.length && DW[tk[j]]) j++;
      if (j - i >= 2 && !/^(x|por)$/.test(tk[i - 1] || '')) for (let k = i; k < j; k++) tk[k] = DW[tk[k]];
      i = Math.max(i, j - 1);
    }
    return tk;
  }
  const esNum = t => /^\d{1,5}$/.test(t);
  const valNum = t => (esNum(t) ? +t : NUM_PAL[t] || null);

  // intenta leer un lugar (barrio/localidad/zona) de hasta LUGAR_MAX palabras desde i
  function lugarEn(tk, i) {
    for (let n = Math.min(LUGAR_MAX, tk.length - i); n > 0; n--) {
      const k = tk.slice(i, i + n).join(' ');
      if (LUGARES[k]) return { lugar: LUGARES[k], n, texto: k };
    }
    return null;
  }

  // cantidad "x2", "x 2", "por dos", "2 paquetes", "dos bultos"
  function cantidadEn(tk, i) {
    const a = tk[i], b = tk[i + 1], c = tk[i + 2];
    if ((a === 'x' || a === 'por') && valNum(b)) return { q: valNum(b), n: 2 + (/^(paquetes?|bultos?|cajas?)$/.test(c || '') ? 1 : 0) };
    if (valNum(a) && /^(paquetes?|bultos?|cajas?)$/.test(b || '')) return { q: valNum(a), n: 2 };
    return null;
  }

  /** Convierte el texto dictado en paradas.
   *  Devuelve {paradas:[{texto,calle,altura,cruce,zona,barrio,paquetes,primero}], horarios:[{hora,lugar...}], avisos:[]} */
  function parsearDictado(texto, zonaDefecto) {
    const paradas = [], horarios = [], avisos = [];
    let zonaActual = zonaDefecto || null;
    const trozos = String(texto).split(/\n|;|\s\/\s|(?<=\d)\.\s|\b(?:siguiente direccion|otra direccion|despues|luego)\b/i);
    for (let trozo of trozos) {
      if (!trozo.trim()) continue;
      const tk0 = tokenizar(trozo);
      // "zona Vicente López" / "todo en San Isidro" → zona por defecto para lo que sigue
      const mz = tk0.join(' ').match(/^(?:zona|todo en|todas en|ahora en)\s+(.+)$/);
      if (mz && buscarLugar(mz[1])) { zonaActual = buscarLugar(mz[1]).zona; continue; }
      // punto con horario
      const mh = deacc(trozo).toLowerCase().match(/\b(?:a las|a la|tipo|antes de las)\s+(\d{1,2})(?:\s*(?:[:.h]|y)\s*(\d{1,2})|\s+(\d{2})(?=\s|$))?\s*(?:hs|horas|h|en punto)?\b/);
      if (mh) {
        const hh = +mh[1], mm = mh[2] ? +mh[2] : mh[3] ? +mh[3] : 0;
        let resto = deacc(trozo).toLowerCase().replace(mh[0], ' ')
          .replace(/\b(tengo que|hay que|debo)?\s*(estar|ir|pasar|llegar)\b/g, ' ')
          .replace(/\b(en la esquina de|en la esquina|esquina de|en|la esquina)\b/g, ' ').replace(/\s+/g, ' ').trim();
        const r = parsearDictado(resto, zonaActual);
        const p = r.paradas[0];
        if (p) horarios.push({ ...p, hora: hh * 60 + mm, texto: trozo.trim(), paquetes: 0 });
        else avisos.push(`No entendí el lugar del horario: "${trozo.trim()}"`);
        continue;
      }
      let nombre = [], pendPrimero = false;
      const tk = tk0;
      const cerrar = (p) => { paradas.push(p); };
      for (let i = 0; i < tk.length; i++) {
        const t = tk[i];
        if (t === ',') { continue; }
        if (PRIMERO.test(t) || (t === 'va' && PRIMERO.test(tk[i + 1] || ''))) {
          if (t === 'va') i++;
          if (nombre.length === 0 && paradas.length && paradas[paradas.length - 1]._fin === i - 1) paradas[paradas.length - 1].primero = true;
          else pendPrimero = true;
          continue;
        }
        if (nombre.length === 0 && RELLENO.has(t) && t !== 'calle') continue;
        // número que es parte del nombre: "25 de mayo", "9 de julio"
        const nv = valNum(t);
        if (nv && tk[i + 1] === 'de' && MESES.includes(tk[i + 2] || '')) { nombre.push(String(nv), 'de', tk[i + 2]); i += 2; continue; }
        if (esNum(t) && nombre.length) {
          // quitar relleno final del nombre ("cabildo al 2040")
          while (nombre.length > 1 && RELLENO.has(nombre[nombre.length - 1])) nombre.pop();
          // altura dictada en partes: "20 40" → 2040, "2 4 1 5" → 2415, "9 00" → 900 (hasta 5 cifras)
          let dig = t, j0 = i + 1;
          if (/^\d{1,2}$/.test(t)) while (j0 < tk.length) {
            const tok = tk[j0];
            if (!/^\d{1,3}$/.test(tok) || (dig + tok).length > 5) break;
            if (/^(paquetes?|bultos?|cajas?)$/.test(tk[j0 + 1] || '')) break;          // "15 30 2 paquetes"
            if (tk[j0 + 1] === 'de' && MESES.includes(tk[j0 + 2] || '')) break;     // "… 3 de Febrero"
            dig += tok; j0++;
          }
          i = j0 - 1;
          const altura = +dig;
          const p = { calle: nombre.join(' '), altura, cruce: null, zona: zonaActual, barrio: null, paquetes: 1, primero: pendPrimero };
          pendPrimero = false;
          let j = i + 1;
          for (let guard = 0; guard < 6 && j < tk.length; guard++) {
            if (tk[j] === ',' || tk[j] === 'en' || tk[j] === 'barrio' || tk[j] === 'de') {
              // "de" solo como conector de lugar ("de Olivos")
              if (tk[j] === 'de' && !lugarEn(tk, j + 1)) break;
              j++; continue;
            }
            const q = cantidadEn(tk, j);
            if (q) { p.paquetes = q.q; j += q.n; continue; }
            if (PRIMERO.test(tk[j])) { p.primero = true; j++; continue; }
            if (tk[j] === 'va' && PRIMERO.test(tk[j + 1] || '')) { p.primero = true; j += 2; continue; }
            const L = lugarEn(tk, j);
            if (!L) break;
            // si después del "lugar" viene un número, era el nombre de la próxima calle (ej. "Florida 500")
            const sig = tk[j + L.n] || '';
            const esAltura = esNum(sig) && !(tk[j + L.n + 1] === 'de' && MESES.includes(tk[j + L.n + 2] || ''));
            if (L && !esAltura) {
              p.zona = L.lugar.zona; p.barrio = L.lugar.barrio || p.barrio; j += L.n; continue;
            }
            break;
          }
          p.texto = (nombre.join(' ') + ' ' + altura).trim();
          p._fin = j - 1;
          cerrar(p);
          nombre = []; i = j - 1;
          continue;
        }
        nombre.push(t);
      }
      if (nombre.length) {
        const s = nombre.join(' ');
        const mc = s.match(/^(.+?)\s+(?:y|esquina|esq|e)\s+(.+)$/);
        if (mc) {
          let cruce = mc[2], zona = zonaActual, barrio = null;
          const tkc = cruce.split(' ');
          for (let k = 1; k < tkc.length; k++) { const L = lugarEn(tkc, k); if (L && k + L.n === tkc.length) { zona = L.lugar.zona; barrio = L.lugar.barrio; cruce = tkc.slice(0, k).join(' '); break; } }
          paradas.push({ calle: mc[1], altura: null, cruce, zona, barrio, paquetes: 1, primero: pendPrimero, texto: s });
        } else avisos.push(`Falta la altura en "${s}" — no la agregué.`);
      }
    }
    for (const p of paradas) delete p._fin;
    return { paradas, horarios, avisos, zona: zonaActual };
  }

  /* ---------- nombres de calle: limpieza y corrección del dictado ---------- */
  const ABREV = [ // [regex sobre texto normalizado, forma completa]
    [/\bav(da|enida)?\b/g, 'avenida'], [/\bgral\b/g, 'general'], [/\bpte\b/g, 'presidente'], [/\bdr\b/g, 'doctor'],
    [/\bcnel\b/g, 'coronel'], [/\bing\b/g, 'ingeniero'], [/\btte\b/g, 'teniente'], [/\bpje\b/g, 'pasaje'],
    [/\bcap\b/g, 'capitan'], [/\bmcal\b/g, 'mariscal'], [/\bcmte\b/g, 'comandante'], [/\balte\b/g, 'almirante'],
    [/\bgdor\b|\bgob\b/g, 'gobernador'], [/\bsgto\b/g, 'sargento'], [/\bpbro\b/g, 'presbitero'], [/\bsta\b/g, 'santa'],
    [/\bsto\b/g, 'santo'], [/\bgrl\b/g, 'general'], [/\bcno\b/g, 'camino'], [/\bdiag\b/g, 'diagonal'], [/\bboul\b/g, 'boulevard'],
    [/\bcarlos pellegrini\b/g, 'carlos pellegrini'],
  ];
  // palabras que el dictado suele omitir: se ignoran para comparar
  const GENERICAS = new Set(['avenida', 'calle', 'pasaje', 'general', 'doctor', 'presidente', 'coronel', 'ingeniero', 'teniente',
    'capitan', 'mariscal', 'comandante', 'almirante', 'gobernador', 'sargento', 'presbitero', 'del', 'de', 'la', 'las', 'los', 'el',
    'y', 'boulevard', 'diagonal', 'camino', 'padre', 'fray', 'monseñor', 'monsenor', 'obispo', 'intendente', 'teniente', 'perito',
    'ministro', 'senador', 'diputado', 'profesor', 'maestro', 'comodoro', 'brigadier', 'capitan', 'cabo', 'soldado', 'virrey', 'juez']);
  const expandir = s => { let t = norm(s); for (const [r, v] of ABREV) t = t.replace(r, v); return t; };
  const nucleo = s => expandir(s).split(' ').filter(w => w && !GENERICAS.has(w));

  // clave fonética del castellano rioplatense: b/v, s/z/c, ll/y, h muda, qu/k/c…
  function fonetica(w) {
    return norm(w).replace(/ñ/g, 'ni')
      .replace(/ch/g, '#').replace(/h/g, '').replace(/#/g, 'ch')
      .replace(/qu([ei])/g, 'k$1').replace(/c([eiy])/g, 's$1').replace(/c/g, 'k').replace(/q/g, 'k')
      .replace(/z/g, 's').replace(/v/g, 'b').replace(/w/g, 'u').replace(/ll/g, 'y').replace(/i(?=[aeou])/g, 'y')
      .replace(/g([ei])/g, 'j$1').replace(/gu([ei])/g, 'g$1').replace(/x/g, 'ks')
      .replace(/n(?=[bp])/g, 'm').replace(/(.)\1+/g, '$1');
  }
  function lev(a, b) {
    if (a === b) return 0; const m = a.length, n = b.length; if (!m) return n; if (!n) return m;
    let prev = Array.from({ length: n + 1 }, (_, j) => j), cur = new Array(n + 1);
    for (let i = 1; i <= m; i++) {
      cur[0] = i;
      for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      [prev, cur] = [cur, prev];
    }
    return prev[n];
  }
  const sim = (a, b) => (a || b) ? 1 - lev(a, b) / Math.max(a.length, b.length) : 1;
  // inicial ('m') contra palabra completa ('maria') cuenta como coincidencia
  const simP = (a, b) => (a.length === 1 || b.length === 1) && a[0] === b[0] ? 0.95 : sim(a, b);

  /** Similitud 0..1 entre lo dictado y un nombre oficial. */
  function similitud(dictado, oficial) {
    const d = nucleo(dictado), o = nucleo(oficial);
    if (!d.length || !o.length) return sim(expandir(dictado), expandir(oficial));
    const df = d.map(fonetica), of = o.map(fonetica);
    if (df.join(' ') === of.join(' ')) return d.join(' ') === o.join(' ') ? 1 : 0.97;
    // cada palabra dictada contra su mejor par oficial
    let tot = 0;
    const sp = df.length >= 2 && of.length >= 2 ? simP : sim; // inicial solo en nombres de 2+ palabras (Luis M. Campos), nunca "Pasaje F"
    for (const w of df) tot += Math.max(...of.map(x => sp(w, x)));
    const cobertura = tot / df.length;
    // palabras oficiales que no se dijeron (ej. "Juan B." en "Juan B. Justo"), penalización suave
    let cub = 0; for (const x of of) cub += Math.max(...df.map(w => sp(w, x)));
    const recall = cub / of.length;
    const junto = sim(df.join(''), of.join(''));
    return Math.max(junto, 0.75 * cobertura + 0.25 * recall);
  }

  /** Busca el nombre oficial más parecido. catalogo: [{nombre, zona, ...}] */
  function corregirCalle(dictado, catalogo, zona) {
    const todos = [];
    for (const c of catalogo) {
      if (zona && c.zona && c.zona !== zona) continue;
      todos.push({ ...c, score: similitud(dictado, c.nombre) });
    }
    if (!todos.length) return null;
    todos.sort((a, b) => b.score - a.score);
    const best = todos[0];
    const second = todos.find(c => nucleo(c.nombre).join(' ') !== nucleo(best.nombre).join(' '));
    // candidatos para probar contra la altura: los que están cerca del mejor
    best.top = []; const vistos = new Set();
    for (const c of todos) {
      if (c.score < Math.max(0.72, best.score - 0.08) || best.top.length >= 4) break;
      const k = nucleo(c.nombre).join(' '); if (vistos.has(k)) continue; vistos.add(k); best.top.push(c);
    }
    best.ambigua = !!(second && second.score > best.score - 0.02 && norm(second.nombre) !== norm(best.nombre) && best.score < 0.97);
    best.cambio = nucleo(dictado).join(' ') !== nucleo(best.nombre).join(' ');
    return best;
  }

  // "CABILDO AV." / "AV CABILDO" → "Avenida Cabildo"
  const MINUS = new Set(['de', 'del', 'la', 'las', 'los', 'el', 'y', 'e']);
  function nombreLindo(s) {
    if (!s) return '';
    let t = String(s).trim().replace(/\s+/g, ' ');
    let pre = '';
    const suf = t.match(/^(.*?)[\s,]+(AV\.?|AVDA\.?|AVENIDA|PJE\.?|PASAJE|CALLE|DIAG\.?|BV\.?)$/i);
    if (suf) { t = suf[1]; pre = suf[2]; }
    const partes = t.split(/\s*,\s*/).filter(Boolean);
    if (partes.length > 1) t = partes.slice(1).reverse().join(' ') + ' ' + partes[0];
    t = (pre ? pre + ' ' : '') + t;
    const exp = { 'av': 'Avenida', 'avda': 'Avenida', 'pje': 'Pasaje', 'diag': 'Diagonal', 'bv': 'Boulevard', 'gral': 'General',
      'pte': 'Presidente', 'dr': 'Doctor', 'cnel': 'Coronel', 'ing': 'Ingeniero', 'tte': 'Teniente', 'cap': 'Capitán',
      'mcal': 'Mariscal', 'cmte': 'Comandante', 'alte': 'Almirante', 'gdor': 'Gobernador', 'sgto': 'Sargento', 'pbro': 'Presbítero',
      'sta': 'Santa', 'pres': 'Presidente', 'grl': 'General', 'acc': 'Acceso', 'sto': 'Santo', 'cno': 'Camino', 'avenida': 'Avenida', 'pasaje': 'Pasaje', 'calle': 'Calle' };
    return t.split(' ').map((w, i) => {
      const k = w.toLowerCase().replace(/\.$/, '');
      if (exp[k]) return exp[k];
      if (i > 0 && /^[a-z]\.$/i.test(w)) return w.toUpperCase();
      if (i > 0 && MINUS.has(k)) return k;
      if (/^[ivxl]+$/i.test(k) && k.length <= 4 && i > 0) return k.toUpperCase();
      if (/^[a-z]\.?$/i.test(k) && i > 0) return k.toUpperCase() + '.';
      return w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
    }).join(' ').replace(/\b(\w)\.(\w)/g, '$1. $2');
  }

  const ACENTOS = ['Núñez','Martínez','Pérez','Fernández','González','Rodríguez','López','García','Gómez','Sánchez','Ramírez','Jiménez',
    'Álvarez','Domínguez','Gutiérrez','Hernández','Díaz','Ríos','Río','Balbín','Crisólogo','Crámer','Amenábar','Olazábal','Maipú','Bolívar',
    'Güemes','Echeverría','Iberá','Melián','Avilés','Andrés','José','María','Ramón','Simón','Martín','Agustín','Julián','Sebastián','Belén',
    'Tucumán','Córdoba','Paraná','Perú','Constitución','Independencia','Libertad','Montañeses','Mármol','Pacífico','Atlántico','Sáenz','Peña',
    'Báez','Muñiz','Pueyrredón','Sársfield','Ortúzar','Agronomía','Constitución','Nicolás','Cristóbal','Garzón','Hipólito','Gaspar','Cabrera','Zuviría','Valentín','Gascón','Darragueira','Mariño','Matienzo','Ángel','Ávalos'];
  const MAPA_AC = Object.fromEntries(ACENTOS.map(w => [deacc(w).toLowerCase(), w]));
  function conAcentos(nombre, dictado) {
    const dic = {}; for (const w of String(dictado || '').split(/\s+/)) if (/[áéíóúüñÁÉÍÓÚÜÑ]/.test(w)) dic[deacc(w).toLowerCase()] = w;
    return String(nombre).split(' ').map(w => { const k = deacc(w).toLowerCase(); const a = dic[k] || MAPA_AC[k]; if (!a) return w;
      return w[0] === w[0].toUpperCase() ? a[0].toUpperCase() + a.slice(1).toLowerCase() : a.toLowerCase(); }).join(' ');
  }

  /* ---------- optimización ---------- */
  // RNG reproducible
  function rng(seed) { let s = seed >>> 0 || 1; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }

  /** Resuelve el orden.
   *  M: matriz de costo (n+2)x(n+2): 0 = salida, 1..n = paradas, n+1 = llegada (o null si no hay).
   *  T: matriz de tiempos en segundos (para los horarios), misma forma.
   *  opts: {primero: idx|null, horarios: {idx: minutoDelDia}, inicio: minutoDelDia, minPorParada: 12,
   *         modoTiempo: 'regla'|'real', servicio: min, permanencia: min, pesoOcio: costo por minuto ocioso, tiempoMs}
   *  Devuelve {orden:[idx...], costo, horas:{idx:minuto}, tarde:[idx]} */
  function optimizar(M, T, opts = {}) {
    const N = M.length, fin = opts.llegada === false ? null : N - 1;
    const nodos = []; for (let i = 1; i < (fin === null ? N : N - 1); i++) nodos.push(i);
    const hor = opts.horarios || {}, hayHor = Object.keys(hor).length > 0;
    const mpp = opts.minPorParada ?? 12, real = opts.modoTiempo === 'real', serv = opts.servicio ?? 4;
    const perm = opts.permanencia ?? 0, pesoOcio = opts.pesoOcio ?? 0, ini = opts.inicio ?? 0;
    const lock = opts.primero ? 1 : 0;
    const rand = rng(opts.semilla || 7);

    function simular(seq) {
      let t = ini, prev = 0, tarde = 0, ocio = 0; const horas = {};
      for (const v of seq) {
        if (hor[v] != null) {
          const lleg = t + (T ? T[prev][v] / 60 : 0);
          horas[v] = Math.max(lleg, hor[v]);
          if (lleg > hor[v] + 0.5) tarde += lleg - hor[v]; else ocio += hor[v] - lleg;
          t = Math.max(lleg, hor[v]) + perm;
        } else if (real) { t += (T ? T[prev][v] / 60 : 0); horas[v] = t; t += serv; }
        else { t += mpp; horas[v] = t; }
        prev = v;
      }
      return { tarde, ocio, horas };
    }
    function costo(seq) {
      let c = 0, prev = 0;
      for (const v of seq) { c += M[prev][v]; prev = v; }
      if (fin !== null) c += M[prev][fin];
      if (hayHor) { const s = simular(seq); c += s.tarde * 1e7 + s.ocio * pesoOcio; }
      return c;
    }

    // inicial: vecino más cercano
    function inicial() {
      const rest = new Set(nodos), seq = [];
      if (opts.primero) { seq.push(opts.primero); rest.delete(opts.primero); }
      let cur = seq.length ? seq[0] : 0;
      while (rest.size) {
        let b = null, bc = Infinity;
        for (const v of rest) { const c = M[cur][v] * (0.85 + 0.3 * rand()); if (c < bc) { bc = c; b = v; } }
        seq.push(b); rest.delete(b); cur = b;
      }
      return seq;
    }
    function busquedaLocal(seq) {
      let best = costo(seq), mejoro = true;
      const n = seq.length;
      while (mejoro) {
        mejoro = false;
        // or-opt: mover tramo de 1..3 (y su reverso)
        for (let L = 1; L <= 3; L++) for (let i = lock; i + L <= n; i++) {
          const tramo = seq.slice(i, i + L), sin = seq.slice(0, i).concat(seq.slice(i + L));
          for (const tr of (L > 1 ? [tramo, tramo.slice().reverse()] : [tramo])) for (let j = lock; j <= sin.length; j++) {
            if (j === i && tr === tramo) continue;
            const cand = sin.slice(0, j).concat(tr, sin.slice(j));
            const c = costo(cand);
            if (c < best - 1e-9) { seq = cand; best = c; mejoro = true; break; }
          }
          if (mejoro) break;
        }
        if (mejoro) continue;
        // 2-opt (asimétrico: se recalcula todo)
        for (let i = lock; i < n - 1 && !mejoro; i++) for (let j = i + 1; j < n; j++) {
          const cand = seq.slice(0, i).concat(seq.slice(i, j + 1).reverse(), seq.slice(j + 1));
          const c = costo(cand);
          if (c < best - 1e-9) { seq = cand; best = c; mejoro = true; break; }
        }
        if (mejoro) continue;
        // intercambio de dos paradas
        for (let i = lock; i < n - 1 && !mejoro; i++) for (let j = i + 1; j < n; j++) {
          const cand = seq.slice(); [cand[i], cand[j]] = [cand[j], cand[i]];
          const c = costo(cand);
          if (c < best - 1e-9) { seq = cand; best = c; mejoro = true; break; }
        }
      }
      return { seq, c: best };
    }
    function patear(seq) { // double-bridge
      const n = seq.length - lock; if (n < 8) { const s = seq.slice(); const a = lock + Math.floor(rand() * n), b = lock + Math.floor(rand() * n); [s[a], s[b]] = [s[b], s[a]]; return s; }
      const p = [1, 2, 3].map(() => lock + 1 + Math.floor(rand() * (n - 1))).sort((x, y) => x - y);
      return seq.slice(0, p[0]).concat(seq.slice(p[2]), seq.slice(p[1], p[2]), seq.slice(p[0], p[1]));
    }
    if (!nodos.length) return { orden: [], costo: fin !== null ? M[0][fin] : 0, horas: {}, tarde: [] };
    const limite = Date.now() + (opts.tiempoMs ?? 1500);
    let g = busquedaLocal(inicial()), cur = g;
    for (let it = 0; it < (opts.iter ?? 4000) && Date.now() < limite; it++) {
      const cand = busquedaLocal(it % 25 === 24 ? inicial() : patear(cur.seq));
      if (cand.c < cur.c - 1e-9 || rand() < 0.02) cur = cand;
      if (cand.c < g.c - 1e-9) g = cand;
    }
    const s = simular(g.seq);
    const tarde = g.seq.filter(v => hor[v] != null && s.horas[v] > hor[v] + 0.5);
    let cBase = 0, prev = 0; for (const v of g.seq) { cBase += M[prev][v]; prev = v; } if (fin !== null) cBase += M[prev][fin];
    return { orden: g.seq, costo: cBase, horas: s.horas, tarde };
  }

  /* ---------- distancias aproximadas (sin internet) ---------- */
  function haversine(a, b) {
    const R = 6371000, toR = Math.PI / 180;
    const dLat = (b.lat - a.lat) * toR, dLon = (b.lon - a.lon) * toR;
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * toR) * Math.cos(b.lat * toR) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
  }
  // aproximación de manejo urbano: 1,35 × línea recta, 22 km/h
  function matrizAprox(pts) {
    const D = pts.map(a => pts.map(b => haversine(a, b) * 1.35));
    const T = D.map(r => r.map(d => d / (22 / 3.6)));
    return { D, T, aprox: true };
  }

  /* ---------- tandas de Google Maps ---------- */
  function etiqueta(p) {
    if (p.etiquetaManual) return p.etiquetaManual;
    if (p.esUbicacion) return `${p.lat.toFixed(6)},${p.lon.toFixed(6)}`;
    const calle = p.calleOficial || nombreLindo(p.calle);
    const base = p.cruceOficial ? `${calle} y ${p.cruceOficial}` : `${calle} ${p.altura}`;
    const zona = ZONAS[p.zona] ? ZONAS[p.zona].largo : '';
    const barrio = p.barrioOficial || p.barrio;
    const partes = [base];
    if (barrio && (!ZONAS[p.zona] || norm(barrio) !== norm(ZONAS[p.zona].nombre))) partes.push(barrio);
    if (zona) partes.push(zona);
    return partes.join(', ');
  }
  function linkMaps(origen, puntos) {
    const dest = puntos[puntos.length - 1], way = puntos.slice(0, -1);
    let u = 'https://www.google.com/maps/dir/?api=1&travelmode=driving' +
      '&origin=' + encodeURIComponent(etiqueta(origen)) + '&destination=' + encodeURIComponent(etiqueta(dest));
    if (way.length) u += '&waypoints=' + way.map(p => encodeURIComponent(etiqueta(p))).join('%7C');
    return u;
  }
  /** paradas en orden → [{desde, puntos, link}] con máximo `max` puntos por tanda */
  function tandas(origen, paradas, max = 9) {
    const out = []; let desde = origen;
    for (let i = 0; i < paradas.length; i += max) {
      const puntos = paradas.slice(i, i + max);
      out.push({ desde, puntos, link: linkMaps(desde, puntos), primero: i + 1, ultimo: i + puntos.length });
      desde = puntos[puntos.length - 1];
    }
    return out;
  }

  /* ---------- orden de carga ---------- */
  function ordenCarga(paradasOrdenadas) {
    return paradasOrdenadas.map((p, i) => ({ ...p, nEntrega: i + 1 }))
      .filter(p => (p.paquetes || 0) > 0).reverse();
  }

  /* ---------- comandos ---------- */
  function parsearComando(s) {
    const t = deacc(s).toLowerCase().trim();
    if (/^(siguiente|sig|proxima|próxima|la que sigue|otra tanda)\b/.test(t)) return { cmd: 'siguiente' };
    if (/^(orden de carga|carga|como cargo)/.test(t)) return { cmd: 'carga' };
    let m = t.match(/^(saca|sacar|sacame|quita|quitar|borra|borrar|elimina)\s+(?:la\s+)?(?:parada\s+)?(.+)$/);
    if (m) return { cmd: 'sacar', arg: s.trim().split(/\s+/).slice(1).join(' ').replace(/^(la\s+)?(parada\s+)?/i, '') };
    m = t.match(/^(suma|sumar|sumame|agrega|agregar|agregame|mete|meter)\s+(.+)$/);
    if (m) return { cmd: 'sumar', arg: s.trim().split(/\s+/).slice(1).join(' ') };
    m = t.match(/^(entregue|entregada|listo|hecha|hecho)\s*(.*)$/);
    if (m) return { cmd: 'entregada', arg: m[2] };
    m = t.match(/^(estoy en|me desvie.*en|recalcula(?:r)? desde)\s+(.+)$/);
    if (m) return { cmd: 'desde', arg: s.trim().replace(/^(estoy en|me desvi[eé].*?\ben|recalcul[aá]r?\s+desde)\s+/i, '') };
    if (/^(estoy aca|desde aca|recalcula|recalcular|me desvie)/.test(t)) return { cmd: 'desdeAca' };
    return { cmd: 'sumar', arg: s.trim(), implicito: true };
  }

  /** Paradas que quedan lejos de todas las demás (típico de un número mal entendido).
   *  puntos: [{lat, lon}]; devuelve un array con los km al vecino más cercano, o null si no es lejana. */
  function lejanas(puntos, { minM = 3000, factor = 4 } = {}) {
    if (puntos.length < 4) return puntos.map(() => null);
    const nn = puntos.map((a, i) => Math.min(...puntos.map((b, j) => (i === j ? Infinity : haversine(a, b)))));
    const med = nn.slice().sort((x, y) => x - y)[nn.length >> 1];
    const umbral = Math.max(minM, factor * med);
    return nn.map(d => (d > umbral ? Math.round(d / 100) / 10 : null));
  }

  /** ¿Altura parecida a una ya entregada en la misma calle? (número mal entendido: 1346 por 2346, 4020 por 2040)
   *  historial: [{calle (nombre oficial), altura}]. Devuelve la sugerencia más probable o null. */
  function numeroParecido(calle, altura, historial) {
    if (altura == null) return null;
    const nu = nucleo(calle).join(' '), a = String(altura);
    const mismas = historial.filter(h => h.altura != null && nucleo(h.calle).join(' ') === nu);
    if (mismas.some(h => h.altura === altura)) return null; // ya la conocés: está bien
    const parecido = b => {
      if (Math.abs(+b - +a) < 100) return false;               // vecinos de cuadra: normal, no avisar
      if (b.length === a.length) {
        const dif = [...a].filter((c, i) => c !== b[i]).length;
        if (dif === 1) return true;                             // un dígito distinto (1346 / 2346)
        if (dif === 2 && [...a].sort().join('') === [...b].sort().join('')) return true; // dos dígitos cambiados de lugar
        if (a.length === 4 && a.slice(2) + a.slice(0, 2) === b) return true;            // mitades invertidas (4020 / 2040)
      }
      return Math.abs(a.length - b.length) === 1 && (a.includes(b) || b.includes(a)); // cifra de más o de menos
    };
    const c = mismas.filter(h => parecido(String(h.altura)));
    return c.length ? c.sort((x, y) => Math.abs(x.altura - altura) - Math.abs(y.altura - altura))[0] : null;
  }

  const hhmm = m => { m = Math.round(m); return `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; };

  return { norm, deacc, ZONAS, COMUNAS, LOCALIDADES, LUGARES, buscarLugar, cpLocalidad, parsearDictado, tokenizar,
    fonetica, similitud, corregirCalle, nombreLindo, conAcentos, expandir, nucleo, optimizar, haversine, matrizAprox,
    etiqueta, linkMaps, tandas, ordenCarga, parsearComando, hhmm, rng, lejanas, numeroParecido };
});
