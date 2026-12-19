// Separate protocol from mesh rooms. A player sees the nine cells centered
// on its own. Crossing cell boundaries exchanges the most recent snapshots.
function message(kind, id, state = Buffer.alloc(0)) {
  const bytes = Buffer.allocUnsafe(5 + state.length);
  bytes[0] = kind;
  bytes.writeUInt32LE(id, 1);
  state.copy(bytes, 5);
  return bytes;
}

// On ordered links, every current neighbor has the previous full state.
// Encode one span between the unchanged prefix and suffix, once per sender.
// The relay always retains a complete snapshot for new neighbors and resumes.
function difference(previous, current) {
  if (previous.length !== current.length) return current;
  let first = 9, end = current.length;
  while (first < end && previous[first] === current[first]) first++;
  while (end > first && previous[end - 1] === current[end - 1]) end--;
  if (end - first >= current.length - 9) return current;
  const packet = Buffer.allocUnsafe(9 + end - first);
  packet[0] = 7;
  current.copy(packet, 1, 1, 5);
  packet.writeUInt16LE(first - 9, 5);
  packet.writeUInt16LE(current.length - 9, 7);
  current.copy(packet, 9, first, end);
  return packet;
}

export function spatialWorld(stats, delta = false) {
  // Index cameras separately. They subscribe to players but never observe
  // other cameras or appear in the snapshots delivered on a resume.
  const cells = new Map(), cameras = new Map();
  function nearby(index, player, packet, result) {
    for (let y = player.y - 1; y <= player.y + 1; ++y)
      for (let x = player.x - 1; x <= player.x + 1; ++x) {
        const cell = index.get(x + ',' + y);
        if (cell) for (const other of cell) if (other !== player) {
          if (packet) deliver(other, packet);
          else result.add(other);
        }
      }
  }
  function neighbors(player, packet, includeCameras = false) {
    const result = packet ? null : new Set();
    nearby(cells, player, packet, result);
    if (includeCameras && cameras.size) nearby(cameras, player, packet, result);
    return result;
  }
  // Membership changes by whole cells. Walk departing cells before
  // arrivals, preserving row order, then camera order within each pass.
  // NaN for the old center on spawn makes every cell newly visible.
  function exchange(index, player, cx, cy, otherX, otherY, leaving) {
    for (let y = cy - 1; y <= cy + 1; ++y)
      for (let x = cx - 1; x <= cx + 1; ++x) {
        const overlap = Math.abs(x-otherX) <= 1 && Math.abs(y-otherY) <= 1;
        if (overlap && (leaving || player.spectator)) continue;
        const cell = index.get(x + ',' + y);
        if (cell) for (const other of cell) if (other !== player) {
          if (leaving) {
            if (!player.spectator) deliver(other, player.gone);
            if (!other.spectator) deliver(player, other.gone);
          } else {
            if (!other.spectator && !overlap) deliver(player, other.state);
            if (!player.spectator) deliver(other, player.state);
          }
        }
      }
  }
  function remove(player) {
    const index = player.spectator ? cameras : cells;
    const cell = index.get(player.key);
    cell.delete(player);
    if (!cell.size) index.delete(player.key);
  }
  function deliver(player, packet) {
    if (!player.send) return;
    player.send(packet);
    stats.forwarded++;
    stats.bytes += packet.length;
  }
  // During a synchronous authority step, consecutive stationary updates
  // from the same cell share an audience. Encode one compact packet for
  // everyone except its senders, whose SELF must replace their update
  // at exactly the same point in the ordered stream.
  let collecting=false, group;
  function flushGroup() {
    if (!group) return;
    const {source,items,senders,stride}=group;
    group=null;
    if (items.length===1) {
      const {packet,self}=items[0];
      neighbors(source,packet,true);
      if (self && source.send) source.send(self);
      return;
    }
    const bytes=Buffer.allocUnsafe(3+stride*items.length);
    bytes[0]=items[0].packet[0]===1?12:13;
    bytes.writeUInt16LE(stride,1);
    for(let i=0;i<items.length;i++) items[i].packet.copy(bytes,3+i*stride,1);
    const audience=neighbors(source,null,true);
    audience.add(source);
    for (const peer of audience) {
      if (!peer.send) continue;
      if (peer.compact && !senders.has(peer)) {
        peer.send(bytes);
        stats.forwarded+=items.length;
        stats.bytes+=(stride+1)*items.length;
      } else {
        for(const {player,packet,self} of items) {
          if (peer!==player) deliver(peer,packet);
          else if (self) peer.send(self);
        }
      }
    }
  }
  function stationary(player,packet) {
    const stride=packet.length-1;
    if (group && (group.source.key!==player.key || group.stride!==stride ||
        group.items[0].packet[0]!==packet[0] || 3+stride*(group.items.length+1)>1200))
      flushGroup();
    // Small cells have few recipients outside the sender group. Keep
    // their existing per-link grouping and avoid the extra copy.
    if (!collecting || !player.compact || cells.get(player.key).size<256 || 3+2*stride>1200) {
      flushGroup();
      return neighbors(player,packet,true);
    }
    group??={source:player,items:[],senders:new Set(),stride};
    group.senders.add(player);
    group.items.push({player,packet});
  }
  return {
    beginStep() { collecting=true; },
    endStep() { collecting=false; flushGroup(); },
    self(player,packet) {
      const last=group?.items.at(-1);
      if (last?.player===player) last.self=packet;
      else {
        flushGroup();
        player.send(packet);
      }
    },
    join(player, returning, authority) {
      player.gone = message(2, player.slot);
      player.send(message(returning ? 4 : player.spectator ? 8 : authority ? 9 : 0, player.slot, player.ticket));
      if (!returning) return;
      if (player.state) {
        if (authority && !player.spectator) authority.restore(player);
        else player.send(message(5, player.slot, player.state.subarray(5)));
        for (const other of neighbors(player)) deliver(player, other.state);
      }
      player.send(message(6, player.slot));
    },
    update(player, data) {
      if (data.length < 4 || data.length > 1195 || (player.spectator && data.length !== 4)) return player.socket.destroy();
      const x = data.readInt16LE(0), y = data.readInt16LE(2);
      const key = x + ',' + y;
      const previous = player.state;
      player.state = message(1, player.slot, data);
      // A stationary sender can use the previous state as a delta base.
      if (key === player.key) {
        if (player.spectator) return player.send(message(6, player.slot));
        return stationary(player, delta ? difference(previous, player.state) : player.state);
      }
      flushGroup();
      const oldX = player.key ? player.x : NaN, oldY = player.key ? player.y : NaN;
      if (player.key) remove(player);
      player.x = x;
      player.y = y;
      player.key = key;
      const index = player.spectator ? cameras : cells;
      if (!index.has(key)) index.set(key, new Set());
      index.get(key).add(player);
      const withCameras = !player.spectator && cameras.size;
      if (previous) {
        exchange(cells, player, oldX, oldY, x, y, true);
        if (withCameras) exchange(cameras, player, oldX, oldY, x, y, true);
      }
      exchange(cells, player, x, y, oldX, oldY, false);
      if (withCameras) exchange(cameras, player, x, y, oldX, oldY, false);
      if (player.spectator) player.send(message(6, player.slot));
    },
    leave(player) {
      if (!player.key) return;
      remove(player);
      if (!player.spectator) neighbors(player, player.gone, true);
    },
  };
}
