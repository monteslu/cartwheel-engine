import {existsSync,readFileSync,statSync} from 'node:fs';
import {join} from 'node:path';

export const slugify = (s) => s.toLowerCase().replace(/<[^>]+>/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

// ── includes ─────────────────────────────────────────────────────────────
/**
 * A .cwscene selector -> [from, to) line range. "ext_scene" = the ext_scene
 * lines; "Node" = that node's section and its whole subtree (Node is a path
 * from the scene root, "Goal/Lamp", or a name that is unique in the file;
 * [animation name=...] and other named sections match by name too, and an
 * [animtree tree="Tree"] section is "animtree:Tree");
 * "A..B" = from A's section through the end of B's selection.
 * @param {string[]} lines
 * @param {string} sel
 * @returns {[number, number] | string}
 */
function sceneRange(lines, sel) {
  const attr = (l, k) => (l.match(new RegExp(`\\s${k}="([^"]*)"`)) || [])[1];
  // top-level section heads: a [header] with a name, [connection], [ext_scene], [scene]
  const heads = [];
  lines.forEach((l, i) => {
    if (!/^\[/.test(l)) return;
    const name = /^\[animtree\b/.test(l) ? `animtree:${attr(l, 'tree')}` : attr(l, 'name');
    if (name == null && !/^\[(connection|ext_scene|scene)\b/.test(l)) return; // a subsection ([track ...])
    const parent = attr(l, 'parent');
    const isNode = /^\[node\b/.test(l);
    heads.push({ i, name, isNode, path: isNode && parent ? (parent === '.' ? name : `${parent}/${name}`) : name, ext: /^\[ext_scene\b/.test(l) });
  });
  const endOf = (k) => (k + 1 < heads.length ? heads[k + 1].i : lines.length);
  const trim = (a, b) => { while (b > a && !lines[b - 1].trim()) b--; return [a, b]; };
  if (sel === 'ext_scene') {
    const ks = heads.map((h, k) => (h.ext ? k : -1)).filter((k) => k >= 0);
    return ks.length ? trim(heads[ks[0]].i, heads[ks[ks.length - 1]].i + 1) : 'no [ext_scene] lines';
  }
  const find = (s) => {
    let k = heads.findIndex((h) => h.path === s);
    if (k < 0) {
      const byName = heads.map((h, j) => (h.name === s ? j : -1)).filter((j) => j >= 0);
      if (byName.length > 1) return `"${s}" names ${byName.length} sections: use its path from the scene root`;
      k = byName.length ? byName[0] : -1;
    }
    if (k < 0) return `no section named "${s}"`;
    let e = k; // the subtree: following nodes whose path is under this one
    if (heads[k].isNode) while (e + 1 < heads.length && heads[e + 1].isNode && heads[e + 1].path.startsWith(`${heads[k].path}/`)) e++;
    return [k, e];
  };
  const [a, b = a] = sel.split('..');
  const fa = find(a), fb = find(b);
  if (typeof fa === 'string') return fa;
  if (typeof fb === 'string') return fb;
  if (fb[1] < fa[0]) return `"${b}" comes before "${a}"`;
  return trim(heads[fa[0]].i, endOf(fb[1]));
}

const MARK = /#(end)?region\b/;
/** @returns {{text: string, from: number, to: number} | null} */
export function extract(ROOT, problem, path, region, where) {
  const full = join(ROOT, path);
  if (!existsSync(full) || !statSync(full).isFile()) { problem(where, `@include ${path}: no such file`); return null; }
  const lines = readFileSync(full, 'utf8').replace(/\n$/, '').split('\n');
  let from = 0, to = lines.length;
  if (path.endsWith('.cwscene')) {
    // Scene files are canonical: the editor (cw_scene_save) rewrites them
    // from the tree and keeps no comments, so a region marker would vanish
    // on the next save. Listings select sections by node path instead.
    if (region) {
      const r = sceneRange(lines, region);
      if (typeof r === 'string') { problem(where, `@include ${path}#${region}: ${r}`); return null; }
      [from, to] = r;
    }
  } else if (region) {
    const re = new RegExp(`#region\\s+${region.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`);
    const s = lines.findIndex((l) => re.test(l));
    if (s < 0) { problem(where, `@include ${path}#${region}: no "#region ${region}" marker in the file`); return null; }
    let depth = 0, e = -1;
    for (let i = s + 1; i < lines.length; i++) {
      if (/#region\s+\S/.test(lines[i])) depth++;
      else if (/#endregion\b/.test(lines[i])) { if (depth === 0) { e = i; break; } depth--; }
    }
    if (e < 0) { problem(where, `@include ${path}#${region}: region is not closed by #endregion`); return null; }
    from = s + 1; to = e;
  }
  const body = lines.slice(from, to).filter((l) => !MARK.test(l));
  const ind = Math.min(...body.filter((l) => l.trim()).map((l) => l.match(/^\s*/)[0].length));
  const text = body.map((l) => l.slice(Number.isFinite(ind) ? ind : 0)).join('\n').replace(/^\n+|\n+$/g, '');
  if (!text.trim()) problem(where, `@include ${path}${region ? '#' + region : ''}: empty`);
  return { text, from: from + 1, to };
}

// Build from the curated guide list. Code comes from the same selectors as
// the HTML manual, including named regions and scene subtrees.
export function sections(root) {
  const read=file=>readFileSync(join(root,file),'utf8');
  const site=JSON.parse(read('docs/site.json')),result=[];
  for (const slug of site.sections.flatMap(s=>s.guides)) {
    const file=site.files[slug]??'docs/guides/'+slug+'.md';
    const lines=read(file).replaceAll('{{name}}',site.name).split('\n');
    let code=false,section;
    const used=new Set();
    for (const [i,line] of lines.entries()) {
      if (line.startsWith('```')) code=!code;
      const h=!code && /^(#{1,6})\s+(.+?)\s*#*$/.exec(line);
      if (h) {
        const base=slug+(h[1]==='#'?'':'#'+slugify(h[2]));
        let id=base;
        for (let n=2;used.has(id);n++) id=base+'-'+n;
        used.add(id);
        section={id,title:h[2].replaceAll('`',''),file,line:i+1,text:''};
        result.push(section);
        continue;
      }
      if (!section) continue;
      const match=!code && /^@include\s+(\S+)\s*$/.exec(line);
      if (match) {
        const [path,region]=match[1].split('#');
        const part=extract(root,(where,message)=>{throw Error(where+' '+message);},path,region,file);
        section.text+=path+' lines '+part.from+'-'+part.to+'\n```\n'+part.text+'\n```\n';
      } else section.text+=line+'\n';
    }
  }
  for (const entry of result) entry.text=entry.text.trim();
  return result;
}
