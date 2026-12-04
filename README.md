# Clash Survivor

Juego web Clash Royale Survivor con cuentas persistentes, ranking mundial por dificultad y salas WebSocket.

## Qué incluye esta versión

- El juego se sirve desde `index.html`.
- Cuentas con contraseñas almacenadas como hashes bcrypt en PostgreSQL (nunca se guarda la contraseña en texto plano).
- Progreso de jugador en PostgreSQL: nivel, XP, oro, gemas, cartas, skins, misiones, récords y sesión guardada, dentro de `save_data`.
- Copia local de respaldo en el navegador; al iniciar sesión se combina con el progreso remoto para recuperar datos locales antiguos.
- Ranking público Top 10 por dificultad.
- El servidor conserva los récords máximos guardados por dificultad.
- Se mantiene el WebSocket de salas de dos jugadores (la sincronización completa de la partida sigue dependiendo de la lógica del cliente).

## Despliegue recomendado (Render)

El archivo `render.yaml` crea un servicio web y una base de datos PostgreSQL persistente. El servicio web usa el plan gratuito; PostgreSQL usa `basic-256mb` (plan de pago, necesario para evitar depender del disco efímero del servidor gratuito).

1. Sube este repositorio a GitHub.
2. En Render, elige **New → Blueprint** y conecta `mikelalonsofirvida-code/clash-survivor-server`.
3. Render leerá `render.yaml`, creará PostgreSQL y el servicio web, y generará `JWT_SECRET` automáticamente.
4. Espera a que el despliegue termine y abre la URL `https://clash-survivor.onrender.com` que Render asigne al servicio (el subdominio puede variar).
5. Comprueba `https://TU-DOMINIO/api/health`; debe responder `{"status":"ok","database":"connected"}`.

No publiques `DATABASE_URL` ni `JWT_SECRET`. Se configuran como variables privadas del servicio.

## Datos y migración

- Los perfiles antiguos que siguen guardados en el navegador se importan al crear la cuenta en el servidor o al iniciar sesión y migrar una cuenta antigua.
- Las cuentas antiguas que solo existían en el dispositivo necesitan iniciar sesión desde ese dispositivo una vez para migrar su progreso.
- Los perfiles de invitado siguen siendo locales y no aparecen en el ranking mundial.
- Si un jugador borra los datos del navegador antes de migrar una cuenta antigua, esa copia local no se puede recuperar desde este servidor nuevo.

## Desarrollo local

Requiere Node.js 20+ y PostgreSQL. Define `DATABASE_URL`, `JWT_SECRET` y `NODE_ENV=development`, ejecuta `npm install` y `npm start`. Abre `http://localhost:3000`.

## API

- `POST /api/auth/register` — crea una cuenta e importa `saveData` opcional.
- `POST /api/auth/login` — inicia sesión.
- `POST /api/auth/migrate` — importa una cuenta antigua de este juego.
- `GET /api/me` — recupera el progreso de la cuenta autenticada.
- `PUT /api/me/save` — guarda el progreso autenticado.
- `GET /api/leaderboard?difficulty=facil` — ranking público de una dificultad.
- `GET /api/health` — estado del servidor y PostgreSQL.

Las peticiones de guardado están autenticadas. La validación antitrampas completa de monedas y puntuaciones requiere que la simulación de partida sea autoritativa en el servidor; esta versión protege la escritura frente a usuarios no autenticados, pero no puede demostrar que una partida ejecutada íntegramente en el navegador sea legítima.