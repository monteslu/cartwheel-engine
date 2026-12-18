use super::*;

#[derive(Component, Default)]
struct Player {
    x: i64,
    y: i64,
    jumps: i64,
    speed: i64,
}

pub fn install(app: &mut App, _: &Value) {
    app.world_mut().spawn(Player::default());
    app.add_systems(Update, step);
}

fn step(tick: Res<Tick>, mut player: Single<&mut Player>, mut out: ResMut<Observation>) {
    if tick.held("right") {
        player.x += 1;
    }
    if tick.held("south") && player.jumps < 2 {
        player.jumps += 1;
        player.speed = 6;
    }
    player.speed -= 1;
    player.y += player.speed;
    let grounded = player.y <= 0 && (player.x <= 7 || player.x >= 21);
    if grounded {
        player.y = 0;
        player.speed = 0;
        player.jumps = 0;
    }
    out.0 = json!({"game.x": player.x, "game.y": player.y,
        "game.grounded": grounded as i64, "game.goal": (grounded && player.x >= 30) as i64});
}
