use super::*;

#[derive(Component)]
struct Maze {
    seed: i64,
    column: i64,
    key: i64,
    rows: [i64; 8],
    cell: i64,
    held: bool,
    bot: bool,
}

pub fn install(app: &mut App, plan: &Value) {
    let seed = plan["seed"].as_i64().unwrap();
    assert_eq!(env::var("DUNGEON_SEED").unwrap(), seed.to_string());
    let column = 3 + seed % 4;
    let flag = |k| env::var(k).as_deref() == Ok("1");
    let key = if flag("DUNGEON_NO_KEY") {
        -1
    } else {
        16 + column
    };
    let rows = [
        0,
        2 | (1 << (2 * (column - 1))),
        0,
        1 << (2 * column),
        0,
        0,
        0,
        0,
    ];
    app.world_mut().spawn(Maze {
        seed,
        column,
        key,
        rows,
        cell: 0,
        held: false,
        bot: flag("DUNGEON_BOT"),
    });
    app.add_systems(Update, step);
}

fn step(t: Res<Tick>, mut m: Single<&mut Maze>, mut out: ResMut<Observation>) {
    let x = m.cell % 8;
    let direction = if t.frame == 1 || m.cell == 9 {
        0
    } else if !m.bot {
        ["left", "right", "up", "down"]
            .iter()
            .position(|b| t.held(b))
            .map_or(0, |i| i + 1)
    } else if m.held {
        if x > 1 { 1 } else { 3 }
    } else if x < m.column {
        2
    } else {
        4
    };
    let (dx, dy) = [(0, 0), (-1, 0), (1, 0), (0, -1), (0, 1)][direction];
    let (nx, ny) = (x + dx, m.cell / 8 + dy);
    let dest = nx + 8 * ny;
    if (0..8).contains(&nx)
        && (0..8).contains(&ny)
        && (m.rows[ny as usize] >> (2 * nx)) & 3 == 0
        && (dest != 9 || m.held)
    {
        m.cell = dest;
        if dest == m.key {
            m.held = true;
        }
    }
    out.0 = json!({"game.seed":m.seed,"game.start":0,"game.key":m.key,"game.exit":9,"game.cell":m.cell,
        "game.move":direction,"game.held":m.held as i64,"game.won":(m.cell==9) as i64});
    for (i, row) in m.rows.iter().enumerate() {
        out.0[format!("game.row{i}")] = json!(row);
    }
}
