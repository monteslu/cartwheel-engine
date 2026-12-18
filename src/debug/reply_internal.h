#ifndef CW_REPLY_INTERNAL_H
#define CW_REPLY_INTERNAL_H

#include "cartwheel/debug.h"

struct cw_reply {
  char *buf;
  size_t len, cap;
  bool error;
  cw_debug_wait_fn wait; /* cw_reply_defer */
  void *wait_state;
};

#endif
