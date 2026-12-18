use super::*;

#[derive(Component, Default)]
struct Board {
    x: i32,
    y: i32,
    pieces: [i32; 2],
    turn: usize,
    winner: usize,
}

pub fn install(app: &mut App, _: &Value) {
    app.world_mut().spawn(Board::default());
    app.add_systems(Update, step);
}

fn step(t: Res<Tick>, mut board: Single<&mut Board>, mut out: ResMut<Observation>) {
    let b = &mut **board;
    if t.pressed("east") {
        *b = Board::default();
    }
    if b.winner == 0 {
        b.x = (b.x + t.pressed("right") as i32 - t.pressed("left") as i32).clamp(0, 4);
        b.y = (b.y + t.pressed("down") as i32 - t.pressed("up") as i32).clamp(0, 4);
        let bit = 1 << (b.x + 5 * b.y);
        if t.pressed("south") && (b.pieces[0] | b.pieces[1]) & bit == 0 {
            b.pieces[b.turn] |= bit;
            let win = [(1, 0), (0, 1), (1, 1), (1, -1)].iter().any(|&(dx, dy)| {
                let run = |sign| {
                    (1..=3)
                        .take_while(|i| {
                            let x = b.x + sign * dx * i;
                            let y = b.y + sign * dy * i;
                            (0..5).contains(&x)
                                && (0..5).contains(&y)
                                && b.pieces[b.turn] & (1 << (x + 5 * y)) != 0
                        })
                        .count()
                };
                run(1) + run(-1) >= 3
            });
            if win {
                b.winner = b.turn + 1;
            } else {
                b.turn ^= 1;
            }
        }
    }
    out.0 = json!({"game.p1":b.pieces[0],"game.p2":b.pieces[1],"game.turn":b.turn+1,"game.winner":b.winner,"game.cursor":b.x+5*b.y});
}
