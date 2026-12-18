# Ruteador de repartos

App web para el celular: **https://felipevalenzuela00.github.io/ruteador/**

Dictás o pegás las direcciones del día y arma:

1. la lista numerada de paradas, con paquetes, barrio, CP y hora estimada;
2. el mapa del recorrido;
3. los links de Google Maps en tandas de 9 puntos, cada uno con origen (tu punto de salida, la última parada de la tanda anterior o donde estés);
4. el orden de carga (inverso al de entrega), con CP de 4 dígitos.

## Primera vez

En **Ajustes** escribí tu punto de salida y, si querés, dónde terminar (el recorrido termina lo más cerca posible de ahí). Se guardan solo en tu teléfono.

## Cómo dictar

Una dirección por línea, o todas seguidas: el lector corta después de cada altura.

```
Cabildo 2040 Belgrano
Libertador 5000 x2 Olivos          ← "x2", "por dos" o "dos paquetes" = 2 paquetes
Maipú 1200 Vicente López primero   ← "primero" o "va primero" la fija como primera parada
a las 15 en Cabildo y Juramento    ← punto fijo con horario (también: "+ Punto con horario")
zona San Isidro                    ← lo que sigue se busca solo en San Isidro
```

- **Zona**: si decís barrio o localidad (Belgrano, Olivos, Béccar…), se busca solo ahí. Si no decís nada, busca en CABA, Vicente López y San Isidro. Si una dirección existe en dos zonas, elige la más cercana al resto de las paradas y te avisa. Nunca busca fuera de esas tres zonas.
- **Repetidas**: misma dirección dos veces (o dictada distinto, por ejemplo "Cabido 2040" y "Cabildo 2040") = una sola parada, con los paquetes sumados.
- **Nombres mal dictados**: se corrigen contra el catálogo oficial de calles (Georef) con comparación fonética: b/v, s/z/c, ll/y, h muda, nb/mb… La app avisa cada corrección ("Corregí 'tribunvirato' → Avenida Triunvirato"). Si hay dos calles parecidas, se queda con la que tiene esa altura.
- **Horario**: con ~12 min por parada (se ajusta en Ajustes), antes del punto fijo mete solo las paradas que entran y llega a horario.

## Si el micrófono entiende mal

Arriba de la lista aparece **"Revisá antes de salir"** con lo que conviene mirar:

- **Número parecido a uno de tu historial**: dictaste "Amenábar 1346" y ya entregaste en "Amenábar 2346". Ofrece **Usar Amenábar 2346** (conserva paquetes y "primero"). Detecta un dígito cambiado, dígitos invertidos, mitades al revés (4020/2040) y una cifra de más o de menos. No avisa entre vecinos de la misma cuadra.
- **Parada lejos de todas las demás**: suele ser un número o una zona mal entendidos.
- **Nombre dudoso** (amarillo): la corrección del nombre no es segura o hay dos calles parecidas.
- **Corrección guardada**: se usó una corrección aprendida de otro día.
- **No encontrada**: escribila bien con **Corregir** o **Descartá**la.

En cada una: **Está bien**, **Corregir** (escribís la dirección y recalcula) y, si hubo corrección de nombre, **Olvidar corrección**. En *Caché de direcciones → Correcciones guardadas* podés olvidar cualquier corrección aprendida.

Las alturas se pueden dictar juntas o en partes: "2040", "20 40", "2 0 4 0" o "dos cero cuatro cero".

## Comandos (barra de abajo, escritos o con 🎙)

| Comando | Qué hace |
|---|---|
| `siguiente` | marca la tanda actual como entregada y muestra la que sigue |
| `sacá Corrientes 3000` o `sacá 5` | saca esa parada (o la número 5) y recalcula |
| `sumá Lavalle 900 x2` | agrega (o suma paquetes si ya estaba) y recalcula |
| `estoy en Monroe 3300` | recalcula desde ahí con lo que falta |
| botón **Recalcular desde donde estoy** | lo mismo, con el GPS |

Al recalcular, la tanda nueva arranca en la última parada entregada o donde estés, nunca otra vez en el punto de salida.

## Fuentes de datos

| Paso | Servicio | Detalle |
|---|---|---|
| Direcciones y esquinas | USIG (GCBA) | CABA, Vicente López y San Isidro; 6 consultas en paralelo |
| Respaldo | Georef (Gobierno nacional) | todas las que faltan en un solo pedido |
| Último recurso | Nominatim (OpenStreetMap) | de a una, solo si las otras dos fallan |
| CP y barrio en CABA | USIG "datos útiles" | CP oficial del GCBA |
| CP en provincia | tabla por localidad | 1636 Olivos, 1640 Martínez, etc. |
| Distancias por calle | OSRM | respeta las manos de las calles |

- **Caché permanente**: todo lo encontrado queda guardado en el navegador con su CP; la próxima vez sale al instante. En "Caché de direcciones" → "Guardar copia" bajás un archivo de respaldo y con "Cargar copia" lo volvés a cargar en otro celular.
- **`ruteador-cache-inicial.json`**: las 367 direcciones de tu CSV ya verificadas. Cargalo una vez con "Cargar copia". Tiene direcciones de clientes: no lo subas a ningún lado público.
- El orden se optimiza con distancias reales por calle (o tiempo, en Ajustes). La búsqueda local usa or-opt, 2-opt e intercambios, con reinicios. Si OSRM no responde, usa una aproximación y lo avisa.

## Archivos

- `index.html`, `app.js`: pantalla.
- `core.js`: dictado, corrección de nombres, optimización, tandas, orden de carga (sin internet; se prueba con `node test/core.test.js`).
- `geo.js`: geocodificación, caché y distancias.

Para usarla en el celular tiene que estar publicada en una página web, por ejemplo GitHub Pages (gratis). También funciona abriendo `index.html` en una computadora.
