'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer, WebSocket } = require('ws');
const { Pool } = require('pg');
const bcrypt = require('bcryptjs');

const PORT = Number(process.env.PORT || 3000);
const JWT_SECRET = process.env.JWT_SECRET;
const DATABASE_URL = process.env.DATABASE_URL;
const IS_PROD = process.env.NODE_ENV === 'production';
if (!JWT_SECRET || !DATABASE_URL) {
  console.error('Faltan JWT_SECRET o DATABASE_URL. Configura las variables del servicio antes de iniciar.');
  process.exit(1);
}

const pool = new Pool({ connectionString: DATABASE_URL, ssl: IS_PROD ? { rejectUnauthorized: false } : undefined, max: 10 });
const rooms = new Map();
const MAX_BODY = 2 * 1024 * 1024;

async function initDatabase() {
  await pool.query(`CREATE TABLE IF NOT EXISTS players (
    id BIGSERIAL PRIMARY KEY,
    username TEXT NOT NULL,
    username_key TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    save_data JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
  await pool.query('CREATE INDEX IF NOT EXISTS players_updated_at_idx ON players(updated_at DESC)');
}

function json(res, status, data) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  res.end(JSON.stringify(data));
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = ''; let size = 0;
    req.on('data', chunk => { size += chunk.length; if (size > MAX_BODY) { reject(new Error('El cuerpo de la petición es demasiado grande')); req.destroy(); } else body += chunk; });
    req.on('end', () => { try { resolve(body ? JSON.parse(body) : {}); } catch { reject(new Error('JSON no válido')); } });
    req.on('error', reject);
  });
}
function signToken(player) {
  const payload = Buffer.from(JSON.stringify({ sub: String(player.id), username: player.username, exp: Date.now() + 30 * 24 * 60 * 60 * 1000 })).toString('base64url');
  const signature = crypto.createHmac('sha256', JWT_SECRET).update(payload).digest('base64url');
  return `${payload}.${signature}`;
}
function auth(req) {
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  const [payload, signature] = token.split('.');
  if (!payload || !signature) return null;
  const expected = crypto.createHmac('sha256', JWT_SECRET).update(payload).digest();
  let supplied; try { supplied = Buffer.from(signature, 'base64url'); } catch { return null; }
  if (expected.length !== supplied.length || !crypto.timingSafeEqual(expected, supplied)) return null;
  try { const data = JSON.parse(Buffer.from(payload, 'base64url').toString()); return data.exp > Date.now() ? data : null; } catch { return null; }
}
function cleanSave(input, username) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Datos de partida no válidos');
  const data = JSON.parse(JSON.stringify(input));
  delete data.passwordHash;
  data.profileName = username;
  data.isRegistered = true;
  return data;
}
function mergeBestRecords(incoming, previous) {
  const next = cleanSave(incoming, previous.profileName);
  const old = previous.save_data || {};
  next.bestByDifficulty = next.bestByDifficulty && typeof next.bestByDifficulty === 'object' ? next.bestByDifficulty : {};
  for (const [diff, record] of Object.entries(old.bestByDifficulty || {})) {
    const current = next.bestByDifficulty[diff];
    if (!current || Number(record?.survivalSec || 0) > Number(current?.survivalSec || 0)) next.bestByDifficulty[diff] = record;
  }
  next.bestSurvivalSec = Math.max(Number(next.bestSurvivalSec || 0), Number(old.bestSurvivalSec || 0));
  next.bestWave = Math.max(Number(next.bestWave || 1), Number(old.bestWave || 1));
  return next;
}

async function handleApi(req, res, url) {
  if (req.method === 'GET' && url.pathname === '/api/health') {
    await pool.query('SELECT 1');
    return json(res, 200, { status: 'ok', database: 'connected' });
  }
  if (req.method === 'POST' && ['/api/auth/register', '/api/auth/migrate'].includes(url.pathname)) {
    const body = await readBody(req);
    const username = String(body.username || '').trim().slice(0, 18);
    const password = String(body.password || '');
    if (!/^[\p{L}\p{N}_ -]{3,18}$/u.test(username)) return json(res, 400, { error: 'El usuario debe tener entre 3 y 18 caracteres.' });
    if (password.length < 8) return json(res, 400, { error: 'La contraseña debe tener al menos 8 caracteres.' });
    const key = username.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    const saveData = cleanSave(body.saveData || { profileName: username }, username);
    const hash = await bcrypt.hash(password, 12);
    try {
      const result = await pool.query('INSERT INTO players(username, username_key, password_hash, save_data) VALUES($1,$2,$3,$4) RETURNING id, username, save_data', [username, key, hash, saveData]);
      const player = result.rows[0];
      return json(res, 201, { token: signToken(player), player: { username: player.username, saveData: player.save_data } });
    } catch (e) {
      if (e.code === '23505') return json(res, 409, { error: 'Ese nombre de usuario ya está registrado. Inicia sesión.' });
      throw e;
    }
  }
  if (req.method === 'POST' && url.pathname === '/api/auth/login') {
    const body = await readBody(req);
    const key = String(body.username || '').trim().normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    const result = await pool.query('SELECT id, username, password_hash, save_data FROM players WHERE username_key=$1', [key]);
    const player = result.rows[0];
    if (!player || !(await bcrypt.compare(String(body.password || ''), player.password_hash))) return json(res, 401, { error: 'Usuario o contraseña incorrectos.' });
    return json(res, 200, { token: signToken(player), player: { username: player.username, saveData: player.save_data } });
  }
  if (req.method === 'GET' && url.pathname === '/api/me') {
    const session = auth(req); if (!session) return json(res, 401, { error: 'Sesión caducada. Inicia sesión de nuevo.' });
    const result = await pool.query('SELECT username, save_data FROM players WHERE id=$1', [session.sub]);
    if (!result.rows[0]) return json(res, 401, { error: 'Cuenta no encontrada.' });
    return json(res, 200, { player: { username: result.rows[0].username, saveData: result.rows[0].save_data } });
  }
  if (req.method === 'PUT' && url.pathname === '/api/me/save') {
    const session = auth(req); if (!session) return json(res, 401, { error: 'Sesión caducada.' });
    const body = await readBody(req);
    const found = await pool.query('SELECT username, save_data FROM players WHERE id=$1', [session.sub]);
    if (!found.rows[0]) return json(res, 404, { error: 'Cuenta no encontrada.' });
    const merged = mergeBestRecords(body.saveData, { profileName: found.rows[0].username, save_data: found.rows[0].save_data });
    await pool.query('UPDATE players SET save_data=$1, updated_at=NOW() WHERE id=$2', [merged, session.sub]);
    return json(res, 200, { ok: true });
  }
  if (req.method === 'GET' && url.pathname === '/api/leaderboard') {
    const diff = String(url.searchParams.get('difficulty') || 'facil').slice(0, 32);
    const result = await pool.query(`SELECT username,
      COALESCE(NULLIF(save_data #>> ARRAY['bestByDifficulty',$1,'survivalSec'], '')::int, 0) AS survival_sec,
      COALESCE(NULLIF(save_data #>> ARRAY['bestByDifficulty',$1,'wave'], '')::int, 1) AS wave,
      COALESCE(NULLIF(save_data #>> ARRAY['bestByDifficulty',$1,'updatedAt'], '')::bigint, 0) AS updated_at
      FROM players
      WHERE COALESCE(NULLIF(save_data #>> ARRAY['bestByDifficulty',$1,'survivalSec'], '')::int, 0) > 0
      ORDER BY survival_sec DESC, wave DESC, updated_at ASC LIMIT 10`, [diff]);
    return json(res, 200, { entries: result.rows.map(r => ({ username:r.username, difficultyId:diff, survivalSec:Number(r.survival_sec), wave:Number(r.wave), updatedAt:Number(r.updated_at) })) });
  }
  return json(res, 404, { error: 'Ruta API no encontrada.' });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  if (url.pathname.startsWith('/api/')) {
    try { await handleApi(req, res, url); } catch (err) { console.error(err); if (!res.headersSent) json(res, 500, { error: 'Error interno del servidor.' }); }
    return;
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { error: 'Método no permitido.' });
  const requested = url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname);
  const file = path.resolve(__dirname, `.${requested}`);
  if (!file.startsWith(__dirname + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return json(res, 404, { error: 'Archivo no encontrado.' });
  const types = { '.html':'text/html; charset=utf-8', '.js':'text/javascript; charset=utf-8', '.css':'text/css; charset=utf-8', '.png':'image/png', '.jpg':'image/jpeg', '.svg':'image/svg+xml', '.ico':'image/x-icon' };
  res.writeHead(200, { 'content-type': types[path.extname(file)] || 'application/octet-stream', 'x-content-type-options':'nosniff' });
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(file).pipe(res);
});

function send(ws, data) { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(data)); }
function leave(ws) { const code=ws.roomCode; if(!code)return; const room=rooms.get(code); ws.roomCode=null; if(!room)return; room.delete(ws); for(const peer of room)send(peer,{type:'peer-left'}); if(!room.size)rooms.delete(code); }
function makeCode(){return crypto.randomBytes(3).toString('hex').toUpperCase();}
const wss = new WebSocketServer({ server });
wss.on('connection', ws => {
  ws.on('message', raw => {
    let msg; try { msg=JSON.parse(raw.toString()); } catch { return send(ws,{type:'error',message:'Mensaje no válido'}); }
    if(!msg || typeof msg.type!=='string')return;
    if(msg.type==='create-room'){leave(ws);let code;do{code=makeCode();}while(rooms.has(code));rooms.set(code,new Set([ws]));ws.roomCode=code;return send(ws,{type:'room-created',code,player:1});}
    if(msg.type==='join-room'){const code=String(msg.code||'').trim().toUpperCase();const room=rooms.get(code);if(!room)return send(ws,{type:'error',message:'La sala no existe'});if(room.size>=2)return send(ws,{type:'error',message:'La sala está completa'});leave(ws);room.add(ws);ws.roomCode=code;send(ws,{type:'room-joined',code,player:2});for(const peer of room)if(peer!==ws)send(peer,{type:'peer-joined'});return;}
    if(msg.type==='leave-room')return leave(ws);
    if(msg.type==='game-state'||msg.type==='game-action'){const room=rooms.get(ws.roomCode);if(!room)return send(ws,{type:'error',message:'No estás en una sala'});for(const peer of room)if(peer!==ws)send(peer,{type:msg.type,from:'peer',payload:msg.payload});}
  });
  ws.on('close',()=>leave(ws));ws.on('error',()=>leave(ws));
});

initDatabase().then(() => server.listen(PORT, '0.0.0.0', () => console.log(`Clash Survivor listo en puerto ${PORT}`))).catch(err => { console.error('No se pudo iniciar PostgreSQL:', err); process.exit(1); });