use super::*;
use std::f64::consts::TAU;

#[derive(Component)]
struct Swimmer {
    x: i64,
    depth: i64,
    gate: i64,
}

pub fn install(app: &mut App, _: &Value) {
    app.world_mut().spawn(Swimmer {
        x: -1000,
        depth: 0,
        gate: 0,
    });
    app.add_systems(Update, step);
}

fn step(t: Res<Tick>, mut p: Single<&mut Swimmer>, mut out: ResMut<Observation>) {
    let old = p.x;
    p.x += 50 * (t.held("right") as i64 - t.held("left") as i64);
    let wave = |length: f64| {
        let k = TAU / length;
        (k * p.x as f64 / 1000.0 - (9.81 * k).sqrt() * t.frame as f64 / 60.0).sin()
    };
    let surface = (120.0 * wave(5.0) + 40.0 * wave(2.3)).round() as i64;
    let swimming = p.x >= 0;
    p.depth = if swimming {
        (p.depth + if t.held("south") { 50 } else { -50 }).clamp(0, 1500)
    } else {
        0
    };
    let y = if swimming { surface - p.depth } else { 0 };
    if old < 4000 && p.x >= 4000 && (-2000..=-1000).contains(&y) {
        p.gate += 1;
    }
    out.0 = json!({"game.x":p.x,"game.y":y,"game.surface":surface,"game.swimming":swimming as i64,"game.gate":p.gate});
}
