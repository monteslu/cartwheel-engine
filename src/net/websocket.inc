/* Native WebSocket client. bq_websocket owns the protocol and queues. The
 * session drives TCP progress from poll(), including during the handshake. */
#include "bq_websocket.h"
#ifndef _WIN32
#include <poll.h>
#include <netinet/tcp.h>
#endif

typedef struct {
  cw_net_transport t;
  udp_fd fd;
  bqws_socket *ws;
  bool dialing, announced;
  double deadline;
  uint8_t packet[CW_NET_MAX_PACKET+1];
} websocket_t;

static bool ws_pending(void) {
#ifdef _WIN32
  int e = WSAGetLastError();
  return e == WSAEWOULDBLOCK || e == WSAEINPROGRESS || e == WSAEINTR;
#else
  return errno == EAGAIN || errno == EWOULDBLOCK || errno == EINPROGRESS || errno == EINTR;
#endif
}

static size_t ws_write(void *user, bqws_socket *ws, const void *data, size_t size) {
  websocket_t *w = user;
  int flags = 0;
#ifdef MSG_NOSIGNAL
  flags = MSG_NOSIGNAL;
#endif
  int n = (int)send(w->fd, (const char *)data, (int)size, flags);
  return n >= 0 ? (size_t)n : ws_pending() ? 0 : SIZE_MAX;
}

static size_t ws_read(void *user, bqws_socket *ws, void *data, size_t size, size_t minimum) {
  websocket_t *w = user;
  int n = (int)recv(w->fd, (char *)data, (int)size, 0);
  return n > 0 ? (size_t)n : n < 0 && ws_pending() ? 0 : SIZE_MAX;
}

static void ws_close(cw_net_transport *t, int link) {
  websocket_t *w = (websocket_t *)t;
  if (link != 0) return;
  if (w->ws) {
    if (bqws_get_state(w->ws) == BQWS_STATE_OPEN) {
      bqws_close(w->ws, BQWS_CLOSE_NORMAL, NULL, 0);
      bqws_update_io_write(w->ws);
    }
    bqws_free_socket(w->ws);
  }
  if (w->fd != UDP_BAD) udp_closefd(w->fd);
  w->ws = NULL;
  w->fd = UDP_BAD;
  w->dialing = w->announced = false;
}

static int ws_open(cw_net_transport *t, const char *addr) {
  websocket_t *w = (websocket_t *)t;
  bqws_url url;
  if (w->ws || !addr || strncmp(addr, "ws://", 5) || strlen(addr) > 2048) return -1;
  for (const unsigned char *p = (const unsigned char *)addr; *p; ++p)
    if (*p <= 32 || *p == 127 || *p == '#') return -1;
  if (!bqws_parse_url(&url, addr) || !url.host[0] || !url.port || strchr(url.host, '@')) return -1;
  char port[8], host[272];
  snprintf(port, sizeof port, "%u", (unsigned)url.port);
  snprintf(host, sizeof host, "%s:%s", url.host, port);
  struct addrinfo hints = { .ai_family = AF_INET, .ai_socktype = SOCK_STREAM }, *list = NULL;
  if (getaddrinfo(url.host, port, &hints, &list)) return -1;
  for (struct addrinfo *a = list; a; a = a->ai_next) {
    udp_fd fd = socket(a->ai_family, a->ai_socktype, a->ai_protocol);
    if (fd == UDP_BAD) continue;
    int yes = 1;
#ifdef _WIN32
    u_long mode = 1;
    if (ioctlsocket(fd, FIONBIO, &mode)) { udp_closefd(fd); continue; }
#else
    if (fcntl(fd, F_SETFL, fcntl(fd, F_GETFL, 0) | O_NONBLOCK) < 0) { udp_closefd(fd); continue; }
#endif
#ifdef SO_NOSIGPIPE
    if (setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &yes, sizeof yes)) { udp_closefd(fd); continue; }
#endif
    setsockopt(fd, IPPROTO_TCP, TCP_NODELAY, (const char *)&yes, sizeof yes);
    w->dialing = connect(fd, a->ai_addr, (socklen_t)a->ai_addrlen) != 0;
    if (w->dialing && !ws_pending()) { udp_closefd(fd); continue; }
    w->fd = fd;
    break;
  }
  freeaddrinfo(list);
  if (w->fd == UDP_BAD) return -1;
  bqws_opts opts = {
    .io = { .user = w, .send_fn = ws_write, .recv_fn = ws_read },
    .limits = { .max_memory_used = 1024*1024, .max_recv_msg_size = sizeof w->packet,
                .max_recv_queue_messages = 256, .max_handshake_size = 16384 }
  };
  bqws_client_opts client = { .host = host, .path = url.path && *url.path ? url.path : "/" };
  w->ws = bqws_new_client(&opts, &client);
  if (!w->ws) { ws_close(t, 0); return -1; }
  w->deadline = cw__net_wall_ms() + 10000;
  return 0;
}

static bool ws_send(cw_net_transport *t, int link, const void *data, int len) {
  websocket_t *w = (websocket_t *)t;
  if (link || !w->announced || !data || len < 1 || (size_t)len > sizeof w->packet ||
      bqws_get_state(w->ws) != BQWS_STATE_OPEN || bqws_get_stats(w->ws).send.queued_messages >= 256) return false;
  bqws_send_binary(w->ws, data, (size_t)len);
  bqws_update_io_write(w->ws);
  return bqws_get_state(w->ws) == BQWS_STATE_OPEN;
}

static bool ws_poll(cw_net_transport *t, double now, cw_net_event *out) {
  websocket_t *w = (websocket_t *)t;
  if (!w->ws) return false;
  if (!w->announced && cw__net_wall_ms() >= w->deadline) goto disconnected;
  if (w->dialing) {
#ifdef _WIN32
    WSAPOLLFD f = { .fd = w->fd, .events = POLLWRNORM };
    int ready = WSAPoll(&f, 1, 0);
#else
    struct pollfd f = { .fd = w->fd, .events = POLLOUT };
    int ready = poll(&f, 1, 0);
#endif
    if (!ready || (ready < 0 && ws_pending())) return false;
    int error = 0;
    socklen_t length = sizeof error;
    if (ready < 0 || getsockopt(w->fd, SOL_SOCKET, SO_ERROR, (void *)&error, &length) || error) goto disconnected;
    w->dialing = false;
  }
  bqws_update(w->ws);
  if (!w->announced && bqws_get_state(w->ws) == BQWS_STATE_OPEN) {
    w->announced = true;
    *out = (cw_net_event){ .type = CW_NET_EV_CONNECT };
    return true;
  }
  bqws_msg *msg = w->announced ? bqws_recv(w->ws) : NULL;
  if (msg) {
    if (msg->type != BQWS_MSG_BINARY || msg->size > sizeof w->packet) {
      bqws_free_msg(msg);
      goto disconnected;
    }
    memcpy(w->packet, msg->data, msg->size);
    *out = (cw_net_event){ .type = CW_NET_EV_MESSAGE, .data = w->packet, .len = (int)msg->size };
    bqws_free_msg(msg);
    return true;
  }
  if (!bqws_is_closed(w->ws) && !bqws_get_error(w->ws)) return false;
disconnected:
  ws_close(t, 0);
  *out = (cw_net_event){ .type = CW_NET_EV_DISCONNECT };
  return true;
}

static void ws_destroy(cw_net_transport *t) {
  ws_close(t, 0);
  cw_free(t);
}

cw_net_transport *cw_net_websocket_new(void) {
  if (!udp_startup()) return NULL;
  websocket_t *w = cw_calloc(1, sizeof *w, CW_MEM_CORE);
  w->fd = UDP_BAD;
  w->t = (cw_net_transport){ .name = "websocket", .props = CW_NET_TRANSPORT_RELIABLE | CW_NET_TRANSPORT_ORDERED,
    .open = ws_open, .send = ws_send, .poll = ws_poll, .close = ws_close, .destroy = ws_destroy };
  return &w->t;
}
