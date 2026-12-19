#!/usr/bin/env node
// cwrelay: the room relay cartwheel's cw_net_relay_new transport talks to.
// A WebSocket server (RFC 6455, no dependencies): every URL path is a room;
// the relay gives each member a slot (the lowest free one), tells it its slot
// and who else is there, and forwards datagrams between members. Spatial
// rooms optionally use server-side simulation with --authority.
//
//   server -> client  [0xFF 'W' slot count]  welcome: you are `slot`
//                     [0xFF 'J' slot]        a member joined
//                     [0xFF 'L' slot]        a member left
//                     [src_slot ...payload]  a datagram from src_slot
//   client -> server  [dst_slot ...payload]  to one member (0xFE = every other member)
//
//   node tools/cwrelay.mjs [--port 47731] [--host 127.0.0.1] [--slots 8] [--verbose]
//   --match with --resume-ms starts with [0xFF 'T'] in both directions.
//   A returning client appends its 16-byte ticket. W (new) and R (resumed)
//   welcomes append a fresh ticket. Tickets never enter peer datagrams.
//   node tools/cwrelay.mjs --match 2 --resume-ms 10000
//   node tools/cwrelay.mjs --world [--slots 5000]   (spatial snapshots, see spatial-world.mjs)
//   import { startRelay } from './cwrelay.mjs'; const r = await startRelay({ port: 0 }); r.port; await r.close();
import { matchmaker } from './matchmaker.mjs';
import { worldAuthority } from './world-authority.mjs';
import { spatialWorld } from './spatial-world.mjs';
import { createServer } from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

function frame(opcode, payload, n = payload.length) {
  const header = n < 126 ? 2 : n < 65536 ? 4 : 10;
  const wire = Buffer.allocUnsafe(header + n);
  wire[0] = 0x80 | opcode;
  wire[1] = header === 2 ? n : header === 4 ? 126 : 127;
  if (header === 4) wire.writeUInt16BE(n, 2);
  if (header === 10) wire.writeBigUInt64BE(BigInt(n), 2);
  payload.copy(wire, header, 0, n);
  return wire;
}

/** Start a relay. Resolves once listening; `port` is the bound port. */
export function startRelay({ region, deployment, port = 47731, host = '127.0.0.1', world = false, match = 0, waitMs = 120000, authority, hz = 30, delta = false, resumeMs = 0, spectators = 0, slots = world ? 5000 : 8, verbose = false } = {}) {
  if (!Number.isInteger(slots) || slots < 1 || slots > (world ? 65535 : 254))
    throw RangeError('invalid slot count');
  if (!Number.isInteger(resumeMs) || resumeMs < 0 || resumeMs > 2147483647 || (resumeMs && !world && !match))
    throw RangeError('resumeMs requires --world or --match and a nonnegative 32-bit duration');
  if (!Number.isInteger(spectators) || spectators < 0 || spectators > 65535 || (spectators && !world))
    throw RangeError('spectators requires --world and 0..65535 camera slots');
  if (delta && !world) throw RangeError('delta requires --world');
  if (authority !== undefined && (!world || typeof authority !== 'function'))
    throw TypeError('authority requires --world or --match and a game factory');
  if (!Number.isInteger(hz) || hz < 1 || hz > 120) throw RangeError('hz must be 1..120');
  if (match !== 0 && (world || !Number.isInteger(match) || match < 2 || match > Math.min(slots, 8)))
    throw RangeError('match requires a mesh relay and 2..8 players within slot capacity');
  if (!Number.isInteger(waitMs) || waitMs < 1 || waitMs > 2147483647)
    throw RangeError('waitMs must be a positive 32-bit duration');
  if (region!==undefined || deployment!==undefined) {
    for (const label of [region,deployment])
      if (typeof label!=='string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(label))
        throw TypeError('Use both --region and --deployment with short names');
  }
  let draining=false;
  const waiting=new Set();
  const wait = match ? matchmaker(match) : null;
  let nextId = 1, closing = false;
  const pending = new Set();
  // World packets are immutable. All recipients can share the same frame.
  const frames = new WeakMap();
  const corked = new Set();
  function flush() {
    for (const socket of corked) socket.uncork();
    corked.clear();
  }
  const ticketBytes = 16; // CW_WORLD_TICKET_BYTES
  const matches = new Map(); // private ticket -> pool and started room
  function notifyLeave(room, slot) {
    for (const other of room.values())
      if (other.slot !== slot) other.send?.(Buffer.from([0xff, 0x4c, slot]));
  }
  function expire(path, room, player) {
    clearTimeout(player.timer);
    room.delete(player.slot);
    if (player.spectator) room.spectators--;
    else room.authority?.leave(player);
    if (player.ticket) room.tickets.delete(player.ticket.toString('hex'));
    if (match && player.ticket) matches.delete(player.ticket.toString('hex'));
    stats.left++;
    if (world) room.spatial.leave(player);
    else if (player.socket) notifyLeave(room, player.slot);
    if (!room.size) rooms.delete(path);
    log(`${path}: slot ${player.slot} left`);
  }
  function failRoom(path, room, error) {
    console.error('cwrelay: authority error', path, error);
    for (const player of room.values()) {
      player.socket?.destroy();
      expire(path, room, player);
    }
  }
  const rooms = new Map(); // path -> Map(slot -> client)
  const log = (...a) => { if (verbose) console.error('cwrelay:', ...a); };
  const stats = { joined: 0, left: 0, forwarded: 0, bytes: 0 };
  if (resumeMs) stats.resumed = 0;
  function readiness() {
    return {version:1,region,deployment,mode:authority?'authority':world?'world':match?'match':'mesh',
      players:match || slots,rooms:rooms.size,pending:pending.size,draining,
      ready:!closing && !draining && pending.size<65535 && (!world || nextId<=0xffffffff)};
  }
  function drainRelay() {
    draining=true;
    for (const socket of waiting) socket.destroy();
  }
  const server = createServer((req,res) => {
    if (region && req.method==='GET' && req.url==='/.well-known/cartwheel-relay') {
      const info=readiness(), body=JSON.stringify(info);
      res.writeHead(info.ready?200:503,{'content-type':'application/json','cache-control':'no-store',
        'content-length':Buffer.byteLength(body)});
      return res.end(body);
    }
    res.statusCode=426;
    res.end('cwrelay: WebSocket only\n');
  });
  server.on('upgrade', (req, socket) => {
    const key = req.headers['sec-websocket-key'];
    if (!key || (req.headers.upgrade || '').toLowerCase() !== 'websocket') { socket.destroy(); return; }
    const [pool, query] = (req.url || '/').split('?', 2);
    let path = pool, lobby;
    const params = (world || match) && query ? new URLSearchParams(query) : null;
    const spectator = world && params?.get('spectate') === '1';
    const compact = world && params?.get('batch') === '2';
    const batch = compact || (world && params?.get('batch') === '1');
    // Resolve the room at admission. It can disappear during the handshake.
    let room, client, slot;
    const full = () => {
      const current = rooms.get(path);
      const cameras = current?.spectators ?? 0;
      return (spectator ? cameras >= spectators : (current?.size ?? 0) - cameras >= slots) ||
        (world && nextId > 0xffffffff);
    };
    if (closing || (draining && !resumeMs) || ((resumeMs || match) ? pending.size >= 65535 : full())) {
      socket.end('HTTP/1.1 503 Room Full\r\n\r\n'); return;
    }
    const accept = createHash('sha1').update(key + GUID).digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    socket.setNoDelay(true);
    function transmit(bytes, groupLength) {
      if (socket.destroyed) return;
      if (socket.writableLength > 1024 * 1024) return socket.destroy();
      if (!world) return socket.write(frame(2, bytes));
      // A group assembled for one socket has no other recipients.
      // Copy just its occupied bytes before the staging buffer is reused.
      if (groupLength !== undefined) return writeWire(frame(2, bytes, groupLength));
      let wire = frames.get(bytes);
      if (!wire) {
        wire = frame(2, bytes);
        frames.set(bytes, wire);
      }
      writeWire(wire);
    }
    function writeWire(wire) {
      // Group writes within one event-loop turn. Keep each WebSocket
      // message intact, including every intervening update and leave.
      if (!corked.has(socket)) {
        if (!corked.size) setImmediate(flush);
        corked.add(socket);
        socket.cork();
      }
      socket.write(wire);
      if (socket.writableLength >= 65536) {
        corked.delete(socket);
        socket.uncork();
      }
    }
    // Opt-in clients receive ordered groups. Handshakes and synchronization
    // markers always follow any outstanding data in their own messages.
    let first, buffer, used = 1, stride = 0, scheduled = false;
    function drain() {
      if (!first) return;
      if (used === 1) transmit(first);
      else transmit(buffer, used);
      first = null;
      stride = 0;
      used = 1;
    }
    function append(bytes) {
      buffer.writeUInt16LE(bytes.length, used);
      buffer.set(bytes, used + 2);
      used += bytes.length + 2;
    }
    function appendBody(bytes) {
      // Copy directly without allocating a subarray per recipient. The kind
      // overlaps the preceding byte, which belongs to the previous body.
      const saved = buffer[used - 1];
      buffer.set(bytes, used - 1);
      buffer[used - 1] = saved;
      used += stride;
    }
    function enqueue(bytes) {
      const kind = bytes[0];
      if ((kind !== 1 && kind !== 2 && kind !== 7 && kind !== 10) || bytes.length > 1190) {
        drain();
        return transmit(bytes);
      }
      // A compact group shares one kind and stride. Keep IDs and the
      // complete span metadata so deltas can differ for each sender.
      if (stride) {
        if (kind === first[0] && bytes.length === first.length && used + stride <= 1200) {
          appendBody(bytes);
          return;
        }
        drain();
      }
      if (compact && first && used === 1 && (kind === 1 || kind === 7) &&
          first[0] === kind && first.length === bytes.length && 3 + 2 * (bytes.length - 1) <= 1200) {
        stride = bytes.length - 1;
        buffer ??= Buffer.allocUnsafe(1200);
        buffer[0] = kind === 1 ? 12 : 13;
        buffer.writeUInt16LE(stride, 1);
        used = 3;
        appendBody(first);
        appendBody(bytes);
        return;
      }
      if (first && used + (used === 1 ? first.length + 2 : 0) + bytes.length + 2 > 1200)
        drain();
      if (!first) {
        first = bytes;
        if (!scheduled) {
          scheduled = true;
          setImmediate(() => { scheduled = false; drain(); });
        }
        return;
      }
      if (used === 1) {
        buffer ??= Buffer.allocUnsafe(1200);
        buffer[0] = 11;
        append(first);
      }
      append(bytes);
    }
    const send = batch ? enqueue : transmit;
    let deadline;
    function finishHandshake() {
      clearTimeout(deadline);
      pending.delete(socket);
      waiting.delete(socket);
    }
    function admit(request) {
      finishHandshake();
      room = rooms.get(path);
      const returning = request?.length === ticketBytes;
      if (returning) {
        const key = request.toString('hex');
        const saved = room?.tickets.get(key);
        if (!saved || saved.spectator !== spectator || saved.socket || performance.now() >= saved.until) return socket.destroy();
        clearTimeout(saved.timer);
        saved.timer = null;
        room.tickets.delete(key);
        if (match) matches.delete(key);
        client = saved;
        slot = client.slot;
        stats.resumed++;
      } else {
        if (draining || (request && (request.length !== 1 || request[0] !== 0)) || full()) return socket.destroy();
        if (!room) {
          room = new Map();
          room.spectators = 0;
          if (world) room.spatial = spatialWorld(stats, delta);
          if (authority) {
            try { room.authority = worldAuthority(authority(), room.spatial, hz); }
            catch (error) { failRoom(path, room, error); return socket.destroy(); }
          }
          if (resumeMs) room.tickets = new Map();
          rooms.set(path, room);
        }
        slot = world ? nextId++ : 0;
        if (!world) while (room.has(slot)) slot++;
        client = { slot, spectator };
        if (spectator) room.spectators++;
        stats.joined++;
      }
      client.socket = socket;
      client.send = send;
      client.compact = compact;
      if (resumeMs) {
        client.ticket = randomBytes(ticketBytes);
        const key = client.ticket.toString('hex');
        room.tickets.set(key, client);
        if (match) matches.set(key, {pool, path});
      }
      if (world) {
        room.set(slot, client);
        try {
          room.spatial.join(client, returning, room.authority);
          if (authority && !spectator && !returning) room.authority.join(client);
        } catch (error) { return failRoom(path, room, error); }
      } else {
        room.set(slot, client);
        let active = 0;
        for (const peer of room.values()) if (peer.socket) active++;
        const welcome = Buffer.from([0xff, returning ? 0x52 : 0x57, slot, active]);
        send(resumeMs ? Buffer.concat([welcome, client.ticket]) : welcome);
        for (const [s, other] of room) {
          if (s === slot || !other.socket) continue;
          send(Buffer.from([0xff, 0x4a, s]));
          other.send(Buffer.from([0xff, 0x4a, slot]));
        }
      }
      log(`${path}: slot ${slot} connected (${room.size} in the room)`);
    }
    function queue() {
      if (draining) return socket.destroy();
      waiting.add(socket);
      clearTimeout(deadline);
      pending.add(socket);
      deadline = setTimeout(() => {
        lobby.cancel();
        socket.destroy();
      }, waitMs);
      lobby = wait(pool, send, name => {
        path = name;
        admit();
      }, params?.get('ready') !== '0');
      if (!lobby) socket.destroy();
    }
    if (resumeMs) {
      pending.add(socket);
      deadline = setTimeout(() => socket.destroy(), 5000);
      send(Buffer.from(match ? [0xff, 0x54] : [3, 0, 0, 0, 0]));
    } else if (match) queue();
    else admit();

    let buf = Buffer.alloc(0), parts = [], size = 0;
    const leave = () => {
      if (!client) lobby?.cancel();
      finishHandshake();
      if (!client || client.socket !== socket || room.get(slot) !== client) return;
      if (!resumeMs || closing) return expire(path, room, client);
      if (match) notifyLeave(room, slot);
      // Keep the same object in the cell index, without retaining the old transport.
      if (!spectator) room.authority?.disconnect(client);
      client.socket = client.send = null;
      client.until = performance.now() + resumeMs;
      client.timer = setTimeout(expire, resumeMs, path, room, client);
    };
    // An upgraded socket can stay half open on EOF without a close frame.
    socket.on('end', () => { leave(); socket.end(); });
    socket.on('close', leave);
    socket.on('error', leave);
    socket.on('data', (chunk) => {
      if (closing || socket.destroyed || (client ? client.socket !== socket : !pending.has(socket))) return;
      buf = Buffer.concat([buf, chunk]);
      for (;;) {
        if (buf.length < 2) return;
        const fin = buf[0] & 0x80, op = buf[0] & 15, masked = buf[1] & 0x80;
        let len = buf[1] & 127, at = 2;
        if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); at = 4; }
        else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); at = 10; }
        if (len > (op >= 8 ? 125 : (world ? 1195 : 1201) - size)) return socket.destroy();
        const maskAt = at;
        if (masked) at += 4;
        if (buf.length < at + len) return;
        const payload = Buffer.from(buf.subarray(at, at + len));
        if (masked) for (let i = 0; i < len; i++) payload[i] ^= buf[maskAt + (i & 3)];
        buf = buf.subarray(at + len);
        if (op === 8) { socket.end(frame(8, Buffer.alloc(0))); leave(); return; }
        if (op === 9) { socket.write(frame(10, payload)); continue; }
        if (op === 10) continue;
        if (parts.length >= 128) return socket.destroy();
        size += len;
        parts.push(payload);
        if (!fin) continue;
        const msg = Buffer.concat(parts);
        parts = [];
        size = 0;
        if (world) {
          if (!client) admit(msg);
          else if (authority && !spectator) room.authority.input(client, msg);
          else room.spatial.update(client, msg);
          if (socket.destroyed) return;
          continue;
        }
        if (!client && !lobby && match && resumeMs) {
          if (msg[0] !== 0xff || msg[1] !== 0x54) return socket.destroy();
          if (msg.length === 2) queue();
          else {
            if (msg.length !== 2 + ticketBytes) return socket.destroy();
            const ticket = msg.subarray(2);
            const saved = matches.get(ticket.toString('hex'));
            if (!saved || saved.pool !== pool) return socket.destroy();
            path = saved.path;
            admit(ticket);
          }
          if (socket.destroyed) return;
          continue;
        }
        if (!client) {
          if (msg.length !== 3 || msg[0] !== 0xff || msg[1] !== 0x52 || msg[2] > 1) {
            lobby.cancel();
            return socket.destroy();
          }
          lobby.set(!!msg[2]);
          continue;
        }
        if (msg.length < 1) continue;
        const dst = msg[0], out = Buffer.concat([Buffer.from([slot]), msg.subarray(1)]);
        for (const [s, other] of room) {
          if (s === slot || !other.socket || (dst !== 0xfe && dst !== s)) continue;
          other.send(out);
          stats.forwarded++;
          stats.bytes += out.length;
        }
      }
    });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      // Accumulate fractional milliseconds. Bound catch-up after a long stall.
      const period = 1000 / hz;
      let due = performance.now() + period, timer;
      function advance() {
        const now = performance.now();
        for (let n = 0; due <= now && n < 4; n++, due += period) {
          for (const [path, room] of rooms) {
            try { room.authority.step(); }
            catch (error) { failRoom(path, room, error); }
          }
        }
        if (due <= now) due = now + period;
        timer = setTimeout(advance, Math.max(1, due - performance.now()));
      }
      if (authority) timer = setTimeout(advance, period);
      const r = {
        port: server.address().port,
        stats,
        rooms,
        readiness,
        drain:drainRelay,
        close: () => new Promise((res) => {
          closing = true;
          clearTimeout(timer);
          for (const socket of pending) socket.destroy();
          for (const [path, room] of rooms) for (const c of room.values()) {
            if (c.socket) c.socket.destroy();
            else expire(path, room, c);
          }
          server.close(() => res());
        }),
      };
      log(`listening on ws://${host}:${r.port}/<room>`);
      resolve(r);
    });
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2);
  const opt = (name, def) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : def);
  for (const flag of ['--region','--deployment'])
    if (argv.includes(flag) && !opt(flag)) throw TypeError('Missing value for '+flag);
  let authority;
  if (argv.includes('--authority')) {
    authority = (await import(pathToFileURL(opt('--authority')).href)).default;
    if (typeof authority !== 'function') throw TypeError('expected default game factory');
  }
  const r = await startRelay({ region:opt('--region'), deployment:opt('--deployment'), authority, match: +opt('--match', 0), waitMs: +opt('--wait-ms', 120000), hz: +opt('--hz', 30), port: +opt('--port', 47731), host: opt('--host', '127.0.0.1'),
    world: argv.includes('--world'), delta: argv.includes('--delta'), resumeMs: +opt('--resume-ms', 0), slots: argv.includes('--slots') ? +opt('--slots') : undefined,
    spectators: +opt('--spectators', 0), verbose: argv.includes('--verbose') });
  if (r.readiness().region && process.platform!=='win32')
    process.on('SIGUSR2',r.drain);
  console.log(`cwrelay: ws://${opt('--host', '127.0.0.1')}:${r.port}/<room>`);
}
