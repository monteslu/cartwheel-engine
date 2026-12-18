use bevy::prelude::*;
use serde_json::{Value, json};
use std::{env, fs};

mod game;

#[derive(Resource)]
struct Tick {
    frame: i64,
    buttons: Vec<String>,
    previous: Vec<String>,
}

#[allow(dead_code)]
impl Tick {
    fn held(&self, button: &str) -> bool {
        self.buttons.iter().any(|name| name == button)
    }
    fn pressed(&self, button: &str) -> bool {
        self.held(button) && !self.previous.iter().any(|name| name == button)
    }
}

#[derive(Resource, Default)]
struct Observation(Value);

fn main() {
    let plan: Value =
        serde_json::from_slice(&fs::read(env::args().nth(1).unwrap()).unwrap()).unwrap();
    let fields = plan["fields"].as_array().unwrap();
    let mut events = plan["input"].as_array().unwrap().iter().peekable();
    let mut app = App::new();
    app.insert_resource(Tick {
        frame: 0,
        buttons: vec![],
        previous: vec![],
    });
    app.init_resource::<Observation>();
    game::install(&mut app, &plan);
    for frame in 1..=plan["frames"].as_i64().unwrap() {
        {
            let mut tick = app.world_mut().resource_mut::<Tick>();
            tick.frame = frame;
            tick.previous = tick.buttons.clone();
            if events.peek().is_some_and(|e| e["frame"] == frame) {
                tick.buttons =
                    serde_json::from_value(events.next().unwrap()["buttons"].clone()).unwrap();
            }
        }
        app.update();
        let state = &app.world().resource::<Observation>().0;
        let mut row = vec![frame];
        row.extend(fields.iter().map(|field| {
            state[field.as_str().unwrap()]
                .as_i64()
                .expect("missing integer field")
        }));
        println!("TRACE {}", json!(row));
    }
    assert!(events.next().is_none());
}
