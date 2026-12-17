/* Produce editable capsule measurements using the runtime fitter. */
#include <stdio.h>
#include <stdlib.h>
#include "cartwheel/ragdoll.h"
#include "../src/resource/gltf_doc.h"

static t3_gltf *load(const char *path) {
  FILE *file = fopen(path, "rb");
  if (!file) return NULL;
  if (fseek(file, 0, SEEK_END)) { fclose(file); return NULL; }
  long size = ftell(file);
  if (size < 20) { fclose(file); return NULL; }
  rewind(file);
  void *bytes = cw_alloc((size_t)size, CW_MEM_RESOURCE);
  size_t n = fread(bytes, 1, (size_t)size, file);
  fclose(file);
  cw_gltf_doc doc;
  char err[256] = { 0 };
  t3_gltf *model = NULL;
  if (n == (size_t)size && cw_gltf_doc_open(&doc, bytes, n, NULL, NULL, err, sizeof err)) {
    if (cw_gltf_doc_meshopt_decode(&doc, err, sizeof err)) {
      size_t len = 0;
      uint8_t *glb = cw_gltf_doc_write_glb(&doc, &len);
      if (glb) model = t3_gltf_parse(glb, len, NULL, NULL);
      cw_free(glb);
    }
    cw_gltf_doc_free(&doc);
  }
  if (*err) fprintf(stderr, "%s\n", err);
  cw_free(bytes);
  return model;
}

static cwj *vector(t3_vec3 v) {
  cwj *array = cwj_arr();
  cwj_push(array, cwj_numf(v.x));
  cwj_push(array, cwj_numf(v.y));
  cwj_push(array, cwj_numf(v.z));
  return array;
}

int main(int argc, char **argv) {
  if (argc != 3) return 2;
  t3_gltf *model = load(argv[1]);
  if (!model) return 1;
  cw_pose pose;
  cw_ragdoll_part parts[CW_RAGDOLL_MAX_PARTS];
  int count = cw_pose_bind(&pose, model->scene) ? cw_ragdoll_fit(&pose, 1, parts, atoi(argv[2])) : 0;
  cwj *array = cwj_arr();
  for (int i = 0; i < count; i++) {
    const cw_ragdoll_part *p = parts + i;
    cwj *entry = cwj_obj();
    cwj_set(entry, "bone", cwj_str(p->bone));
    int bone = cw_pose_find(&pose, p->bone);
    int parent = pose.parent[bone];
    const char *attach = NULL;
    while (parent >= 0 && !attach) {
      for (int j = 0; j < i; j++)
        if (cw_pose_find(&pose, parts[j].bone) == parent) { attach = parts[j].bone; break; }
      parent = pose.parent[parent];
    }
    cwj_set(entry, "parent", attach ? cwj_str(attach) : cwj_null());
    cwj_set(entry, "origin", vector(cw_pose_model_position(&pose, bone)));
    cwj_set(entry, "tipOffset", vector(p->tip_offset));
    cwj_set(entry, "radius", cwj_numf(p->radius));
    cwj_set(entry, "swing", cwj_numf(p->swing));
    cwj_set(entry, "lower", cwj_numf(p->lower));
    cwj_set(entry, "upper", cwj_numf(p->upper));
    cwj_push(array, entry);
  }
  char *json = cwj_write(array, NULL);
  puts(json);
  cw_free(json);
  cwj_free(array);
  cw_pose_free(&pose);
  t3_release(model);
  return count ? 0 : 1;
}
