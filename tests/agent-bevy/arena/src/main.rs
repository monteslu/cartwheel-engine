// Headless scoreboard for the same authoritative match as the native peer.
use bevy::prelude::*;
use serde_json::{Value, json};
use std::{env, io, net::TcpStream};
use tungstenite::{Message, WebSocket, client};

#[derive(Component)]
struct Player(usize, u8);
#[derive(Resource, Default)]
struct Snapshot([u8; 4]);

fn update(snapshot: Res<Snapshot>, mut players: Query<&mut Player>) {
    for mut player in &mut players {
        player.1 = snapshot.0[player.0];
    }
}

fn apply(app: &mut App, data: &[u8]) -> Value {
    app.insert_resource(Snapshot(data[1..].try_into().unwrap()));
    app.update();
    let world = app.world_mut();
    let mut scores = [0; 4];
    for player in world.query::<&Player>().iter(world) {
        scores[player.0] = player.1;
    }
    json!(scores)
}

type Socket = WebSocket<TcpStream>;

fn send(ws: &mut Socket, data: &[u8]) {
    ws.send(Message::binary(data.to_vec())).unwrap();
}
fn receive(ws: &mut Socket) -> Option<Vec<u8>> {
    loop {
        let message = match ws.read() {
            Err(tungstenite::Error::Protocol(
                tungstenite::error::ProtocolError::ResetWithoutClosingHandshake,
            )) => return None,
            other => other.unwrap(),
        };
        match message {
            Message::Binary(bytes) if bytes.len() >= 5 => return Some(bytes.to_vec()),
            Message::Close(_) => return None,
            Message::Ping(_) | Message::Pong(_) => continue,
            _ => panic!("Unexpected packet"),
        }
    }
}
fn word(data: &[u8]) -> u32 {
    u32::from_le_bytes(data[..4].try_into().unwrap())
}

struct Peer {
    port: u16,
    camera: bool,
    slot: u32,
    ticket: [u8; 16],
}
impl Peer {
    fn snapshot<'a>(&self, packet: &'a [u8]) -> Option<&'a [u8]> {
        match packet[0] {
            1 if self.camera => Some(&packet[9..]),
            10 if !self.camera && word(&packet[1..]) == self.slot => Some(&packet[17..]),
            _ => None,
        }
    }

    fn connect(&mut self, resume: bool) -> (Socket, Option<Vec<u8>>) {
        let path = if self.camera {
            "/flag?spectate=1"
        } else {
            "/flag"
        };
        let addr = format!("127.0.0.1:{}", self.port);
        let stream = TcpStream::connect(&addr).unwrap();
        stream.set_nodelay(true).unwrap();
        let (mut ws, _) = client(format!("ws://{addr}{path}"), stream).unwrap();
        let ready = receive(&mut ws).unwrap();
        assert_eq!((ready.len(), ready[0]), (5, 3));
        send(&mut ws, if resume { &self.ticket } else { &[0] });
        let hello = receive(&mut ws).unwrap();
        assert_eq!(hello.len(), 21);
        assert_eq!(
            hello[0],
            if resume {
                4
            } else if self.camera {
                8
            } else {
                9
            }
        );
        let slot = word(&hello[1..]);
        if resume {
            assert_eq!(slot, self.slot);
        }
        self.slot = slot;
        self.ticket.copy_from_slice(&hello[5..]);
        let mut restored = None;
        if resume {
            loop {
                let packet = receive(&mut ws).unwrap();
                if packet[0] == 6 {
                    break;
                }
                if let Some(data) = self.snapshot(&packet) {
                    restored = Some(data.to_vec());
                }
            }
            assert_eq!(restored.as_ref().unwrap().len(), 5);
        }
        (ws, restored)
    }
}

fn main() {
    let mut args = env::args().skip(1);
    let id: u8 = args.next().unwrap().parse().unwrap();
    let camera = id == 5;
    let mut peer = Peer {
        port: args.next().unwrap().parse().unwrap(),
        camera,
        slot: 0,
        ticket: [0; 16],
    };
    let mut app = App::new();
    app.add_systems(Update, update);
    for i in 0..4 {
        app.world_mut().spawn(Player(i, 0));
    }
    let mut socket: Option<Socket> = None;
    for line in io::stdin().lines() {
        let cmd: Value = serde_json::from_str(&line.unwrap()).unwrap();
        if cmd["disconnect"] == true {
            socket.take().unwrap().close(None).unwrap();
            println!("{}", json!({"offline":true}));
            continue;
        }
        let round = u8::try_from(cmd["round"].as_u64().unwrap()).unwrap();
        let claim = cmd["claim"] == true;
        let resume = cmd["resume"] == true;
        let (mut ws, mut restored) = match socket.take() {
            Some(ws) => (ws, None),
            None => peer.connect(resume),
        };
        let request = [0x49, round + 1, 0, 0, 0, id, round, claim as u8];
        if camera && claim {
            send(&mut ws, &request);
            while receive(&mut ws).is_some() {}
            (ws, restored) = peer.connect(true);
        }
        let mut result = json!({"round":round});
        if resume {
            let data = restored.as_ref().unwrap();
            assert_eq!(data[0], round - 1, "missed round");
            result["restored"] = apply(&mut app, data);
        }
        send(&mut ws, if camera { &[0; 4] } else { &request });
        let mut synced = !camera;
        if camera && let Some(data) = restored.filter(|data| data[0] == round) {
            result["scores"] = apply(&mut app, &data);
        }
        while !synced || result["scores"].is_null() {
            let packet = receive(&mut ws).unwrap();
            if packet[0] == 6 {
                synced = true;
            }
            if let Some(data) = peer.snapshot(&packet)
                && data[0] == round
            {
                if !camera {
                    assert_eq!(word(&packet[13..]), u32::from(round) + 1);
                }
                result["scores"] = apply(&mut app, data);
            }
        }
        println!("{result}");
        socket = Some(ws);
    }
}
