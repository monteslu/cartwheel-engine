import {checkEdit} from '../check-edit.mjs';
for(const name of ['paired44','paired48','pairedThree','session']) {
  const three=name==='pairedThree';
  checkEdit(name,new URL(name+'.json',import.meta.url),three?'three':'godot',
    '0.241.0','c48b1790a0a5a989094ac3d8281a917e9b3b79a0',
    three?'422d95d4c8d4b38756aa43752340e1162d59d35f':'d253c7797827cc4db94f02f68482b09ffea6f5d6');
}
