use super::*;

#[derive(Component, Default)]
struct Shot {
    x: i64,
    y: i64,
    speed: i64,
    wall: i64,
}

pub fn install(app: &mut App, _: &Value) {
    app.world_mut().spawn(Shot::default());
    app.add_systems(Update, step);
}

fn step(t: Res<Tick>, mut shot: Single<&mut Shot>, mut out: ResMut<Observation>) {
    let p = &mut **shot;
    if t.frame == 1 {
        p.speed = if t.held("left") { -96 } else { 96 };
        p.x = if p.speed > 0 { 64 } else { 576 };
        p.y = if t.held("right") { 139 } else { 180 };
    }
    if p.wall == 0 {
        p.x += p.speed;
        if (140..=220).contains(&p.y) {
            for id in [1, 2] {
                let start = if id == 1 { 300 } else { 340 };
                if (start..=start + 3).contains(&p.x) {
                    p.wall = id;
                    break;
                }
            }
        }
    }
    out.0 = json!({"game.x":p.x,"game.y":p.y,"game.speed":p.speed,"game.hits":(p.wall!=0) as i64,"game.wall":p.wall,
        "game.step_us":16667,"game.west":300,"game.east":340,"game.width":3,"game.top":140,"game.height":80});
}
