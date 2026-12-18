// Station sweep. One input plan drives both headless and offscreen runs.
use bevy::{
    camera::RenderTarget,
    core_pipeline::tonemapping::Tonemapping,
    prelude::*,
    render::{
        RenderPlugin,
        render_resource::TextureFormat,
        view::screenshot::{Screenshot, save_to_disk},
    },
    window::ExitCondition,
};
use serde_json::Value;
use std::{env, fs, path::Path};

#[derive(Component)]
struct Bracket;

fn vector(data: &Value) -> Vec3 {
    Vec3::from_array(serde_json::from_value(data.clone()).unwrap())
}

fn build(app: &mut App, project: &Path) -> Handle<Image> {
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
    let world = app.world_mut();
    let target = world
        .resource_mut::<Assets<Image>>()
        .add(Image::new_target_texture(
            1920,
            1080,
            TextureFormat::Rgba8UnormSrgb,
            None,
        ));
    world.spawn((
        Camera3d::default(),
        Projection::Perspective(PerspectiveProjection {
            fov: 73.739795_f32.to_radians(),
            near: 0.1,
            far: 40.,
            ..default()
        }),
        Msaa::Off,
        Tonemapping::None,
        RenderTarget::from(target.clone()),
    ));
    world.insert_resource(GlobalAmbientLight {
        brightness: 250.,
        ..default()
    });
    world.spawn((
        DirectionalLight {
            illuminance: 2750.,
            ..default()
        },
        Transform::from_xyz(0.25, 0.2, 1.).looking_at(Vec3::ZERO, Vec3::Y),
    ));
    let bracket = world
        .spawn((Bracket, Transform::default(), Visibility::default()))
        .id();
    let hall: Vec<Value> =
        serde_json::from_slice(&fs::read(project.join("hall.json")).unwrap()).unwrap();
    for piece in hall {
        let mesh = world
            .resource_mut::<Assets<Mesh>>()
            .add(Cuboid::from_size(vector(&piece["size"])));
        let [r, g, b] = vector(&piece["color"]).to_array();
        let mat = world
            .resource_mut::<Assets<StandardMaterial>>()
            .add(StandardMaterial {
                base_color: Color::linear_rgb(r, g, b),
                perceptual_roughness: 0.88,
                ..default()
            });
        let mut part = world.spawn((
            Name::new(piece["name"].as_str().unwrap().to_owned()),
            Mesh3d(mesh),
            MeshMaterial3d(mat),
            Transform::from_translation(vector(&piece["pos"])),
        ));
        if piece["parent"] == "Bracket" {
            part.insert(ChildOf(bracket));
        }
    }
    target
}

#[derive(Resource, Default)]
struct Tick(u32);

fn sweep(
    tick: Res<Tick>,
    mut camera: Single<&mut Transform, With<Camera3d>>,
    mut bracket: Single<&mut Transform, (With<Bracket>, Without<Camera3d>)>,
) {
    let frame = tick.0 as f32;
    let travel = ((frame - 18.) / 14.).clamp(0., 1.);
    camera.translation = Vec3::new((13. - frame + 24. * travel) * 0.1, 0., 6. + 6. * travel);
    bracket.translation.z = if matches!(tick.0, 13 | 37) {
        -0.003
    } else {
        0.003
    };
}

fn main() {
    let plan: Value =
        serde_json::from_slice(&fs::read(env::args_os().nth(1).unwrap()).unwrap()).unwrap();
    let mut app = App::new();
    app.init_resource::<Tick>();
    let output = env::args().nth(2).map(|prefix| {
        let target = build(&mut app, Path::new(plan["project"].as_str().unwrap()));
        app.add_systems(Update, sweep);
        (prefix, target)
    });
    for frame in 1..=plan["frames"].as_u64().unwrap() as u32 {
        app.world_mut().resource_mut::<Tick>().0 = frame;
        app.update();
        println!("TRACE [{},{}]", frame, app.world().resource::<Tick>().0);
        if let Some((prefix, target)) = &output
            && plan["captures"]
                .as_array()
                .unwrap()
                .iter()
                .any(|tick| *tick == frame)
        {
            // Hold this camera pose until readback. No simulation ticks during the wait.
            let path = format!("{prefix}.{frame}.png");
            app.world_mut()
                .spawn(Screenshot::image(target.clone()))
                .observe(save_to_disk(path.clone()));
            for _ in 0..30 {
                app.update();
                if Path::new(&path).exists() {
                    break;
                }
            }
            assert!(Path::new(&path).exists(), "Missing capture at tick {frame}");
        }
    }
}
