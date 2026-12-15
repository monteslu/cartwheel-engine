/* State shared by the input module's files. */
#ifndef CW_INPUT_INTERNAL_H
#define CW_INPUT_INTERNAL_H

#include "cartwheel/input.h"

enum { CW__PRESSED = 1, CW__JUST_PRESSED = 2, CW__JUST_RELEASED = 4 };

/* One action for one player in one snapshot: flags + raw strength in
 * 1/32767 steps. Everything a query returns derives from these 3 bytes. */
typedef struct cw__slot {
  uint8_t flags;
  int16_t raw;
} cw__slot;
/* The pointer in a snapshot (the recorded pointer channel, cw_input_pointer_channel): the CW__PTR_* flags and where it
 * is, in 1/16 steps of a logical window pixel, so a replay reads back the same position on every host. */
enum { CW__PTR_PRESENT = 1, CW__PTR_DOWN = 2, CW__PTR_PRESSED = 4, CW__PTR_RELEASED = 8, CW__PTR_TOUCH = 16, CW__PTR_SECONDARY = 32 };
typedef struct cw__ptr {
  uint8_t flags;
  int32_t x, y;
} cw__ptr;
typedef struct cw__snapshot {
  cw__slot s[CW_INPUT_MAX_PLAYERS][CW_INPUT_MAX_ACTIONS];
  cw__ptr ptr;
} cw__snapshot;

typedef struct cw__action_def {
  const char *name; /* interned */
  float deadzone;
  int16_t dz_q;
  int nbind;
  cw_binding bind[CW_INPUT_MAX_BINDINGS];
} cw__action_def;

typedef struct cw__touch_control {
  bool stick, floating;
  bool rect_home;            /* a rect stick added floating: its ring stays at a home in the rect's bottom left (rect_home_at) */
  float x, y, w, h, radius; /* the claim rect (laid out each frame for anchored ones) and the throw, window coordinates */
  /* anchored (thumbstick / round button): placed in touch units from a corner */
  bool anchored, hidden, disabled;
  uint8_t corner;            /* cw_touch_corner, AUTO resolved */
  float ux, uy, ur, uzone;   /* home / centre, radius, zone in touch units */
  cw_vec2 home;              /* laid out, window coordinates */
  char label[16];
  cw_color color;
  /* frame state */
  bool active, tapped;
  cw_vec2 value, center;
  cw_vec2 start;             /* where the touch holding a floating stick landed */
} cw__touch_control;

typedef struct cw__input_state {
  bool init;
  cw__action_def actions[CW_INPUT_MAX_ACTIONS];
  int count;
  cw__action_def defaults[CW_INPUT_MAX_ACTIONS];
  int default_count;
  int pad[CW_INPUT_MAX_PLAYERS];      /* the first pad of pads[] (-1 none): prompts, rumble, capture */
  uint32_t pads[CW_INPUT_MAX_PLAYERS]; /* a bit per pad the player reads (cw_input_assign_pads) */
  bool route_fresh[CW_INPUT_MAX_PLAYERS]; /* devices changed since the last frame: held buttons are not new presses */
  uint32_t devices[CW_INPUT_MAX_PLAYERS];
  /* snapshots */
  cw__snapshot frame, tick_live, tick_replay;
  const cw__snapshot *tick; /* what tick-context queries read */
  bool frame_held[CW_INPUT_MAX_PLAYERS][CW_INPUT_MAX_ACTIONS];
  bool pend_jp[CW_INPUT_MAX_PLAYERS][CW_INPUT_MAX_ACTIONS]; /* a press since the last tick */
  int16_t pend_peak[CW_INPUT_MAX_PLAYERS][CW_INPUT_MAX_ACTIONS];
  /* raw presses a frame saw, kept for the next tick as pend_jp keeps an action's: a frame can run no tick (a display
   * faster than the tick rate) or several (a slow one), cw_input_raw holds a frame's presses for just that frame */
  uint32_t pend_pad[CW_MAX_PADS], tick_pad[CW_MAX_PADS], pend_mouse, tick_mouse;
  uint8_t pend_keys[CW_KEY_COUNT], tick_keys[CW_KEY_COUNT];
  /* the first pointer tap a frame saw (a left click, or any finger landing), kept for the next tick the same way */
  bool pend_tap, tick_tap;
  float pend_tap_x, pend_tap_y, tick_tap_x, tick_tap_y;
  /* the pointer channel (cw_input_pointer_channel): on, the frame's pointer, a release a frame saw since the last tick */
  bool pointer_on;
  cw__ptr frame_ptr;
  bool pend_release;
  cw_input_context ctx;
  cw_raw_input prev_raw;
  /* touch */
  cw__touch_control controls[CW_INPUT_MAX_TOUCH_CONTROLS];
  int ncontrols;
  int8_t touch_owner[CW_MAX_TOUCHES];
  bool touch_prev_active[CW_MAX_TOUCHES];
  float area[4];     /* cw_touch_set_area; w or h <= 0 = the window */
  float unit;        /* window coordinates per touch unit, last layout */
  uint8_t overlay;   /* cw_touch_overlay_mode */
  bool touch_seen;   /* a touch landed since the pad was last used (overlay AUTO) */
  /* capture */
  struct {
    bool on, done, pad;
    int player;
    uint32_t devices;
    cw_binding result;
  } capture;
  /* bindings changed */
  cw_bindings_changed_fn changed_fn;
  void *changed_user;
  /* stream */
  uint32_t stream_hash, stream_ticks;
  /* a tick is hashed and recorded when it ENDS (the next tick_begin, ticks_end or record_end), so actions the game
   * sets during fixed_update (cw_input_set_action) are in the hash and the recording like a pad's */
  bool tick_open;            /* tick_begin ran and its snapshot is not hashed yet */
  bool tick_rec;             /* a recording was running when the open tick began: it is recorded when it ends */
  cw__snapshot tick_prev;    /* the tick snapshot before the open one (what just_pressed of a set action compares with) */
  cw__snapshot tick_dev;     /* the open tick as the devices gave it, before any set (the gate control CW_TEST_SET_UNRECORDED records it) */
  uint32_t set_calls;        /* actions set by cw_input_set_action and friends (debug field input.set_calls) */
  /* prompts (cartwheel/prompt.h): presentation only, never part of a snapshot or the stream hash */
  uint8_t prompt_last[CW_INPUT_MAX_PLAYERS];  /* cw_prompt_device each player used last (NONE: nothing yet) */
  uint8_t prompt_force[CW_INPUT_MAX_PLAYERS]; /* cw_prompt_force_device / CW_TEST_PROMPT_DEVICE (NONE: not forced) */
  bool touch_prev_active_frame[CW_MAX_TOUCHES];
  uint32_t prompt_count, prompt_codes[16];    /* glyphs drawn this frame (debug fields prompt.count, prompt.glyphs) */
} cw__input_state;

extern cw__input_state cw__in;

void cw__input_ensure_init(void);
void cw__input_changed(void);
void cw__touch_update(const cw_raw_input *raw); /* touch.c: lay out, claim and steer the touch controls */
bool cw__action_bind_quiet(cw_action a, cw_binding b);
int16_t cw__input_quant(float v);
uint32_t cw__snapshot_hash(const cw__snapshot *s, int count, uint32_t h);
uint32_t cw__pointer_hash(const cw__ptr *p, uint32_t h); /* a tick's pointer into a stream hash (the channel on) */

/* replay.c */
void cw__input_register_commands(void); /* the debug channel's record command */
void cw__input_history_tick(const cw__snapshot *s);
void cw__input_record_tick(const cw__snapshot *s);
void cw__input_tick_close(void); /* input.c: hash (and record) the open tick */
bool cw__input_record_skip_set(void); /* replay.c: the gate control CW_TEST_SET_UNRECORDED (set actions left out of the recording) */
bool cw__input_replay_next(void); /* fills cw__in.tick_replay; false when no replay is running */
bool cw__input_replay_pointer(void); /* replay.c: the running replay carries the pointer channel */
void cw__input_replay_free(void);

/* The raw presses of this tick, for code reading devices rather than actions (the game shell's join screen): each
 * press once, on one tick, whatever number of ticks its frame runs. Outside a tick, the frame's (as actions read). */
uint32_t cw__input_pad_pressed(int pad); /* a bit per CW_PAD_*; 0 for a pad not connected */
bool cw__input_key_pressed(int key);     /* a scancode */
uint32_t cw__input_mouse_pressed(void);  /* a bit per mouse button */
/* a pointer tap: the left mouse button or any finger went down (logical window coordinates in *x, *y). Every finger
 * counts, whether or not the app has cw_app_desc.touch_pointer: menus take a tap from a touch screen as from a mouse. */
bool cw__input_tap(float *x, float *y);

/* src/ui/prompt.c: the prompt module's debug request and test switches (called from cw__input_ensure_init) */
void cw__prompt_input_init(void);
void cw__prompt_frame(void); /* each frame, after the devices were seen: the prompt.devices debug field */

#endif
