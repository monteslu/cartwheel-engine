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
  const cells = new Map();
  function neighbors(player, packet) {
    const result = packet ? null : new Set();
    for (let y = player.y - 1; y <= player.y + 1; ++y)
      for (let x = player.x - 1; x <= player.x + 1; ++x) {
        const cell = cells.get(x + ',' + y);
        if (cell) for (const other of cell) if (other !== player) {
          if (packet) deliver(other, packet);
          else result.add(other);
        }
      }
    return result;
  }
  function remove(player) {
    const cell = cells.get(player.key);
    cell.delete(player);
    if (!cell.size) cells.delete(player.key);
  }
  function deliver(player, packet) {
    if (!player.send) return;
    player.send(packet);
    stats.forwarded++;
    stats.bytes += packet.length;
  }
  return {
    join(player, returning) {
      player.gone = message(2, player.slot);
      player.send(message(returning ? 4 : 0, player.slot, player.ticket));
      if (!returning) return;
      if (player.state) {
        player.send(message(5, player.slot, player.state.subarray(5)));
        for (const other of neighbors(player)) deliver(player, other.state);
      }
      player.send(message(6, player.slot));
    },
    update(player, data) {
      if (data.length < 4 || data.length > 1195) return player.socket.destroy();
      const x = data.readInt16LE(0), y = data.readInt16LE(2);
      const key = x + ',' + y;
      const previous = player.state;
      player.state = message(1, player.slot, data);
      // A stationary sender needs no before/after sets.
      if (key === player.key) return neighbors(player, delta ? difference(previous, player.state) : player.state);
      const before = player.key ? neighbors(player) : new Set();
      if (player.key) remove(player);
      player.x = x;
      player.y = y;
      player.key = key;
      if (!cells.has(key)) cells.set(key, new Set());
      cells.get(key).add(player);
      const after = neighbors(player);
      for (const other of before) if (!after.has(other)) {
        deliver(other, player.gone);
        deliver(player, other.gone);
      }
      for (const other of after) {
        if (!before.has(other)) deliver(player, other.state);
        deliver(other, player.state);
      }
    },
    leave(player) {
      if (!player.key) return;
      remove(player);
      neighbors(player, player.gone);
    },
  };
}
