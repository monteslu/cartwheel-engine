// The reviewer supplies the input path and an optional directory for a
// separate capture run. All geometry is embedded in the timed executable.
use bevy::{
    asset::RenderAssetUsages,
    camera::RenderTarget,
    core_pipeline::tonemapping::Tonemapping,
    prelude::*,
    render::{
        RenderApp, RenderPlugin,
        batching::NoAutomaticBatching,
        render_resource::{PollType, PrimitiveTopology, TextureFormat},
        renderer::{RenderAdapterInfo, RenderDevice},
        view::screenshot::{Screenshot, save_to_disk},
    },
    window::ExitCondition,
};
use serde_json::{Value, from_value, json};
use std::{env, fs, path::PathBuf, time::Instant};

fn forest(world: &mut World) {
    let data: Value = serde_json::from_slice(include_bytes!("../forest.json")).unwrap();
    let mut meshes = Vec::new();
    for shape in data["shapes"].as_array().unwrap() {
        let mut mesh = Mesh::new(
            PrimitiveTopology::TriangleList,
            RenderAssetUsages::default(),
        );
        for (key, attr) in [
            ("positions", Mesh::ATTRIBUTE_POSITION),
            ("normals", Mesh::ATTRIBUTE_NORMAL),
        ] {
            mesh.insert_attribute(
                attr,
                from_value::<Vec<[f32; 3]>>(shape[key].clone()).unwrap(),
            );
        }
        if !shape["colors"].is_null() {
            let colors: Vec<[f32; 3]> = from_value(shape["colors"].clone()).unwrap();
            mesh.insert_attribute(
                Mesh::ATTRIBUTE_COLOR,
                colors
                    .into_iter()
                    .map(|[r, g, b]| [r, g, b, 1.])
                    .collect::<Vec<_>>(),
            );
        }
        meshes.push(world.resource_mut::<Assets<Mesh>>().add(mesh));
    }
    let mut materials = Vec::new();
    for color in data["colors"].as_array().unwrap() {
        let [r, g, b]: [f32; 3] = from_value(color.clone()).unwrap();
        materials.push(
            world
                .resource_mut::<Assets<StandardMaterial>>()
                .add(StandardMaterial {
                    base_color: Color::linear_rgb(r, g, b),
                    perceptual_roughness: 1.,
                    double_sided: true,
                    cull_mode: None,
                    ..default()
                }),
        );
    }
    for piece in data["pieces"].as_array().unwrap() {
        let (shape, material, position, rotation, scale): (
            usize,
            usize,
            [f32; 3],
            [f32; 4],
            [f32; 3],
        ) = from_value(piece.clone()).unwrap();
        let transform = Transform {
            translation: position.into(),
            rotation: Quat::from_array(rotation),
            scale: scale.into(),
        };
        world.spawn((
            Mesh3d(meshes[shape].clone()),
            MeshMaterial3d(materials[material].clone()),
            transform,
            NoAutomaticBatching,
        ));
    }
}

fn main() {
    let input: Vec<Value> =
        serde_json::from_slice(&fs::read(env::args_os().nth(1).unwrap()).unwrap()).unwrap();
    let capture = env::args_os().nth(2).map(PathBuf::from);
    let review = capture.is_some() && env::args().nth(3).as_deref() == Some("--review");
    let mut app = App::new();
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
    app.finish();
    app.cleanup();
    let render = app.sub_app(RenderApp).world();
    let device = render.resource::<RenderDevice>().clone();
    let adapter = render.resource::<RenderAdapterInfo>();
    assert_ne!(format!("{:?}", adapter.device_type), "Cpu");
    let name = format!(
        "{} {:?} {}",
        adapter.name, adapter.backend, adapter.driver_info
    );
    let world = app.world_mut();
    let (width, height) = (1920, 1080);
    let target = world
        .resource_mut::<Assets<Image>>()
        .add(Image::new_target_texture(
            width,
            height,
            TextureFormat::Rgba8UnormSrgb,
            None,
        ));
    let sky = Color::srgb_u8(186, 217, 255);
    world.insert_resource(ClearColor(sky));
    let camera = world
        .spawn((
            Camera3d::default(),
            Projection::Perspective(PerspectiveProjection {
                fov: 66_f32.to_radians(),
                near: 0.1,
                far: 175.,
                ..default()
            }),
            Tonemapping::None,
            RenderTarget::from(target.clone()),
            DistanceFog {
                color: sky,
                falloff: FogFalloff::ExponentialSquared { density: 0.018 },
                ..default()
            },
            Transform::from_xyz(0., 3.2, 16.).looking_at(Vec3::new(0., 5., -10.), Vec3::Y),
        ))
        .id();
    world.insert_resource(GlobalAmbientLight {
        brightness: 500.,
        ..default()
    });
    world.spawn((
        DirectionalLight {
            illuminance: 4200.,
            color: Color::srgb_u8(255, 237, 190),
            ..default()
        },
        Transform::from_xyz(-4., 3., -2.).looking_at(Vec3::ZERO, Vec3::Y),
    ));
    forest(world);
    let finish = || {
        device.poll(PollType::wait_indefinitely()).unwrap();
    };
    for _ in 0..30 {
        app.update();
        finish();
    }
    let (mut distance, mut lateral) = (0, 0);
    let (mut next, mut up, mut side) = (0, 0, 0);
    let mut ms = Vec::new();
    let mut states = Vec::new();
    for tick in 1..=300 {
        if next < input.len() && input[next]["frame"] == tick {
            let pressed = |key: &str| {
                input[next]["buttons"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|s| s == key) as i32
            };
            up = pressed("up");
            side = pressed("right") - pressed("left");
            next += 1;
        }
        let start = Instant::now();
        distance += up;
        lateral += side;
        let frame = tick as f32;
        let z = distance as f32 * 0.24;
        *app.world_mut().get_mut::<Transform>(camera).unwrap() =
            Transform::from_xyz(lateral as f32 * 0.022, 3.2 + (frame * 0.032).sin(), 16. - z)
                .looking_at(Vec3::new((frame * 0.023).sin() * 4., 5., -10. - z), Vec3::Y);
        app.update();
        finish();
        ms.push(start.elapsed().as_secs_f64() * 1000.);
        let checkpoint = match tick {
            1 => Some("start.png"),
            150 => Some("middle.png"),
            300 => Some("end.png"),
            _ => None,
        };
        if checkpoint.is_some() {
            states.push(json!({"tick":tick,"distance":distance,"lateral":lateral}));
        }
        if let Some(dir) = &capture {
            let path = if review && (tick == 1 || tick % 15 == 0 || (148..=153).contains(&tick)) {
                dir.join(format!("frame-{tick:03}.png"))
            } else if let Some(file) = checkpoint {
                dir.join(file)
            } else {
                continue;
            };
            app.world_mut()
                .spawn(Screenshot::image(target.clone()))
                .observe(save_to_disk(path.clone()));
            for _ in 0..30 {
                app.update();
                finish();
                if path.exists() {
                    break;
                }
            }
            assert!(path.exists());
        }
    }
    println!(
        "{}",
        json!({"device":name,"width":width,"height":height,"states":states,"ms":ms})
    );
}
