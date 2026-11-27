# Clash Survivor Server (base)

Servidor Node.js con WebSocket para crear salas privadas de hasta dos jugadores y retransmitir mensajes entre ellos.

## Ejecutar localmente
1. Instala Node.js 18 o superior.
2. En esta carpeta ejecuta `npm install`.
3. Ejecuta `npm start`.
4. Comprueba `http://localhost:3000`.

## Desplegar
Compatible con servicios como Render: crea un servicio web desde este repositorio, usa `npm install` como instalación y `npm start` como comando de inicio. El puerto se toma de `PORT`.

## Mensajes WebSocket
- `{"type":"create-room"}` crea una sala; responde `room-created` con un código.
- `{"type":"join-room","code":"ABC123"}` entra en una sala.
- `{"type":"game-state","payload":{...}}` y `game-action` retransmiten el payload al otro jugador.
- `{"type":"leave-room"}` abandona la sala.

## Importante
Esto es únicamente la base de salas y retransmisión. **No implementa todavía la sincronización completa de la partida ni está conectado al HTML del juego.** Esa integración es un paso posterior; no anuncies el modo online como listo hasta completarla y probarla desde dos dispositivos.
