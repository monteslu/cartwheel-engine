import {join} from 'node:path';
import {cpSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {root} from './playtest.mjs';

// Same perspective and world-space dimensions in all projects. The
// bracket travels 3 mm toward and away from a wall whose face is z=0.
export function signProject(dir,engine,reference=false) {
  const cw=engine==='cartwheel',base=join(root,'tests/agent-repair',engine);
  mkdirSync(dir);
  const write=(file,data)=>writeFileSync(join(dir,file),data);
  if (engine!=='three' && engine!=='bevy') {
    const copy=file=>cpSync(join(base,file),join(dir,file));
    const config=cw?'project.cwproj':'project.godot';
    write(config,readFileSync(join(base,config),'utf8').replaceAll('640','1920').replaceAll('360','1080')
      .replace('Relay','Station').replace('relay_pickups','station').replace(/^input\..*\n/gm,''));
    if(cw) {
      for(const file of ['cw_samples.txt','cw_samples_gl.c','cw_samples_wgpu.c'])
        cpSync(join(root,'samples/programs',file),join(dir,'programs',file));
      write('CMakeLists.txt',readFileSync(join(base,'CMakeLists.txt'),'utf8')
        .replace(' SOURCES ',' PROGRAMS programs/cw_samples.txt SOURCES '));
      copy('roots.txt');
    }
    cpSync(join(root,'tests/agent-sign',cw?'main.c':'main.gd'),join(dir,cw?'src/main.c':'main.gd'));
  }
  const pieces=[];
  function box(name,parent,pos,size,color) {
    pieces.push({name,parent,pos,size,color});
  }
  box('Wall','.',[0,0,-.5],[42,24,1],[.12,.19,.26]);
  box('Plinth','.',[0,-3.2,.06],[42,1.4,.12],[.035,.065,.12]);
  box('Lintel','.',[0,2.4,.04],[42,.18,.08],[.8,.2,.03]);
  box('Column','.',[-4.25,0,.12],[.78,24,.24],[.065,.10,.16]);
  box('Door','.',[5.2,-1.5,.08],[3,6,.16],[.045,.09,.135]);
  box('Handle','.',[4.1,-1,.2],[.095,1.5,.12],[.7,.77,.84]);
  const z=reference ? .004 : 0;
  box('Sign','Bracket',[0,0,z-.01],[4.8,1.6,.02],[.005,.26,.18]);
  const ink=[.98,.91,.63];
  function stroke(x,y,w,h) {
    box('Stroke'+pieces.length,'Bracket',[x,y,z+.0005],[w,h,.001],ink);
  }
  // EXIT
  stroke(-1.94,0,.14,1);
  for(const y of [-.43,0,.43]) stroke(-1.54,y,.66,.14);
  for(const x of [-.8,-.22]) {
    stroke(x,.38,.16,.24);
    stroke(x,-.38,.16,.24);
  }
  for(const x of [-.65,-.37]) {
    stroke(x,.19,.16,.18);
    stroke(x,-.19,.16,.18);
  }
  stroke(-.51,0,.18,.2);
  stroke(.43,0,.16,1);
  stroke(1.55,-.07,.16,.86);
  stroke(1.55,.43,.94,.14);
  if (engine==='bevy') {
    for(const file of ['Cargo.toml','Cargo.lock','src/main.rs'])
      cpSync(join(root,'tests/agent-bevy/sign',file),join(dir,file));
    write('hall.json',JSON.stringify(pieces,null,2)+'\n');
    return;
  }
  if (engine==='three') {
    write('hall.mjs','export default '+JSON.stringify(pieces,null,2)+';\n');
    cpSync(join(root,'tests/agent-sign/game.mjs'),join(dir,'game.mjs'));
    return;
  }
  if(cw) {
    let scene=`[scene format=1]
[node name="Hall" type="Node3D"]
[node name="Env" parent="." type="WorldEnvironment"]
ambient_energy = 1
hemi_energy = 0.3
[node name="Lens" parent="." type="Camera3D"]
position = vec3(1.2,0,6)
fov = 73.739795
near = 0.1
far = 40
[node name="Light" parent="." type="DirectionalLight3D"]
rotation = vec3(-0.2,0.25,0)
energy = 2.5
[node name="Bracket" parent="." type="Node3D"]
`;
    for(const {name,parent,pos,size,color} of pieces)
      scene+=`[node name="${name}" parent="${parent}" type="MeshInstance3D"]
position = vec3(${pos})
size = vec3(${size})
color = color(${color},1)
roughness = 0.88
`;
    write('main.cwscene',scene);
  } else {
    let scene=`[gd_scene format=3]
[ext_resource type="Script" path="res://main.gd" id="1"]
`;
    for(const {name,size,color} of pieces)
      scene+=`[sub_resource type="StandardMaterial3D" id="mat${name}"]
albedo_color = Color(${color},1)
roughness = 0.88
[sub_resource type="BoxMesh" id="mesh${name}"]
size = Vector3(${size})
material = SubResource("mat${name}")
`;
    scene+=`[node name="Hall" type="Node3D"]
script = ExtResource("1")
[node name="Lens" parent="." type="Camera3D"]
position = Vector3(1.2,0,6)
fov = 73.739795
near = 0.1
far = 40
[node name="Light" parent="." type="DirectionalLight3D"]
rotation = Vector3(-0.2,0.25,0)
light_energy = 1.1
[node name="Bracket" parent="." type="Node3D"]
`;
    for(const {name,parent,pos} of pieces)
      scene+=`[node name="${name}" parent="${parent}" type="MeshInstance3D"]
position = Vector3(${pos})
mesh = SubResource("mesh${name}")
`;
    write('main.tscn',scene);
  }
}
