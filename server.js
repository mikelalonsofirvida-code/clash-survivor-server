const http = require('http');
const { WebSocketServer, WebSocket } = require('ws');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const rooms = new Map();
const server = http.createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify({ name: 'Clash Survivor server', status: 'online', rooms: rooms.size }));
});
const wss = new WebSocketServer({ server });

function send(ws, data) {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(data));
}
function leave(ws) {
  const code = ws.roomCode;
  if (!code) return;
  const room = rooms.get(code);
  ws.roomCode = null;
  if (!room) return;
  room.delete(ws);
  for (const peer of room) send(peer, { type: 'peer-left' });
  if (room.size === 0) rooms.delete(code);
}
function makeCode() { return crypto.randomBytes(3).toString('hex').toUpperCase(); }

wss.on('connection', ws => {
  ws.on('message', raw => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return send(ws, { type: 'error', message: 'Mensaje no válido' }); }
    if (!msg || typeof msg.type !== 'string') return;

    if (msg.type === 'create-room') {
      leave(ws);
      let code;
      do { code = makeCode(); } while (rooms.has(code));
      rooms.set(code, new Set([ws]));
      ws.roomCode = code;
      return send(ws, { type: 'room-created', code, player: 1 });
    }

    if (msg.type === 'join-room') {
      const code = String(msg.code || '').trim().toUpperCase();
      const room = rooms.get(code);
      if (!room) return send(ws, { type: 'error', message: 'La sala no existe' });
      if (room.size >= 2) return send(ws, { type: 'error', message: 'La sala está completa' });
      leave(ws);
      room.add(ws);
      ws.roomCode = code;
      send(ws, { type: 'room-joined', code, player: 2 });
      for (const peer of room) if (peer !== ws) send(peer, { type: 'peer-joined' });
      return;
    }

    if (msg.type === 'leave-room') return leave(ws);
    if (msg.type === 'game-state' || msg.type === 'game-action') {
      const room = rooms.get(ws.roomCode);
      if (!room) return send(ws, { type: 'error', message: 'No estás en una sala' });
      // Relay only: game authority and full gameplay synchronization must be implemented in the client.
      for (const peer of room) if (peer !== ws) send(peer, { type: msg.type, from: 'peer', payload: msg.payload });
    }
  });
  ws.on('close', () => leave(ws));
  ws.on('error', () => leave(ws));
});

server.listen(PORT, '0.0.0.0', () => console.log(`Clash Survivor server listening on ${PORT}`));
