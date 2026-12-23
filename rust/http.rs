use super::runtime::visible;
use serde::Serialize;
use serde::de::Error as _;
use serde_json::{Map, Value};
use std::error::Error as _;
use std::fmt;
use std::time::Duration;

/// One operation of the contract, with everything it sends.
pub trait Operation: Serialize + serde::de::DeserializeOwned {
    const CALL: Call;
    type Answer;
    /// Why the server can say no, by status.
    type Refusal;

    fn answer(reply: &Reply) -> serde_json::Result<Self::Answer>;
    fn refusal(reply: &Reply) -> serde_json::Result<Self::Refusal>;
}

/// How an operation becomes a request.
#[derive(Debug)]
pub struct Call {
    pub operation: &'static str,
    pub method: &'static str,
    pub path: &'static str,
    pub parameters: &'static [Parameter],
    /// The field that holds the body, and the content type of that body.
    pub body: Option<(&'static str, &'static str)>,
    /// Every status that the contract has for the operation, as the first and the last of a range.
    pub statuses: &'static [(u16, u16)],
}

#[derive(Debug)]
pub struct Parameter {
    pub field: &'static str,
    pub name: &'static str,
    pub place: Place,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Place {
    Path,
    /// A list repeats the name for each value.
    Query,
    /// A list is one value, with commas.
    JoinedQuery,
    Header,
}

/// What the server answered, before a type reads it.
#[derive(Debug, Clone)]
pub struct Reply {
    pub call: &'static Call,
    pub status: u16,
    pub headers: reqwest::header::HeaderMap,
    pub text: String,
}

impl Reply {
    pub fn json<T: serde::de::DeserializeOwned>(&self) -> serde_json::Result<T> {
        serde_json::from_str(&self.text)
    }

    /// Accepts an answer that is only a status. With a body it is another one, such as a
    /// login page.
    pub fn nothing(&self) -> serde_json::Result<()> {
        match self.text.as_str() {
            "" => Ok(()),
            _ => Err(serde_json::Error::custom("the contract has no body for it")),
        }
    }

    /// Reads a struct of headers and a body, which is JSON unless it has a type of text.
    pub fn parts<T>(&self, names: &[&str], text_types: &[&str]) -> serde_json::Result<T>
    where
        T: serde::de::DeserializeOwned,
    {
        let mut parts = Map::new();
        for name in names {
            if let Some(value) = self.header(name) {
                parts.insert((*name).to_owned(), value.into());
            }
        }
        if !text_types.is_empty() {
            let found = self.header("content-type").unwrap_or("none");
            let essence = found.split(';').next().unwrap_or_default().trim();
            if !text_types
                .iter()
                .any(|own| own.eq_ignore_ascii_case(essence))
            {
                let reason = format!("its content type is {found}");
                return Err(serde_json::Error::custom(reason));
            }
            parts.insert("body".to_owned(), self.text.as_str().into());
        } else if !self.text.is_empty() {
            parts.insert("body".to_owned(), self.json()?);
        }
        serde_json::from_value(parts.into())
    }

    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers.get(name)?.to_str().ok()
    }

    /// A status that the contract doesn't have can come from something before the server,
    /// such as a login page, so it never counts as done.
    pub fn is_refusal(&self) -> bool {
        self.status >= 400 || !self.is_known()
    }

    fn is_known(&self) -> bool {
        let mut statuses = self.call.statuses.iter();
        statuses.any(|(first, last)| (first..=last).contains(&&self.status))
    }

    /// What the log of the server knows this answer by.
    fn trace(&self) -> String {
        let id = self.header("x-correlation-id").unwrap_or("none");
        let operation = self.call.operation;
        format!("operation {operation}, correlation id {}", visible(id))
    }
}

/// Why there is no answer. The text is a sentence for a person.
#[derive(Debug)]
pub enum Error<R> {
    /// These values can't make a request, so nothing was sent.
    Invalid(String),
    /// The server can't be reached, or its answer never came.
    Lost {
        call: &'static Call,
        source: reqwest::Error,
    },
    /// The server said no.
    Refused { reply: Box<Reply>, refusal: R },
    /// The types of the contract can't read the answer.
    Unreadable {
        reply: Box<Reply>,
        source: serde_json::Error,
    },
    /// The server did only a part of it. The text says what counts the rest.
    Incomplete(String),
    /// The answer can't be written to the output.
    Output(std::io::Error),
}

impl<R> Error<R> {
    /// 2 for wrong use and 1 for anything else.
    pub fn exit_code(&self) -> std::process::ExitCode {
        match self {
            Self::Invalid(_) => 2.into(),
            _ => 1.into(),
        }
    }
}

impl<R: fmt::Debug> std::error::Error for Error<R> {}

impl<R> fmt::Display for Error<R> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Invalid(reason) => f.write_str(&visible(reason)),
            Self::Lost { call, source } if source.is_connect() => {
                write!(f, "Can't reach the server for {}", call.operation)?;
                write_causes(f, source)
            }
            Self::Lost { call, source } => {
                write!(f, "The answer to {} got lost", call.operation)?;
                write_causes(f, source)?;
                write_doubt(f, call)
            }
            Self::Refused { reply, .. } => write_refusal(f, reply),
            Self::Unreadable { reply, source } => {
                write!(
                    f,
                    "The server answered with status {}, but the answer can't be read: {}\n({})",
                    reply.status,
                    visible(&source.to_string()),
                    reply.trace(),
                )?;
                match reply.status {
                    400.. => Ok(()),
                    _ => write_doubt(f, reply.call),
                }
            }
            Self::Incomplete(reason) => write!(f, "Not everything was done: {reason}"),
            Self::Output(source) => write!(f, "Can't write the answer: {source}"),
        }
    }
}

fn write_causes(f: &mut fmt::Formatter<'_>, error: &reqwest::Error) -> fmt::Result {
    let mut cause = error.source();
    while let Some(error) = cause {
        write!(f, ": {error}")?;
        cause = error.source();
    }
    Ok(())
}

/// Without a clear answer to a change, only the person can find out.
fn write_doubt(f: &mut fmt::Formatter<'_>, call: &Call) -> fmt::Result {
    match call.method {
        "GET" => Ok(()),
        _ => f.write_str("\nThe server may have done it. Look before you try again."),
    }
}

/// The server's own sentence, its code and its details.
fn write_refusal(f: &mut fmt::Formatter<'_>, reply: &Reply) -> fmt::Result {
    if reply.status < 400 {
        let (status, trace) = (reply.status, reply.trace());
        write!(
            f,
            "The server answered with status {status}, which the contract doesn't have\n({trace})"
        )?;
        return write_doubt(f, reply.call);
    }
    let is_unknown = reply.status == 404 && !reply.is_known();
    if is_unknown || matches!(reply.status, 405 | 501) {
        let operation = reply.call.operation;
        return write!(
            f,
            "The server doesn't know {operation}. It is older than this program."
        );
    }
    let body: Value = reply.json().unwrap_or_default();
    match body["message"].as_str() {
        Some(message) => f.write_str(&visible(message))?,
        None => write!(f, "The server answered with status {}", reply.status)?,
    }
    if let Some(code) = body["code"].as_str() {
        write!(f, " ({})", visible(code))?;
    }
    for (name, value) in body["details"].as_object().into_iter().flatten() {
        let text = value.as_str().map_or(value.to_string(), str::to_owned);
        write!(f, "\n  {}: {}", visible(name), visible(&text))?;
    }
    if reply.status >= 500 {
        write!(f, "\n({})", reply.trace())?;
    }
    Ok(())
}

/// Sends operations to one server. It has no `Debug`, which would show the token.
#[derive(Clone)]
pub struct Client {
    http: reqwest::Client,
    server: String,
    token: Option<String>,
}

impl Client {
    /// `server` is the address that the paths of the contract come after, without a query.
    pub fn new(server: &str, token: Option<&str>) -> Self {
        let agent = concat!(env!("CARGO_PKG_NAME"), "/", env!("CARGO_PKG_VERSION"));
        let http = reqwest::Client::builder()
            .user_agent(agent)
            // A redirect is an answer, and the token is for this server only.
            .redirect(reqwest::redirect::Policy::none())
            // Only `call` sends anything again, and it says so.
            .retry(reqwest::retry::never())
            .build()
            .expect("the HTTP client starts");
        Self {
            http,
            server: server.to_owned(),
            token: token.map(str::to_owned),
        }
    }

    pub async fn send<O: Operation>(&self, operation: &O) -> Result<O::Answer, Error<O::Refusal>> {
        let fields =
            serde_json::to_value(operation).map_err(|error| Error::Invalid(error.to_string()))?;
        read::<O>(self.call(&O::CALL, &fields).await?)
    }

    /// Sends the fields of an operation, and leaves the answer as the server wrote it.
    pub async fn call<R>(&self, call: &'static Call, fields: &Value) -> Result<Reply, Error<R>> {
        loop {
            let request = self.request(call, fields).map_err(Error::Invalid)?;
            let lost = |source| Error::Lost { call, source };
            let response = self.http.execute(request).await.map_err(lost)?;
            let reply = Reply {
                call,
                status: response.status().as_u16(),
                headers: response.headers().clone(),
                text: response.text().await.map_err(lost)?,
            };
            // The server did nothing yet, so the same request can go again.
            let wait = reply
                .header("retry-after")
                .and_then(|value| value.parse().ok());
            let Some(seconds) = wait.filter(|_| reply.status == 429) else {
                return Ok(reply);
            };
            eprintln!("The server is busy. Going on in {seconds} seconds.");
            tokio::time::sleep(Duration::from_secs(seconds)).await;
        }
    }

    /// The address of the server, checked alone so that a path can't end up in its query.
    fn address(&self) -> Result<reqwest::Url, String> {
        let server = &self.server;
        let address = reqwest::Url::parse(server)
            .map_err(|error| format!("\"{server}\" isn't an address: {error}"))?;
        if !matches!(address.scheme(), "http" | "https") {
            return Err(format!(
                "\"{server}\" has to start with http:// or https://"
            ));
        }
        if address.query().or(address.fragment()).is_some() {
            return Err(format!("\"{server}\" can't have a ? or a #"));
        }
        Ok(address)
    }

    fn request(&self, call: &Call, fields: &Value) -> Result<reqwest::Request, String> {
        let mut path = call.path.to_owned();
        let mut query = Vec::new();
        let mut headers = Vec::new();
        for Parameter { field, name, place } in call.parameters {
            let Some(value) = fields.get(field) else {
                continue;
            };
            let values = plain(value);
            match place {
                Place::Path => {
                    let segment = segment(name, &values.concat())?;
                    path = path.replace(&format!("{{{name}}}"), &segment);
                }
                Place::Query => query.extend(values.into_iter().map(|value| (*name, value))),
                Place::JoinedQuery => query.push((*name, values.join(","))),
                Place::Header => headers.push((*name, values.join(","))),
            }
        }
        let mut address = self.address()?;
        let base = address.path().trim_end_matches('/');
        address.set_path(&format!("{base}{path}"));
        if !query.is_empty() {
            address.query_pairs_mut().extend_pairs(query);
        }
        let method = reqwest::Method::from_bytes(call.method.as_bytes())
            .map_err(|error| error.to_string())?;
        let mut request = self.http.request(method, address);
        for (name, value) in headers {
            request = request.header(name, value);
        }
        if let Some(token) = &self.token {
            request = request.bearer_auth(token);
        }
        let body = call
            .body
            .and_then(|(field, content_type)| Some((fields.get(field)?, content_type)));
        if let Some((body, content_type)) = body {
            let text = match body {
                Value::String(text) if content_type.starts_with("text/") => text.clone(),
                body => body.to_string(),
            };
            request = request.header("content-type", content_type).body(text);
        }
        request.build().map_err(|error| error.to_string())
    }
}

/// Reads a reply as the types of the contract.
pub fn read<O: Operation>(reply: Reply) -> Result<O::Answer, Error<O::Refusal>> {
    let read = if reply.is_refusal() {
        O::refusal(&reply).map(Err)
    } else {
        O::answer(&reply).map(Ok)
    };
    let reply = Box::new(reply);
    match read {
        Ok(Ok(answer)) => Ok(answer),
        Ok(Err(refusal)) => Err(Error::Refused { reply, refusal }),
        Err(source) => Err(Error::Unreadable { reply, source }),
    }
}

/// Like `read`, for a caller that doesn't know the types.
pub fn read_any<O: Operation>(reply: Reply) -> Result<(), Error<()>> {
    match read::<O>(reply) {
        Ok(_) => Ok(()),
        Err(Error::Refused { reply, .. }) => Err(Error::Refused { reply, refusal: () }),
        Err(Error::Unreadable { reply, source }) => Err(Error::Unreadable { reply, source }),
        Err(_) => unreachable!("reading sends nothing"),
    }
}

/// Whether the types of the contract accept these fields.
pub fn check<O: Operation>(fields: &Value) -> serde_json::Result<()> {
    O::deserialize(fields).map(drop)
}

/// The texts of one value or a list of them, as they go in an address or a header.
fn plain(value: &Value) -> Vec<String> {
    match value {
        Value::Array(items) => items.iter().flat_map(plain).collect(),
        Value::String(text) => vec![text.clone()],
        value => vec![value.to_string()],
    }
}

/// An empty value or dots would turn the address into that of another operation.
fn segment(name: &str, value: &str) -> Result<String, String> {
    if matches!(value, "" | "." | "..") {
        return Err(format!("{name} can't be \"{value}\""));
    }
    let bytes = value.bytes().map(|byte| match byte {
        b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
            char::from(byte).to_string()
        }
        byte => format!("%{byte:02X}"),
    });
    Ok(bytes.collect())
}
