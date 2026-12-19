// Trusted synchronous game rules, one instance per room. Only the relay
// handles identity, command sequencing, disconnects and serialization.
export function worldAuthority(game, spatial, hz) {
  const entries = new Map();
  let tick = 0;
  function publish(entry, consumed) {
    const { player, state: { x, y, data = Buffer.alloc(0) } } = entry;
    if (![x, y].every(v => Number.isInteger(v) && v >= -32768 && v <= 32767) ||
        !(data instanceof Uint8Array) || data.length > 1183)
      throw RangeError('invalid authoritative state');
    const changed = x !== player.x || y !== player.y || !player.state.subarray(9).equals(data);
    if (changed) {
      const snapshot = Buffer.allocUnsafe(4 + data.length);
      snapshot.writeInt16LE(x);
      snapshot.writeInt16LE(y, 2);
      snapshot.set(data, 4);
      spatial.update(player, snapshot);
    }
    if (changed || consumed) self(entry);
  }
  function self({ player, sequence }) {
    if (!player.send) return;
    const packet = Buffer.allocUnsafe(player.state.length + 8);
    packet[0] = 10;
    player.state.copy(packet, 1, 1, 9);
    packet.writeUInt32LE(tick, 9);
    packet.writeUInt32LE(sequence, 13);
    player.state.copy(packet, 17, 9);
    spatial.self(player,packet);
  }
  return {
    join(player) {
      const entry = { player, state: game.spawn(player.slot), sequence: 0, pending: null };
      entries.set(player.slot, entry);
      publish(entry, false);
    },
    restore(player) { self(entries.get(player.slot)); },
    disconnect(player) { entries.get(player.slot).pending = null; },
    leave(player) { entries.delete(player.slot); },
    input(player, msg) {
      if (msg.length < 5 || msg.length > 261 || msg[0] !== 0x49) return player.socket.destroy();
      const entry = entries.get(player.slot);
      const sequence = msg.readUInt32LE(1);
      if (!sequence) return player.socket.destroy();
      if (sequence > (entry.pending?.sequence ?? entry.sequence))
        entry.pending = { sequence, data: msg.subarray(5) };
    },
    step() {
      if (!entries.size) return;
      tick = (tick + 1) >>> 0;
      const players = [];
      for (const [id, entry] of entries)
        players.push({ id, state: entry.state, online: !!entry.player.send, input: entry.pending?.data ?? null });
      if (game.step(players, tick, 1 / hz) !== undefined) throw TypeError('step must be synchronous and return void');
      spatial.beginStep();
      for (const entry of entries.values()) {
        const command = entry.pending;
        if (command) entry.sequence = command.sequence;
        entry.pending = null;
        publish(entry, !!command);
      }
      spatial.endStep();
    },
  };
}
