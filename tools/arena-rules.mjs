// One move per tick. Players race for a shared pickup. Stable join order
// decides ties. The server owns positions, score and pickup placement.
export default function arena() {
  let target = 2;
  return {
    spawn() { return { x: 0, y: 0, data: Buffer.from([0, target]) }; },
    step(players) {
      let winner;
      for (const { state, input } of players) {
        if (input?.length !== 1) continue;
        switch (input[0]) {
          case 1: state.x = Math.min(4, state.x + 1); break;
          case 2: state.x = Math.max(-4, state.x - 1); break;
          default: continue;
        }
        if (state.x === target) winner ??= state;
      }
      if (winner) {
        winner.data[0] = Math.min(255, winner.data[0] + 1);
        target = -target;
        for (const { state } of players) state.data.writeInt8(target, 1);
      }
    },
  };
}
