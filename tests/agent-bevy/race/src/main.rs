// A deterministic race control, with one Bevy update per recorded tick.
use bevy::{
    camera::RenderTarget,
    prelude::*,
    render::{
        RenderPlugin,
        render_resource::TextureFormat,
        view::screenshot::{Screenshot, save_to_disk},
    },
    window::ExitCondition,
};
use serde_json::{Value, json};
use std::{env, fs, path::PathBuf};

#[derive(Resource)]
struct Race {
    frame: i64,
    countdown: i64,
    hold: i64,
    progress: [i64; 8],
    finish: [i64; 8],
}

fn step(mut race: ResMut<Race>) {
    race.frame += 1;
    if race.countdown > 0 {
        race.countdown -= 1;
        return;
    }
    for i in 0..8 {
        if race.hold == i as i64 || race.finish[i] != 0 {
            continue;
        }
        let speed = 5 + i as i64;
        race.progress[i] = (race.progress[i] + speed).min(600);
        if race.progress[i] == 600 {
            race.finish[i] = race.frame;
        }
    }
}

const COLORS: [u32; 8] = [
    0x60ebcc, 0xfaad44, 0xff668c, 0x90c4ff, 0xb999ff, 0xbbe761, 0xf78051, 0x65d7ff,
];
const NAMES: [&str; 8] = ["Reed", "Rye", "Rose", "Lake", "Iris", "Fern", "Clay", "Sky"];

fn color(rgb: u32) -> Color {
    Color::srgb_u8((rgb >> 16) as u8, (rgb >> 8) as u8, rgb as u8)
}

#[derive(Component)]
struct Car(usize);
#[derive(Component)]
struct Line(usize);

fn setup(
    mut commands: Commands,
    mut meshes: ResMut<Assets<Mesh>>,
    mut materials: ResMut<Assets<ColorMaterial>>,
) {
    let center = Vec3::new(-165., 0., 0.);
    let mut ring = |inner, outer, z, rgb| {
        commands.spawn((
            Mesh2d(meshes.add(Annulus::new(inner, outer).mesh().resolution(192))),
            MeshMaterial2d(materials.add(color(rgb))),
            Transform::from_translation(center + Vec3::Z * z),
        ));
    };
    ring(101., 233., 0., 0x1d3044);
    for i in 0..=8 {
        let r = 103. + 16. * i as f32;
        ring(r - 0.6, r + 0.6, 1., 0x466079);
    }
    commands.spawn((
        Sprite::from_color(color(0xe4fbff), Vec2::new(3., 128.)),
        Transform::from_xyz(-165., 167., 2.),
    ));
    for (i, rgb) in COLORS.iter().enumerate() {
        commands.spawn((
            Car(i),
            Mesh2d(meshes.add(Circle::new(7.))),
            MeshMaterial2d(materials.add(color(*rgb))),
            Transform::default(),
        ));
    }
    for i in 0..12 {
        let (x, y, size) = match i {
            8 => (-165., 25., 16.),
            9 => (-165., -10., 33.),
            10 => (267., 197., 27.),
            11 => (267., -203., 15.),
            _ => (267., 138. - i as f32 * 42., 21.),
        };
        commands.spawn((
            Line(i),
            Text2d::new(""),
            TextFont {
                font_size: FontSize::Px(size),
                ..default()
            },
            TextColor(Color::WHITE),
            Transform::from_xyz(x, y, 5.),
        ));
    }
}

fn draw(
    race: Res<Race>,
    mut cars: Query<(&Car, &mut Transform)>,
    mut lines: Query<(&Line, &mut Text2d, &mut TextColor)>,
) {
    for (car, mut transform) in &mut cars {
        let angle = std::f32::consts::TAU * race.progress[car.0] as f32 / 600.;
        let r = 111. + 16. * car.0 as f32;
        transform.translation = Vec3::new(-165. + r * angle.sin(), r * angle.cos(), 3.);
    }
    let mut order = [0, 1, 2, 3, 4, 5, 6, 7];
    order.sort_by_key(|&i| (-race.progress[i], race.finish[i], i));
    let done = race.finish.iter().all(|&t| t > 0);
    for (line, mut label, mut ink) in &mut lines {
        **label = match line.0 {
            8 => "LAP  1 / 1".into(),
            9 => {
                if done {
                    "FINISH".into()
                } else if race.countdown > 0 {
                    format!("T-{}", race.countdown)
                } else {
                    "RACING".into()
                }
            }
            10 => {
                if done {
                    "FINAL ORDER".into()
                } else {
                    "CIRCUIT  01".into()
                }
            }
            11 => format!("TICK  {:03}   /   60 HZ", race.frame),
            rank => {
                let id = order[rank];
                ink.0 = color(COLORS[id]);
                let value = if race.finish[id] > 0 {
                    format!("{:>3} t", race.finish[id])
                } else {
                    format!("{:>3} %", race.progress[id] / 6)
                };
                format!("{:02}    {:<5}   {}", rank + 1, NAMES[id], value)
            }
        };
    }
}

fn main() {
    let plan: Value =
        serde_json::from_slice(&fs::read(env::args_os().nth(1).unwrap()).unwrap()).unwrap();
    let screenshot = env::args_os().nth(2).map(PathBuf::from);
    let mut app = App::new();
    app.insert_resource(Race {
        frame: 0,
        countdown: 60,
        hold: env::var("RACE_HOLD")
            .unwrap_or_else(|_| "-1".into())
            .parse()
            .unwrap(),
        progress: [0; 8],
        finish: [0; 8],
    });
    let mut target = None;
    if screenshot.is_some() {
        app.add_plugins(
            DefaultPlugins
                .set(WindowPlugin {
                    primary_window: None,
                    exit_condition: ExitCondition::DontExit,
                    ..default()
                })
                .set(RenderPlugin {
                    synchronous_pipeline_compilation: true,
                    ..default()
                }),
        );
        app.insert_resource(ClearColor(color(0x0b1625)));
        app.add_systems(Startup, setup)
            .add_systems(PostUpdate, draw.before(TransformSystems::Propagate));
        app.finish();
        app.cleanup();
        let handle =
            app.world_mut()
                .resource_mut::<Assets<Image>>()
                .add(Image::new_target_texture(
                    960,
                    540,
                    TextureFormat::Rgba8UnormSrgb,
                    None,
                ));
        app.world_mut()
            .spawn((Camera2d, RenderTarget::from(handle.clone())));
        target = Some(handle);
    }
    let frames = plan["frames"].as_i64().unwrap();
    app.add_systems(Update, step.run_if(move |r: Res<Race>| r.frame < frames));
    for _ in 0..frames {
        app.update();
        let r = app.world().resource::<Race>();
        let mut row = vec![r.frame, r.countdown];
        row.extend(r.progress);
        row.extend(r.finish);
        println!("TRACE {}", json!(row));
    }
    if let Some(path) = screenshot {
        // Readback can span multiple updates. Freeze the finish state.
        app.world_mut()
            .spawn(Screenshot::image(target.unwrap()))
            .observe(save_to_disk(path.clone()));
        for _ in 0..30 {
            app.update();
            if path.exists() {
                return;
            }
        }
        panic!("Screenshot did not arrive");
    }
}
