use std::io::{Read, Write};
use std::net::TcpListener;
use std::thread::JoinHandle;

/// A server that gives these answers in turn, each a status with headers and a body. A body
/// is JSON unless the headers say something else.
pub struct Server {
    pub address: String,
    requests: JoinHandle<Vec<String>>,
}

impl Server {
    pub fn new(answers: &[(&str, &str)]) -> Self {
        let answers: Vec<_> = answers
            .iter()
            .map(|(head, body)| {
                let length = body.len();
                let json = match body.is_empty() || head.contains("content-type") {
                    true => "",
                    false => "\r\ncontent-type: application/json; charset=utf-8",
                };
                format!(
                    "HTTP/1.1 {head}{json}\r\ncontent-length: {length}\r\nconnection: close\r\n\r\n{body}"
                )
            })
            .collect();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = format!("http://{}/api", listener.local_addr().unwrap());
        let answer = move |answer: &String| {
            let mut stream = listener.accept().unwrap().0;
            let request = read_request(&mut stream);
            stream.write_all(answer.as_bytes()).unwrap();
            request
        };
        let requests = std::thread::spawn(move || answers.iter().map(answer).collect());
        Self { address, requests }
    }

    /// What was asked, once every answer is given.
    pub fn requests(self) -> Vec<String> {
        self.requests.join().unwrap()
    }
}

fn read_request(stream: &mut impl Read) -> String {
    let mut request = String::new();
    loop {
        let mut buffer = [0; 4096];
        let count = stream.read(&mut buffer).unwrap();
        request += std::str::from_utf8(&buffer[..count]).unwrap();
        let Some((head, body)) = request.split_once("\r\n\r\n") else {
            continue;
        };
        let length = head
            .lines()
            .find_map(|line| line.strip_prefix("content-length: "))
            .map_or(0, |length| length.parse().unwrap());
        if body.len() >= length {
            return request;
        }
    }
}
