// A path names a waiting pool. Only the operator chooses the match size.
// Ready order decides slots, and a started match is never backfilled.
export function matchmaker(size) {
  const pools = new Map();
  let serial = 0;
  return function wait(path, send, start, ready) {
    let pool = pools.get(path);
    if (!pool) {
      pool = { waiting:new Set(), ready:new Set() };
      pools.set(path, pool);
    }
    if (pool.waiting.size >= 64) return null;
    const entry = {send,start};
    pool.waiting.add(entry);
    function update() {
      if (pool.ready.size === size) {
        const room = path + '#' + ++serial;
        const members = Array.from(pool.ready);
        pool.ready.clear();
        for (const peer of members) {
          pool.waiting.delete(peer);
          peer.start(room);
        }
      }
      if (!pool.waiting.size) pools.delete(path);
      for (const peer of pool.waiting)
        peer.send(Buffer.from([0xff, 0x51, pool.waiting.size, pool.ready.size, size, +pool.ready.has(peer)]));
    }
    if (ready) pool.ready.add(entry);
    update();
    return {
      set(value) {
        if (!pool.waiting.has(entry) || value === pool.ready.has(entry)) return;
        if (value) pool.ready.add(entry);
        else pool.ready.delete(entry);
        update();
      },
      cancel() {
        if (!pool.waiting.delete(entry)) return;
        pool.ready.delete(entry);
        update();
      },
    };
  };
}
