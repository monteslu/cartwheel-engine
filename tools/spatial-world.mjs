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
  return {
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
      // A stationary sender needs no before/after sets.
      if (key === player.key) {
        if (player.spectator) return player.send(message(6, player.slot));
        return neighbors(player, delta ? difference(previous, player.state) : player.state, true);
      }
      const before = player.key ? neighbors(player, null, !player.spectator) : new Set();
      if (player.key) remove(player);
      player.x = x;
      player.y = y;
      player.key = key;
      const index = player.spectator ? cameras : cells;
      if (!index.has(key)) index.set(key, new Set());
      index.get(key).add(player);
      const after = neighbors(player, null, !player.spectator);
      for (const other of before) if (!after.has(other)) {
        if (!player.spectator) deliver(other, player.gone);
        if (!other.spectator) deliver(player, other.gone);
      }
      for (const other of after) {
        if (!other.spectator && !before.has(other)) deliver(player, other.state);
        if (!player.spectator) deliver(other, player.state);
      }
      if (player.spectator) player.send(message(6, player.slot));
    },
    leave(player) {
      if (!player.key) return;
      remove(player);
      if (!player.spectator) neighbors(player, player.gone, true);
    },
  };
}
