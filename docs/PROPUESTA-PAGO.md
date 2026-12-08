# Propuesta de pago: diseño de decisión aplicado

Versión 1 · 8 de diciembre de 2026 · Páginas: `/portal/planes` y resultado del triaje.

## Criterio

Koinonos ofrece atención de salud mental a personas que llegan con malestar. Por eso el diseño de la propuesta de pago usa hallazgos de la economía conductual para **reducir fricción y ansiedad al decidir**, nunca para presionar. Cada recurso se apoya solo en datos reales de la cotización (`quotePlan`). Rige además la Ley 19.496 (información veraz y oportuna, precio total visible) y el Código de Ética del Colegio de Psicólogos de Chile (no explotar la vulnerabilidad del consultante).

## Recursos aplicados

| Recurso | Qué cambia en la pantalla | Base |
|---|---|---|
| Opción sugerida (efecto por defecto) | Si el triaje sugiere un plan, aparece primero bajo "Tu punto de partida sugerido", con la frase "Lo sugerimos según tus respuestas. Puedes elegir cualquier otro camino". No hay preselección oculta. | Johnson y Goldstein (2003); Thaler y Sunstein (2008) |
| Menos opciones a la vista | Con sugerencia, los planes Isapre no sugeridos quedan plegados en "Ver los otros N planes Isapre". | Iyengar y Lepper (2000) |
| Encuadre del precio | En planes con cuotas, la cifra principal es "3 cuotas de $X sin interés", con el total del plan en la línea siguiente. Se agrega el precio por sesión. | Prelec y Loewenstein (1998); Gourville (1998) |
| Anclaje verificable | "Si pagaras cada sesión por separado" muestra el valor lista tachado y "Ahorras $X (n % de descuento)" en pesos. El valor lista es la suma real de las sesiones a precio unitario. | Tversky y Kahneman (1974) |
| Aversión a la pérdida, con plazo real | Aviso "Tu abono de $39.000 está guardado hasta el [fecha]. Quedan N días". El plazo es la regla D0 de 14 días; no se inventa urgencia. | Kahneman y Tversky (1979) |
| Reducción de riesgo percibido | La Puerta D0 se presenta como "¿Prefieres conocernos primero?": una sesión sin amarre que se descuenta completa. | Freedman y Fraser (1966) |
| Transparencia | Texto fijo: el total es lo que se paga, sin costos de inscripción, y la suma de cuotas es igual al total. El reembolso Isapre se describe sin prometer montos ("depende de tu plan de salud"). | Ley 19.496, arts. 3 b) y 30 |

## Recursos excluidos a propósito

Contadores regresivos, "quedan 2 cupos" o cualquier escasez no verificable; mensajes de culpa o miedo ("no postergues tu salud"); precios sin el total; cargos que aparezcan recién en la pasarela; planes señuelo creados solo para hacer ver mejor a otro; casillas premarcadas; reseñas o cifras de pacientes que no existan.

## Pendientes

- Prueba social: solo se agregará con datos reales (por ejemplo, NPS de especialistas con n ≥ 15). [FALTA DATO]
- Medir el efecto: tasa de pago iniciado y completado por plan antes y después del cambio, sin datos clínicos identificados.
- Revisión legal del texto "sin costos de inscripción" si en el futuro la pasarela traslada comisiones al paciente.

## Referencias

Freedman, J. L., & Fraser, S. C. (1966). Compliance without pressure: The foot-in-the-door technique. *Journal of Personality and Social Psychology, 4*(2), 195–202.

Gourville, J. T. (1998). Pennies-a-day: The effect of temporal reframing on transaction evaluation. *Journal of Consumer Research, 24*(4), 395–408.

Iyengar, S. S., & Lepper, M. R. (2000). When choice is demotivating. *Journal of Personality and Social Psychology, 79*(6), 995–1006.

Johnson, E. J., & Goldstein, D. (2003). Do defaults save lives? *Science, 302*(5649), 1338–1339.

Kahneman, D., & Tversky, A. (1979). Prospect theory: An analysis of decision under risk. *Econometrica, 47*(2), 263–291.

Prelec, D., & Loewenstein, G. (1998). The red and the black: Mental accounting of savings and debt. *Marketing Science, 17*(1), 4–28.

Thaler, R. H., & Sunstein, C. R. (2008). *Nudge: Improving decisions about health, wealth, and happiness*. Yale University Press.

Tversky, A., & Kahneman, D. (1974). Judgment under uncertainty: Heuristics and biases. *Science, 185*(4157), 1124–1131.
