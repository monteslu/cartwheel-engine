import {checkEdit} from '../check-edit.mjs';
for(const name of ['measured','isolated']) {
  checkEdit(name,new URL(name+'.json',import.meta.url),'bevy',
    '0.242.0','b7300e07d08f119f95b3476a12c4b26f15edb2c1',
    '81fd8b8bf7d7846c0a13dcdefb2b05ede5d3bc8e');
}
