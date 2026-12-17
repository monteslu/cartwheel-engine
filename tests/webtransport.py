"""Optional loopback investigation. No server dependency in the engine."""
import asyncio
from datetime import datetime, timedelta, timezone
from ipaddress import ip_address
import json
import os
import secrets
from tempfile import TemporaryDirectory
from pathlib import Path

from aioquic.asyncio import QuicConnectionProtocol, serve
from aioquic.h3.connection import H3Connection, H3_ALPN
from aioquic.h3.events import DatagramReceived, HeadersReceived, WebTransportStreamDataReceived
from aioquic.quic.configuration import QuicConfiguration
from aioquic.quic.events import ProtocolNegotiated, ConnectionTerminated
from cryptography import x509
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec
from playwright.async_api import async_playwright

HOST = '127.0.0.1'
PACKET = 1200


def configuration():
    key = ec.generate_private_key(ec.SECP256R1())
    name = x509.Name([x509.NameAttribute(x509.NameOID.COMMON_NAME, HOST)])
    now = datetime.now(timezone.utc)
    cert = (x509.CertificateBuilder().subject_name(name).issuer_name(name)
            .public_key(key.public_key()).serial_number(x509.random_serial_number())
            .not_valid_before(now - timedelta(minutes=1))
            .not_valid_after(now + timedelta(hours=1))
            .add_extension(x509.SubjectAlternativeName([x509.IPAddress(ip_address(HOST))]), False)
            .sign(key, hashes.SHA256()))
    return QuicConfiguration(is_client=False, alpn_protocols=H3_ALPN,
                             max_datagram_frame_size=65536, max_datagram_size=1350,
                             certificate=cert, private_key=key)


def relay(paths, origin, stats):
    peers = {}

    class Relay(QuicConnectionProtocol):
        slot = None

        def quic_event_received(self, event):
            if isinstance(event, ConnectionTerminated) and self.slot is not None:
                peers.pop(self.slot, None)
            if isinstance(event, ProtocolNegotiated):
                self.h3 = H3Connection(self._quic, enable_webtransport=True)
            if not hasattr(self, 'h3'):
                return
            for item in self.h3.handle_event(event):
                if isinstance(item, HeadersReceived):
                    h = dict(item.headers)
                    slot = paths.get(h.get(b':path'))
                    if (slot is None or slot in peers or self.slot is not None or
                            h.get(b':method') != b'CONNECT' or h.get(b':protocol') != b'webtransport' or
                            h.get(b'origin') != origin.encode()):
                        self.h3.send_headers(item.stream_id, [(b':status', b'403')], end_stream=True)
                        continue
                    self.pending = {}
                    self.slot = slot
                    self.stream = item.stream_id
                    peers[slot] = self
                    self.h3.send_headers(self.stream, [(b':status', b'200'),
                                                      (b'sec-webtransport-http3-draft', b'draft02')])
                if self.slot is None or (other := peers.get(1 - self.slot)) is None:
                    continue
                if isinstance(item, DatagramReceived) and item.stream_id == self.stream:
                    if 0 < len(item.data) <= PACKET:
                        stats['datagrams'] += 1
                        other.h3.send_datagram(other.stream, item.data)
                        other.transmit()
                if isinstance(item, WebTransportStreamDataReceived) and item.session_id == self.stream:
                    buf = self.pending.setdefault(item.stream_id, bytearray())
                    if len(buf) + len(item.data) > PACKET or len(self.pending) > 8:
                        self.close()
                        return
                    buf.extend(item.data)
                    if item.stream_ended:
                        del self.pending[item.stream_id]
                        if buf:
                            stats['streams'] += 1
                            stream = other.h3.create_webtransport_stream(other.stream, is_unidirectional=True)
                            other._quic.send_stream_data(stream, bytes(buf), end_stream=True)
                            other.transmit()
    return Relay


async def sessions(page, stats, root):
    dump = root / 'state.json'
    env = dict(os.environ, CW_TEST_WEBTRANSPORT='1', CW_SIMULATE='1', CW_FRAMES='3',
               CW_WORKERS='0', CW_DEBUG_DUMP=str(dump), SDL_VIDEODRIVER='invalid',
               SDL_AUDIODRIVER='invalid')
    stats.update(streams=0, datagrams=0, dropped=0)
    with (root / 'unit.log').open('wb') as log:
        proc = await asyncio.create_subprocess_exec(
            'build/native/tests/unit/unit_net', env=env, stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE, stderr=log)
        try:
            complete = False
            while line := await proc.stdout.readline():
                if line.startswith(b'CW_BROWSER_DONE'):
                    complete = True
                if not line.startswith(b'CW_PACKET '):
                    continue
                _, slot, payload = line.split()
                data = bytes.fromhex(payload.decode())
                # Drop one reliable message after the session handshake.
                if not stats['dropped'] and len(data) > 12 and data[12] == 40:
                    stats['dropped'] += 1
                    proc.stdin.write(b'drop\n')
                else:
                    packet = await asyncio.wait_for(page.evaluate('forward', [int(slot), list(data)]), 3)
                    proc.stdin.write(bytes(packet).hex().encode() + b'\n')
                await proc.stdin.drain()
            if (await proc.wait() or not complete or not stats['dropped'] or
                    json.loads(dump.read_text())['unit.failed']):
                raise RuntimeError('session failed: ' + (root / 'unit.log').read_text()[-1800:])
            print(json.dumps(stats))
        finally:
            if proc.returncode is None:
                proc.kill()
                await proc.wait()


async def run(browser, config, urls, origin, stats):
    page = await browser.new_page()
    await page.goto(origin, timeout=4000)
    pin = list(config.certificate.fingerprint(hashes.SHA256()))
    sizes = await page.evaluate("""async ([urls, pin]) => {
        window.peers = await Promise.all(urls.map(async url => {
            const t = new WebTransport(url, {requireUnreliable:true,
                serverCertificateHashes:[{algorithm:'sha-256',value:new Uint8Array(pin)}]});
            await t.ready;
            return {t, streams:t.incomingUnidirectionalStreams.getReader(), send:t.datagrams.writable.getWriter(), recv:t.datagrams.readable.getReader()};
        }));
        window.forward = async ([from, bytes]) => {
            const data = Uint8Array.from(bytes);
            const tx = peers[from], rx = peers[1-from];
            if (!data.length || data.length > 1200) throw Error('invalid packet');
            if (data.length > Math.min(tx.t.datagrams.maxDatagramSize, rx.t.datagrams.maxDatagramSize)) {
                const writer = (await tx.t.createUnidirectionalStream()).getWriter();
                await writer.write(data);
                await writer.close();
                const stream = await rx.streams.read();
                const reader = stream.value.getReader(), bytes = [];
                while (true) {
                    const {done,value} = await reader.read();
                    if (done) return bytes;
                    bytes.push(...value);
                    if (bytes.length > 1200) throw Error('oversized stream');
                }
            }
            await tx.send.write(data);
            const {done,value} = await peers[1-from].recv.read();
            if (done) throw Error('disconnected');
            return Array.from(value);
        };
        return peers.map(p=>p.t.datagrams.maxDatagramSize);
    }""", [urls, pin])
    print(json.dumps(dict(browser=browser.version, maxDatagramSize=sizes)), flush=True)
    for n in [1, 125, 126, 1024, 1025, 1100, PACKET]:
        for slot in range(2):
            sent = secrets.token_bytes(n)
            received = await asyncio.wait_for(page.evaluate('forward', [slot,list(sent)]), 3)
            if bytes(received) != sent:
                raise RuntimeError('packet changed')
    if stats['streams'] + stats['datagrams'] != 14 or not stats['datagrams']:
        raise RuntimeError('missing browser packets')
    if min(sizes) < PACKET and not stats['streams']:
        raise RuntimeError('missing stream fallback')
    print(json.dumps(dict(boundaryPackets=stats.copy())))
    with TemporaryDirectory() as temp:
        await sessions(page, stats, Path(temp))
    await page.evaluate('peers.forEach(p=>p.t.close())')


async def main():
    config = configuration()
    stats = dict(streams=0, datagrams=0)
    paths = {('/' + secrets.token_hex(16)).encode(): i for i in range(2)}

    async def index(reader, writer):
        await asyncio.wait_for(reader.readuntil(b'\r\n\r\n'), 3)
        writer.write(b'HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nConnection: close\r\n\r\n<title>loopback</title>')
        await writer.drain()
        writer.close()

    http = await asyncio.start_server(index, HOST, 0)
    origin = f'http://{HOST}:{http.sockets[0].getsockname()[1]}'
    server = await serve(HOST, 0, configuration=config, create_protocol=relay(paths, origin, stats))
    try:
        port = server._transport.get_extra_info('sockname')[1]
        urls = [f'https://{HOST}:{port}' + path.decode() for path in paths]
        async with async_playwright() as pw:
            browser = await pw.chromium.launch(executable_path=os.getenv('CHROMIUM'),
                                                args=['--disable-gpu','--disable-webgl'])
            try:
                await asyncio.wait_for(run(browser, config, urls, origin, stats), 30)
            finally:
                await browser.close()
    finally:
        server.close()
        http.close()
        await http.wait_closed()


if __name__ == '__main__':
    asyncio.run(main())
