use super::*;

#[derive(Component)]
struct Board {
    pieces: [usize; 2],
    turn: usize,
    scores: [usize; 2],
    cursor: usize,
}

pub fn install(app: &mut App, plan: &Value) {
    let save = plan["env"]["PLACEMENT_SAVE"]
        .as_str()
        .filter(|s| !s.is_empty())
        .map(|path| fs::read_to_string(path).unwrap())
        .unwrap_or_else(|| "0 0 1 0 0 0".to_owned());
    let values: Vec<usize> = save
        .split_whitespace()
        .map(|v| v.parse().unwrap())
        .collect();
    let [a, b, turn, x, y, cursor] = values.try_into().unwrap();
    app.world_mut().spawn(Board {
        pieces: [a, b],
        turn: turn - 1,
        scores: [x, y],
        cursor,
    });
    app.add_systems(Update, step);
}

fn step(t: Res<Tick>, mut board: Single<&mut Board>, mut out: ResMut<Observation>) {
    let b = &mut **board;
    if t.pressed("left") {
        b.cursor = b.cursor.saturating_sub(1);
    }
    if t.pressed("right") {
        b.cursor = (b.cursor + 1).min(8);
    }
    let bit = 1 << b.cursor;
    if t.pressed("south") && (b.pieces[0] | b.pieces[1]) & bit == 0 {
        b.pieces[b.turn] |= bit;
        b.scores[b.turn] += b.cursor + 1;
        b.turn ^= 1;
    }
    out.0 = json!({"game.p1":b.pieces[0],"game.p2":b.pieces[1],"game.turn":b.turn+1,
        "game.score1":b.scores[0],"game.score2":b.scores[1],"game.cursor":b.cursor});
}
