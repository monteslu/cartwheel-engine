#ifndef CW_DEBUG_CHANNEL_INTERNAL_H
#define CW_DEBUG_CHANNEL_INTERNAL_H
#include "cartwheel/debug.h"

/* A command registered before its target exists. Checked only during
 * startup, while a mailbox or socket request can wait for initialization. */
void cw__debug_command_when(const char *name, const char *usage, cw_debug_cmd_fn fn, bool (*ready)(void));
bool cw__debug_save_events(void); /* native: save the bounded prefix before shutdown */
#endif
