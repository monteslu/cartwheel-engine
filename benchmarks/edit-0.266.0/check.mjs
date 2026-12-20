import {checkEdit} from '../check-edit.mjs';
const revision='87dbbc5ca9e60e7b5c4563ddab8a208eddd1db4e';
for(const name of ['paired44','pairedThree','session']) {
  checkEdit(name,new URL(name+'.json',import.meta.url),name==='pairedThree'?'three':'godot',
    '0.266.0',revision,revision);
}
for(const [name,file] of [['paired44','source44'],['session','sourceSession']]) {
  checkEdit(name,new URL(file+'.json',import.meta.url),'godot',null,null,revision);
}
