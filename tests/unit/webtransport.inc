/* Optional browser relay check. Each endpoint has a separate loopback link
 * to a bridge. Only packets returned by the external browser reach the
 * opposite session. The session clock is virtual, not a latency measure. */
static int browser_received;
static void browser_large(cw_net_session *s, int from, const uint8_t *data, int len, void *expected) {
  (void)s;
  CHECK_EQ_INT(from, 0);
  CHECK(len == 20000 && !memcmp(data, expected, 20000));
  browser_received++;
}

static void browser_channels(void) {
  cw_net_loopback *hub = cw_net_loopback_new();
  cw_net_transport *edges[2];
  cw_net_session *players[2];
  for (int i = 0; i < 2; ++i) {
    edges[i] = cw_net_loopback_endpoint(hub, i ? "right" : "left");
    cw_net_transport *local = cw_net_loopback_endpoint(hub, i ? "b" : "a");
    local->props = 0;
    players[i] = cw_net_session_new(&(cw_net_session_desc){local, i, 0xC0DE, 0});
    CHECK(cw_net_connect(players[i], i ? "loop:right" : "loop:left"));
  }
  int sent = 0;
  browser_received = 0;
  uint8_t data[20000];
  for (size_t i = 0; i < sizeof data; ++i) data[i] = (uint8_t)(i * 7 + i / 251);
  memset(&rx, 0, sizeof rx);
  cw_net_on_large(players[1], 66, browser_large, data);
  cw_net_on_message(players[1], 40, on_rel, NULL);
  for (int frame = 0; frame < 600; frame++) {
    double now = frame * DT;
    for (int i = 0; i < 2; ++i) cw_net_poll(players[i], now);
    for (int i = 0; i < 2; ++i) {
      cw_net_event e;
      while (edges[i]->poll(edges[i], now, &e)) {
        if (e.type != CW_NET_EV_MESSAGE) continue;
        if (e.len <= 0 || e.len > CW_NET_MAX_PACKET) { CHECK(false); goto cleanup; }
        char hex[2 * CW_NET_MAX_PACKET + 2];
        for (int j = 0; j < e.len; j++) snprintf(hex + j * 2, 3, "%02x", (unsigned)e.data[j]);
        printf("CW_PACKET %d %s\n", i, hex);
        fflush(stdout);
        char reply[sizeof hex];
        if (!fgets(reply, sizeof reply, stdin)) { CHECK(false); goto cleanup; }
        if (!strcmp(reply, "drop\n")) continue;
        reply[strcspn(reply, "\r\n")] = 0;
        if (strcmp(reply, hex)) { CHECK(false); goto cleanup; }
        cw_net_transport *dest = edges[1-i];
        CHECK(dest->send(dest, 0, e.data, e.len));
      }
    }
    if (cw_net_peer_connected(players[0], 1) && cw_net_peer_connected(players[1], 0)) {
      if (sent < 8) {
        CHECK(cw_net_send(players[0], 1, CW_NET_RELIABLE, 40, &sent, sizeof sent));
        sent++;
      } else if (sent == 8 && rx.rel_next == 8) {
        CHECK(cw_net_send_large(players[0], 1, 66, data, sizeof data));
        sent++;
      }
    }
    if (browser_received) break;
  }
  CHECK_EQ_INT(rx.rel_next, 8);
  CHECK_EQ_INT(rx.rel_bad, 0);
  CHECK_EQ_INT(browser_received, 1);
  CHECK(cw_net_get_peer_stats(players[0], 1).resends > 0);
  puts("CW_BROWSER_DONE");
  fflush(stdout);
cleanup:
  for (int i = 0; i < 2; ++i) {
    cw_net_session_free(players[i]);
    cw_net_transport_destroy(edges[i]);
  }
  cw_net_loopback_free(hub);
}
