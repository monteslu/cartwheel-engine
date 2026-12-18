// Browser control. The native starter's ECS system owns all gameplay.
use bevy::prelude::*;
use serde_json::{Value, json};
use wasm_bindgen::prelude::*;

mod game;

#[derive(Resource, Default)]
struct Tick {
    left: bool,
    right: bool,
}

impl Tick {
    fn held(&self, name: &str) -> bool {
        match name {
            "left" => self.left,
            "right" => self.right,
            _ => panic!("Unexpected button"),
        }
    }
}

#[derive(Resource, Default)]
struct Observation(Value);

#[wasm_bindgen]
pub struct Pickup {
    app: App,
    frame: i32,
}

#[wasm_bindgen]
impl Pickup {
    #[wasm_bindgen(constructor)]
    pub fn new() -> Self {
        let mut app = App::new();
        app.init_resource::<Tick>().init_resource::<Observation>();
        game::install(&mut app, &Value::Null);
        Self { app, frame: 0 }
    }

    pub fn step(&mut self, left: bool, right: bool) -> Vec<i32> {
        self.app.insert_resource(Tick { left, right });
        self.app.update();
        self.frame += 1;
        let state = &self.app.world().resource::<Observation>().0;
        let mut row = vec![self.frame];
        for key in ["game.x", "game.remaining", "game.score"] {
            row.push(i32::try_from(state[key].as_i64().unwrap()).unwrap());
        }
        row
    }
}
