use super::*;

#[derive(Component)]
struct Player {
    x: i64,
    remaining: i64,
    score: i64,
    active: [bool; 2],
}

pub fn install(app: &mut App, _: &Value) {
    app.world_mut().spawn(Player {
        x: 64,
        remaining: 600,
        score: 0,
        active: [false; 2],
    });
    app.add_systems(Update, step);
}

fn step(t: Res<Tick>, mut player: Single<&mut Player>, mut out: ResMut<Observation>) {
    let p = &mut **player;
    if p.remaining > 0 {
        p.x = (p.x + 4 * (t.held("right") as i64 - t.held("left") as i64)).clamp(16, 624);
        for (i, x) in [192, 448].into_iter().enumerate() {
            let touching = (p.x - x).abs() <= 24;
            if touching && !p.active[i] {
                p.score += 1;
            }
            p.active[i] = touching;
        }
        p.remaining -= 1;
    }
    out.0 = json!({"game.x":p.x,"game.remaining":p.remaining,"game.score":p.score});
}
