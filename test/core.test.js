const C = require('../core.js'); const assert = require('assert');
// ---- corrección de nombres
const cat = ['AV CABILDO','JURAMENTO','AV DEL LIBERTADOR','GRAL JUAN LAVALLE','LAVALLEJA','AV JUAN B JUSTO','AV TRIUNVIRATO',
 'ESTOMBA','FONROUGE','VIDAL','BOLIVAR','OLAZABAL','AV SCALABRINI ORTIZ','HUMBOLDT','AV CORRIENTES','PRINGLES','ZAPIOLA',
 'GRAL JOSE DE SAN MARTIN','AV SAN MARTIN','VUELTA DE OBLIGADO','AV ELCANO','YERBAL','AV GAONA','AV RIVADAVIA','QUESADA','CONDE','ARCOS']
 .map(n => ({ nombre: n, zona: 'CABA' }));
const casos = [['cabido','AV CABILDO'],['libertador','AV DEL LIBERTADOR'],['juan be justo','AV JUAN B JUSTO'],['tribunvirato','AV TRIUNVIRATO'],
 ['estonba','ESTOMBA'],['olasabal','OLAZABAL'],['escalabrini ortiz','AV SCALABRINI ORTIZ'],['umbolt','HUMBOLDT'],['sapiola','ZAPIOLA'],
 ['bolivar','BOLIVAR'],['vuelta obligado','VUELTA DE OBLIGADO'],['yerbal','YERBAL'],['kesada','QUESADA'],['lavaleja','LAVALLEJA'],['el cano','AV ELCANO']];
let ok = 0;
for (const [d, esp] of casos) { const r = C.corregirCalle(d, cat, 'CABA'); const bien = r.nombre === esp; ok += bien;
  console.log(bien ? 'ok ' : 'MAL', d.padEnd(20), '→', r.nombre.padEnd(22), r.score.toFixed(2), r.ambigua ? 'AMBIGUA' : '', r.cambio ? 'corregida' : ''); }
console.log(`${ok}/${casos.length} correcciones`);
console.log(['AV CABILDO','CABILDO AV.','GRAL JUAN LAVALLE','AV JUAN B. JUSTO','DEL LIBERTADOR AV.','PRES. JOSE E. URIBURU'].map(C.nombreLindo));
// ---- optimizador vs fuerza bruta
function perms(a){ if(a.length<=1) return [a]; return a.flatMap((x,i)=>perms(a.slice(0,i).concat(a.slice(i+1))).map(p=>[x,...p])); }
let peor = 0;
for (let s = 1; s <= 40; s++) {
  const r = C.rng(s); const n = 7; const pts = Array.from({length:n+2},()=>({lat:-34.6+r()*0.1,lon:-58.5+r()*0.1}));
  const M = pts.map((a,i)=>pts.map((b,j)=> i===j?0: C.haversine(a,b)*(1+0.4*r())));  // asimétrica
  const sol = C.optimizar(M, null, { tiempoMs: 300, semilla: s });
  let best = Infinity; for (const p of perms([1,2,3,4,5,6,7])) { let c=0,pr=0; for(const v of p){c+=M[pr][v];pr=v;} c+=M[pr][n+1]; best=Math.min(best,c); }
  peor = Math.max(peor, sol.costo/best - 1);
}
console.log('peor brecha vs óptimo (40 casos, 7 paradas):', (peor*100).toFixed(2)+'%');
// primero respetado + horario
{
  const r = C.rng(99); const n = 30; const pts = Array.from({length:n+2},()=>({lat:-34.62+r()*0.08,lon:-58.52+r()*0.1}));
  const {D,T} = C.matrizAprox(pts);
  const t0 = Date.now();
  const libre = C.optimizar(D, T, { tiempoMs: 1500 });
  const conPrimero = C.optimizar(D, T, { primero: 17, tiempoMs: 1500 });
  assert.strictEqual(conPrimero.orden[0], 17);
  const hor = { 5: 13*60 + 60 }; // a las 14:00 con salida 13:00 → ~5 paradas antes
  const conHora = C.optimizar(D, T, { horarios: hor, inicio: 13*60, minPorParada: 12, pesoOcio: 400, tiempoMs: 1500 });
  const pos = conHora.orden.indexOf(5);
  console.log('libre', (libre.costo/1000).toFixed(1),'km | con primero', (conPrimero.costo/1000).toFixed(1),'km | con horario', (conHora.costo/1000).toFixed(1),'km, paradas antes del punto:', pos, 'llega', C.hhmm(conHora.horas[5]), 'tarde:', conHora.tarde.length, 'ms', Date.now()-t0);
  assert.strictEqual(conHora.tarde.length, 0); assert(pos <= 5);
}
// ---- tandas y carga
const ps = Array.from({length: 20}, (_, i) => ({ calleOficial: 'Avenida Cabildo', altura: 1000 + i*100, zona: 'CABA', barrioOficial: 'Belgrano', paquetes: (i%3)+1, cp: '1426' }));
const org = { calleOficial: 'Avenida Corrientes', altura: 3000, zona: 'CABA', barrioOficial: 'Balvanera' };
const tt = C.tandas(org, ps, 9);
console.log(tt.map(t => `${t.primero}-${t.ultimo}: ${t.puntos.length} puntos, desde ${C.etiqueta(t.desde)}`));
console.log(tt[0].link.slice(0, 260));
assert(tt.every(t => t.puntos.length <= 9)); assert.strictEqual(C.etiqueta(tt[1].desde), C.etiqueta(ps[8]));
console.log(C.ordenCarga(ps).slice(0,3).map(p => `${p.nEntrega} ${p.altura} x${p.paquetes} CP ${p.cp}`));
console.log('todo ok');
// ---- alturas dictadas en partes y horarios con minutos sueltos
for (const [s, calle, alt, q] of [['Cabildo 20 40', 'cabildo', 2040, 1], ['Cabildo 2 4 1 5', 'cabildo', 2415, 1], ['Cabildo dos cuatro uno cinco', 'cabildo', 2415, 1],
  ['Lavalle 9 00', 'lavalle', 900, 1], ['Juramento 15 30 2 paquetes', 'juramento', 1530, 2], ['Cabildo 2040 por dos', 'cabildo', 2040, 2], ['Rivadavia 1 1 5 0 0', 'rivadavia', 11500, 1]]) {
  const p = C.parsearDictado(s).paradas[0]; assert.deepStrictEqual([p.calle, p.altura, p.paquetes], [calle, alt, q], s);
}
{ const r = C.parsearDictado('Cabildo 2 0 4 0 3 de Febrero 1901').paradas; assert.deepStrictEqual(r.map(p => p.calle + ' ' + p.altura), ['cabildo 2040', '3 de febrero 1901']); }
assert.strictEqual(C.parsearDictado('a las 15 30 en Cabildo y Juramento').horarios[0].hora, 15 * 60 + 30);
console.log('alturas en partes ok');
// ---- protecciones: número parecido a uno del historial, parada lejana
{
  const H = [{ calle: 'Amenábar', altura: 2346 }, { calle: 'Avenida Cabildo', altura: 2040 }, { calle: 'Conde', altura: 3427 }];
  const s = (c, a) => { const r = C.numeroParecido(c, a, H); return r ? r.altura : null; };
  assert.strictEqual(s('amenabar', 1346), 2346);   // un dígito
  assert.strictEqual(s('cabildo', 4020), 2040);    // mitades invertidas
  assert.strictEqual(s('cabildo', 2400), 2040);    // dos dígitos cambiados
  assert.strictEqual(s('cabildo', 204), 2040);     // cifra de menos
  assert.strictEqual(s('cabildo', 2040), null);    // ya conocida
  assert.strictEqual(s('cabildo', 2060), null);    // misma cuadra: no avisar
  assert.strictEqual(s('juramento', 2040), null);  // otra calle
  const pts = [[-34.56, -58.46], [-34.561, -58.462], [-34.562, -58.458], [-34.559, -58.461], [-34.563, -58.463], [-34.65, -58.40]].map(([lat, lon]) => ({ lat, lon }));
  const L = C.lejanas(pts); assert(L[5] > 5 && L.slice(0, 5).every(x => x === null));
}
console.log('protecciones ok');
