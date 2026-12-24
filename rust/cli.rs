use super::commands::COMMANDS;
use super::http::{Call, Client, Error, Form, Reply};
use super::runtime::{date, is_control, visible};
use clap::builder::{BoolValueParser, PossibleValue, PossibleValuesParser};
use clap::builder::{TypedValueParser, ValueParser};
use clap::parser::ValueSource;
use clap::{Arg, ArgAction, ArgMatches};
use serde_json::{Map, Number, Value};
use std::io::{ErrorKind, IsTerminal, Read, Write};

/// An operation of the contract as a command.
pub struct Command {
    pub name: &'static [&'static str],
    pub help: &'static str,
    pub call: &'static Call,
    /// Checks the fields of a request with the types of the contract.
    pub check: fn(&Value) -> serde_json::Result<()>,
    /// Reads an answer with the types of the contract.
    pub read: fn(Reply) -> Result<(), Error<()>>,
    pub effect: Effect,
    pub permissions: &'static [&'static str],
    pub arguments: &'static [Argument],
    /// The parameter and the field of the answer that hold the token of the next page. Only
    /// an operation that changes nothing has them, because each page sends it again.
    pub page: Option<(&'static str, &'static str)>,
    /// Whether the answer is a list.
    pub is_list: bool,
    /// The field that holds the items. Without one the list is the whole answer.
    pub items: Option<&'static str>,
    pub columns: &'static [&'static str],
    /// What stands above each column.
    pub heads: &'static [&'static str],
    pub failures: &'static [Failures],
    /// Where its answers have times, each with the statuses of its answer.
    pub times: &'static [((u16, u16), &'static Times)],
}

/// What says that the server failed or didn't do a part, in the answers with these statuses.
pub struct Failures {
    pub statuses: (u16, u16),
    pub name: &'static str,
    /// Whether it is the whole body, and not a field of it.
    pub is_body: bool,
    /// The values, as JSON, that are a failure. Without any it counts or lists them.
    pub values: &'static [&'static str],
}

/// What an operation does on the server.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Effect {
    Read,
    Change,
    /// Needs a yes, also when the contract doesn't say what the operation does. A field that
    /// is harmless can make it unnecessary.
    Destroy,
    /// The same, but only a person can confirm a value of these arguments that isn't
    /// harmless, and `--yes` doesn't count.
    DestroyByPerson(&'static [&'static str]),
}

/// Where a value of the contract has numbers that are times.
pub enum Times {
    /// The number is a time since 1970. The text is the word for 0, where that isn't one.
    Seconds(Option<&'static str>),
    Milliseconds(Option<&'static str>),
    /// Every item of a list, or every value of an object with names of any kind.
    Each(&'static Times),
    Fields(&'static [(&'static str, &'static Times)]),
    /// The field that tells the variants of a union apart, and its values as JSON.
    Variants(
        &'static str,
        &'static [(&'static [&'static str], &'static Times)],
    ),
}

impl Times {
    /// Puts dates where the numbers are. What isn't a time stays as it is.
    fn write_dates(&self, value: &mut Value) {
        match (self, value) {
            (Self::Seconds(zero), value) => write_date(value, 1.0, *zero),
            (Self::Milliseconds(zero), value) => write_date(value, 1000.0, *zero),
            (Self::Each(times), Value::Array(items)) => {
                items.iter_mut().for_each(|item| times.write_dates(item));
            }
            (Self::Each(times), Value::Object(fields)) => {
                fields
                    .values_mut()
                    .for_each(|value| times.write_dates(value));
            }
            (Self::Fields(all), Value::Object(fields)) => {
                for (name, times) in *all {
                    if let Some(value) = fields.get_mut(*name) {
                        times.write_dates(value);
                    }
                }
            }
            (Self::Variants(tag, variants), value) => {
                let tag = value.get(tag).map(Value::to_string).unwrap_or_default();
                for (tags, times) in *variants {
                    if tags.contains(&tag.as_str()) {
                        times.write_dates(value);
                    }
                }
            }
            _ => {}
        }
    }
}

/// Puts dates in the details of a refusal, which a person sees too.
fn dated(mut error: Error<()>, times: Option<&Times>) -> Error<()> {
    if let (Error::Refused { reply, .. }, Some(times)) = (&mut error, times) {
        let mut answer = reply.json().unwrap_or_default();
        times.write_dates(&mut answer);
        reply.text = answer.to_string();
    }
    error
}

fn write_date(value: &mut Value, per_second: f64, zero: Option<&str>) {
    let Some(number) = value.as_f64() else {
        return;
    };
    let text = match zero {
        Some(word) if number == 0.0 => Some(word.to_owned()),
        _ => date((number / per_second).floor() as i64),
    };
    if let Some(text) = text {
        *value = text.into();
    }
}

pub struct Argument {
    pub name: &'static str,
    /// The field that gets the value. Without one the value is the whole body.
    pub field: Option<&'static str>,
    pub place: Place,
    pub help: &'static str,
    pub kind: Kind,
    pub is_required: bool,
    /// The least and the most values, for an argument that takes a list.
    pub items: Option<(usize, usize)>,
    /// What the command sends when the argument isn't there.
    pub fallback: Option<&'static str>,
    /// The argument that sends `null`.
    pub cleared_by: Option<&'static str>,
    /// The argument that sends a list without values, and its help.
    pub emptied_by: Option<(&'static str, &'static str)>,
    /// The values, as JSON, with which the operation erases or sends nothing, and whether
    /// that goes for no value too.
    pub harmless: Option<(&'static [&'static str], bool)>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Place {
    Path,
    Parameter,
    Body,
}

/// What an argument takes. The numbers are the lowest and the highest value or length.
#[derive(Clone, Copy)]
pub enum Kind {
    Text(usize, usize),
    Integer(i128, i128),
    Float(f64, f64),
    Boolean,
    Choice(&'static [Choice]),
    /// A text that stays out of the list of processes, so the argument is a file.
    Secret,
    Json,
}

/// A value and what it means.
pub struct Choice(pub &'static str, pub &'static str);

/// Every command of the contract, to add to a `clap::Command`.
pub fn subcommands() -> Vec<clap::Command> {
    subcommands_of(&[])
}

/// The command of the contract that was typed, and its arguments.
pub fn find(mut matches: &ArgMatches) -> Option<(&'static Command, &ArgMatches)> {
    let mut name = Vec::new();
    while let Some((word, inner)) = matches.subcommand() {
        name.push(word);
        matches = inner;
    }
    let command = COMMANDS.iter().find(|command| command.name == name)?;
    Some((command, matches))
}

fn subcommands_of(parent: &[&'static str]) -> Vec<clap::Command> {
    let mut words: Vec<_> = COMMANDS
        .iter()
        .filter(|command| command.name.starts_with(parent))
        .filter_map(|command| command.name.get(parent.len()).copied())
        .collect();
    words.dedup();
    let build = |word| {
        let name = [parent, &[word]].concat();
        let inner = subcommands_of(&name);
        let Some(own) = COMMANDS.iter().find(|command| command.name == name) else {
            let words: Vec<_> = inner.iter().map(clap::Command::get_name).collect();
            return clap::Command::new(word)
                .about(words.join(", "))
                .subcommand_required(true)
                .arg_required_else_help(true)
                .subcommands(inner);
        };
        own.build(word)
            .args_conflicts_with_subcommands(true)
            .subcommand_negates_reqs(true)
            .subcommands(inner)
    };
    words.into_iter().map(build).collect()
}

fn flag(name: &'static str, help: &'static str) -> Arg {
    let flag = Arg::new(name).long(name).action(ArgAction::SetTrue);
    flag.help(help)
}

impl Command {
    fn build(&self, word: &'static str) -> clap::Command {
        let mut command = clap::Command::new(word)
            .about(first_sentence(self.help))
            .long_about(self.help)
            .args(self.arguments.iter().flat_map(Argument::build));
        if self.takes_input() {
            let input = Arg::new("input").long("input").value_name("file");
            command = command.arg(input.help(
                "Take the body from a JSON file, or - for standard input. Other arguments replace its fields",
            ));
        }
        let yes = flag("yes", "Go on without a question");
        match self.effect {
            Effect::Read | Effect::Change => {}
            Effect::Destroy => command = command.arg(yes),
            Effect::DestroyByPerson(names) => {
                let names = names.join(" and --");
                let help = format!("Go on without a question, except the one about --{names}");
                command = command.arg(yes.help(help));
            }
        }
        match self.permissions {
            [] => {}
            [one] => command = command.after_help(format!("Needs the permission {one}.")),
            [others @ .., last] => {
                let others = others.join(", ");
                command = command.after_help(format!("Needs the permissions {others} and {last}."));
            }
        }
        let json = match self.page {
            Some(_) => "Print what the server sent, unchanged, one answer for each page",
            None => "Print what the server sent, unchanged",
        };
        command.arg(flag("json", json))
    }

    fn takes_input(&self) -> bool {
        self.call
            .body
            .is_some_and(|(_, content_type)| !content_type.starts_with("text/"))
    }

    /// Sends the operation and prints what the server answers, page after page.
    pub async fn run(&self, client: &Client, matches: &ArgMatches) -> Result<(), Error<()>> {
        match self.send(client, matches).await {
            // The reader has seen enough, such as `head`. The result of a change has to arrive.
            Err(Error::Output(error))
                if error.kind() == ErrorKind::BrokenPipe && self.effect == Effect::Read =>
            {
                Ok(())
            }
            result => result,
        }
    }

    async fn send(&self, client: &Client, matches: &ArgMatches) -> Result<(), Error<()>> {
        let mut fields = self.fields(matches).map_err(Error::Invalid)?;
        (self.check)(&fields).map_err(|error| Error::Invalid(error.to_string()))?;
        self.check_limits(&fields).map_err(Error::Invalid)?;
        let can_harm =
            !matches!(self.effect, Effect::Read | Effect::Change) && !self.is_harmless(&fields);
        let for_person = self.for_person(&fields);
        if !for_person.is_empty() || (can_harm && !matches.get_flag("yes")) {
            self.confirm(&for_person)?;
        }
        let is_json = matches.get_flag("json");
        let mut listing = Listing::default();
        loop {
            let reply = client.call(self.call, &fields).await?;
            let answer: Option<Value> = reply.json().ok();
            let next = self.page.and_then(|(parameter, field)| {
                let token = answer.as_ref()?.get(field)?.as_str()?;
                (!token.is_empty()).then(|| (parameter, token.to_owned()))
            });
            let form = reply.form();
            let failures = self.failures(form, answer.as_ref());
            let times = self.times(form);
            let text = reply.text.clone();
            let read = (self.read)(reply).map_err(|error| dated(error, times));
            let printed = match answer {
                _ if is_json => print_unchanged(&text),
                _ if read.is_err() => Ok(()),
                Some(mut answer) => {
                    if let Some(times) = times {
                        times.write_dates(&mut answer);
                    }
                    // A failure ends the command, so what lists it has to show now.
                    let is_last = next.is_none() || failures.is_err();
                    print(&listing.page(self, answer, is_last))
                }
                None => print(&lines(&text, "")),
            };
            read.and(failures).and(printed)?;
            let Some((parameter, token)) = next else {
                return Ok(());
            };
            fields[parameter] = token.into();
        }
    }

    fn failures(&self, form: Option<&Form>, answer: Option<&Value>) -> Result<(), Error<()>> {
        let failure = |own: &Failures| {
            form.filter(|form| form.statuses == own.statuses)?;
            let name = own.name;
            let found = match own.is_body {
                true => answer?,
                false => answer?.get(name)?,
            };
            match found {
                value if !own.values.is_empty() => {
                    is_one_of(value, own.values).then(|| format!("{name} is {}", shown(value)))
                }
                Value::Array(items) if items.is_empty() => None,
                Value::Array(items) => Some(format!("{name} has {}", items.len())),
                count if *count == 0 => None,
                count => Some(format!("{name} is {}", shown(count))),
            }
        };
        match self.failures.iter().find_map(failure) {
            Some(reason) => Err(Error::Incomplete(reason)),
            None => Ok(()),
        }
    }

    fn times(&self, form: Option<&Form>) -> Option<&'static Times> {
        let statuses = form?.statuses;
        let found = self.times.iter().find(|(own, _)| *own == statuses);
        found.map(|(_, times)| *times)
    }

    /// Whether every field that can make the operation erase or send says that it doesn't.
    fn is_harmless(&self, fields: &Value) -> bool {
        let marked = |argument| self.sends_harmless(argument, fields);
        let mut marked = self.arguments.iter().filter_map(marked);
        // Without any, nothing says so.
        marked
            .next()
            .is_some_and(|first| first && marked.all(|own| own))
    }

    /// Whether what the request has for an argument erases or sends nothing, also when that is
    /// no value. `None` when the contract doesn't say.
    fn sends_harmless(&self, argument: &Argument, fields: &Value) -> Option<bool> {
        let (values, is_when_absent) = argument.harmless?;
        let Some(value) = self.sent(argument, fields) else {
            return Some(is_when_absent);
        };
        Some(is_one_of(value, values))
    }

    /// The arguments that make this request one that only a person can confirm.
    fn for_person(&self, fields: &Value) -> Vec<&'static str> {
        let Effect::DestroyByPerson(names) = self.effect else {
            return Vec::new();
        };
        self.arguments
            .iter()
            .filter(|own| names.contains(&own.name))
            .filter(|own| self.sends_harmless(own, fields) == Some(false))
            .map(|own| own.name)
            .collect()
    }

    /// What the request has for an argument, also when it comes from `--input`.
    fn sent<'a>(&self, argument: &Argument, fields: &'a Value) -> Option<&'a Value> {
        let parent = match (argument.place, self.call.body) {
            (Place::Body, Some((body, _))) => fields.get(body)?,
            _ => fields,
        };
        match argument.field {
            Some(field) => parent.get(field),
            None => Some(parent),
        }
    }

    /// Holds a value from `--input` to the same limits as one from an argument.
    fn check_limits(&self, fields: &Value) -> Result<(), String> {
        for argument in self.arguments {
            let Some(value) = self.sent(argument, fields) else {
                continue;
            };
            argument
                .check(value)
                .map_err(|error| format!("--{}: {error}", argument.name))?;
        }
        Ok(())
    }

    /// The fields of the request, by their names in the contract.
    fn fields(&self, matches: &ArgMatches) -> Result<Value, String> {
        let input = self
            .takes_input()
            .then(|| matches.get_one::<String>("input"));
        let mut body = match input.flatten() {
            Some(path) => serde_json::from_str(&read_file(path)?)
                .map_err(|error| format!("{path}: {error}"))?,
            None => Value::Object(Map::new()),
        };
        let is_of_fields = |own: &Argument| own.place == Place::Body && own.field.is_some();
        if self.arguments.iter().any(is_of_fields) && !body.is_object() {
            return Err("The input has to be a JSON object".to_owned());
        }
        let mut fields = Map::new();
        for argument in self.arguments {
            let Some(value) = argument.value(matches)? else {
                continue;
            };
            let is_fallback =
                matches.value_source(argument.name) == Some(ValueSource::DefaultValue);
            match (argument.place, argument.field) {
                (Place::Body, Some(field)) => {
                    if !is_fallback || body.get(field).is_none() {
                        body[field] = value;
                    }
                }
                (_, Some(field)) => {
                    fields.insert(field.to_owned(), value);
                }
                (_, None) => body = value,
            }
        }
        if let Some((field, _)) = self.call.body {
            fields.insert(field.to_owned(), body);
        }
        Ok(fields.into())
    }

    /// Asks before a change. With arguments in `for_person`, somebody has to see the question.
    fn confirm(&self, for_person: &[&str]) -> Result<(), Error<()>> {
        let mut risk = format!("{} may be impossible to undo", self.name.join(" "));
        let mut way = "Add --yes to go on without a question.";
        let mut can_ask = std::io::stdin().is_terminal();
        if !for_person.is_empty() {
            risk += &format!(", because of --{}", for_person.join(" and --"));
            way = "A person has to confirm it in a terminal, and --yes doesn't count.";
            can_ask &= std::io::stderr().is_terminal();
        }
        if !can_ask {
            return Err(Error::Invalid(format!("{risk}. {way}")));
        }
        let about = first_sentence(self.help);
        eprint!("{about}\n{risk}. Go on? [y/N] ");
        let mut answer = String::new();
        std::io::stdin()
            .read_line(&mut answer)
            .map_err(|error| Error::Invalid(error.to_string()))?;
        match answer.trim() {
            "y" | "Y" | "yes" => Ok(()),
            _ => Err(Error::Invalid("Nothing was sent.".to_owned())),
        }
    }
}

/// Whether a value is one of these from the contract, which writes 1.0 as 1.
fn is_one_of(value: &Value, values: &[&str]) -> bool {
    let text = value.to_string();
    let whole = text.strip_suffix(".0").unwrap_or(&text);
    values.contains(&text.as_str()) || values.contains(&whole)
}

impl Argument {
    fn build(&self) -> Vec<Arg> {
        let parser = self.kind.parser();
        let mut argument = Arg::new(self.name).help(self.help).value_parser(parser);
        if self.place == Place::Path {
            return vec![argument.required(true)];
        }
        argument = argument.long(self.name).allow_negative_numbers(true);
        if self.is_required {
            argument = argument.help_heading("Required");
        }
        if self.is_required && self.place == Place::Parameter {
            argument = argument.required(true);
        } else if self.is_required {
            let empty = self.emptied_by.map(|(name, _)| name);
            let others = self.cleared_by.into_iter().chain(empty);
            let others = others.chain(["input"]);
            argument = argument.required_unless_present_any(others);
        }
        if self.items.is_some() {
            argument = argument.num_args(1..).action(ArgAction::Append);
        } else if matches!(self.kind, Kind::Boolean) {
            argument = argument
                .num_args(0..=1)
                .require_equals(true)
                .default_missing_value("true");
        }
        argument = match self.kind {
            Kind::Json => argument.value_name("json"),
            Kind::Secret => argument.value_name("file"),
            _ => argument,
        };
        if let Some(fallback) = self.fallback {
            argument = argument.default_value(fallback);
        }
        let clear = self
            .cleared_by
            .map(|name| flag(name, "Send null").conflicts_with(self.name));
        let empty = self.emptied_by.map(|(name, help)| {
            let others = self.cleared_by.into_iter().chain([self.name]);
            flag(name, help).conflicts_with_all(others)
        });
        std::iter::once(argument)
            .chain(clear)
            .chain(empty)
            .collect()
    }

    fn value(&self, matches: &ArgMatches) -> Result<Option<Value>, String> {
        if self.cleared_by.is_some_and(|name| matches.get_flag(name)) {
            return Ok(Some(Value::Null));
        }
        if self
            .emptied_by
            .is_some_and(|(name, _)| matches.get_flag(name))
        {
            return Ok(Some(Value::Array(Vec::new())));
        }
        let Some(values) = matches.get_many::<Value>(self.name) else {
            return Ok(None);
        };
        let mut values: Vec<_> = values.cloned().collect();
        match self.items {
            Some(_) => Ok(Some(values.into())),
            None => Ok(values.pop()),
        }
    }

    fn check(&self, value: &Value) -> Result<(), String> {
        match (self.items, value) {
            (Some((min, max)), Value::Array(values)) => {
                within(values.len(), min, max)
                    .map_err(|error| format!("it takes {error} values"))?;
                values.iter().try_for_each(|value| self.kind.check(value))
            }
            _ => self.kind.check(value),
        }
    }
}

impl Kind {
    fn parser(self) -> ValueParser {
        match self {
            Self::Boolean => BoolValueParser::new().map(Value::from).into(),
            Self::Choice(choices) => {
                let values = choices.iter().map(|Choice(value, help)| match *help {
                    "" => PossibleValue::new(*value),
                    help => PossibleValue::new(*value).help(help),
                });
                PossibleValuesParser::new(values).map(Value::from).into()
            }
            kind => ValueParser::new(move |text: &str| kind.parse(text)),
        }
    }

    fn parse(self, text: &str) -> Result<Value, String> {
        let value = match self {
            Self::Text(..) => text.into(),
            Self::Integer(..) => {
                let number = text.parse().map_err(|_| "it isn't a whole number")?;
                Number::from_i128(number).ok_or("it is too large")?.into()
            }
            Self::Float(..) => {
                let number = text.parse().map_err(|_| "it isn't a number")?;
                Number::from_f64(number).ok_or("it isn't a number")?.into()
            }
            Self::Secret => read_file(text)?.trim_end_matches(['\r', '\n']).into(),
            _ => serde_json::from_str(text).map_err(|error| format!("it isn't JSON: {error}"))?,
        };
        self.check(&value)?;
        Ok(value)
    }

    /// Checks the limits. Whether the value has the right type is up to the types.
    fn check(self, value: &Value) -> Result<(), String> {
        match (self, value) {
            (Self::Text(min, max), Value::String(text)) => within(text.chars().count(), min, max)
                .map_err(|error| format!("it takes {error} characters")),
            (Self::Integer(min, max), Value::Number(number)) => number
                .as_i128()
                .map_or(Ok(()), |number| within(number, min, max))
                .map_err(|error| format!("it takes {error}")),
            (Self::Float(min, max), Value::Number(number)) => number
                .as_f64()
                .map_or(Ok(()), |number| within(number, min, max))
                .map_err(|error| format!("it takes {error}")),
            (Self::Choice(choices), Value::String(text))
                if choices.iter().all(|Choice(own, _)| own != text) =>
            {
                Err(format!("it can't be \"{text}\""))
            }
            _ => Ok(()),
        }
    }
}

fn within<T>(number: T, min: T, max: T) -> Result<(), String>
where
    T: PartialOrd + std::fmt::Display,
{
    if number < min {
        return Err(format!("at least {min}"));
    }
    if number > max {
        return Err(format!("at most {max}"));
    }
    Ok(())
}

/// `-` is standard input.
fn read_file(path: &str) -> Result<String, String> {
    let mut text = String::new();
    let read = match path {
        "-" => std::io::stdin().read_to_string(&mut text).map(|_| text),
        path => std::fs::read_to_string(path),
    };
    read.map_err(|error| format!("{path}: {error}"))
}

fn first_sentence(text: &str) -> String {
    let line = text.lines().next().unwrap_or_default();
    let end = line.find(". ").map_or(line.len(), |index| index + 1);
    line[..end].to_owned()
}

fn print(text: &str) -> Result<(), Error<()>> {
    std::io::stdout()
        .write_all(text.as_bytes())
        .map_err(Error::Output)
}

/// Prints what the server sent. Only a terminal gets a character that it would obey as
/// its JSON escape, which is the same value.
fn print_unchanged(text: &str) -> Result<(), Error<()>> {
    if text.is_empty() {
        return Ok(());
    }
    if !std::io::stdout().is_terminal() {
        return print(&format!("{text}\n"));
    }
    let escaped = text.chars().map(|character| match character {
        '\n' | '\t' => character.to_string(),
        character if is_control(character) => format!("\\u{:04x}", u32::from(character)),
        character => character.to_string(),
    });
    print(&format!("{}\n", escaped.collect::<String>()))
}

/// What the pages of a list share.
#[derive(Default)]
struct Listing {
    count: usize,
    widths: Vec<usize>,
}

impl Listing {
    /// The text of one page. What isn't an item, such as a total, follows the last page.
    fn page(&mut self, command: &Command, mut answer: Value, is_last: bool) -> String {
        if !command.is_list {
            return block(&answer, "");
        }
        let found = match command.items {
            Some(name) => answer.as_object_mut().and_then(|rest| {
                let items = rest.get_mut(name).map(Value::take);
                // `remove` would put the last field in its place.
                rest.retain(|field, _| field != name);
                items
            }),
            None => Some(answer.take()),
        };
        let items = match found {
            Some(Value::Array(items)) => items,
            _ => Vec::new(),
        };
        let mut text = if command.columns.is_empty() {
            self.blocks(&items)
        } else {
            self.table(command, &items)
        };
        self.count += items.len();
        if !is_last {
            return text;
        }
        if is_nested(&answer) {
            let gap = if self.count > 0 { "\n" } else { "" };
            text += &format!("{gap}{}", block(&answer, ""));
        } else if self.count == 0 {
            eprintln!("The list is empty.");
        }
        text
    }

    fn blocks(&self, items: &[Value]) -> String {
        let block = |(index, item): (usize, &Value)| {
            let is_first = self.count + index == 0;
            let gap = if is_first || !is_nested(item) {
                ""
            } else {
                "\n"
            };
            format!("{gap}{}", block(item, ""))
        };
        items.iter().enumerate().map(block).collect()
    }

    fn table(&mut self, command: &Command, items: &[Value]) -> String {
        let columns = command.columns;
        let cells = |item: &Value| columns.iter().map(|name| shown(&item[*name])).collect();
        let mut rows: Vec<Vec<String>> = items.iter().map(cells).collect();
        if self.widths.is_empty() && !items.is_empty() {
            rows.insert(0, command.heads.iter().map(ToString::to_string).collect());
            self.widths = vec![0; columns.len()];
        }
        for row in &rows {
            for (width, cell) in self.widths.iter_mut().zip(row) {
                *width = cell.chars().count().max(*width);
            }
        }
        let line = |row: &Vec<String>| {
            let cells = row.iter().zip(&self.widths);
            let line: String = cells
                .map(|(cell, width)| format!("{cell:width$}  "))
                .collect();
            format!("{}\n", line.trim_end())
        };
        rows.iter().map(line).collect()
    }
}

/// A value as `name: value` lines, with what is inside it further to the right.
fn block(value: &Value, indent: &str) -> String {
    let deeper = format!("{indent}  ");
    match value {
        Value::Object(fields) if !fields.is_empty() => fields
            .iter()
            .map(|(name, value)| {
                let name = visible(name);
                match value {
                    Value::String(text) if text.contains('\n') => {
                        format!("{indent}{name}:\n{}", lines(text, &deeper))
                    }
                    value if is_nested(value) => {
                        format!("{indent}{name}:\n{}", block(value, &deeper))
                    }
                    value => format!("{indent}{name}: {}\n", shown(value)),
                }
            })
            .collect(),
        Value::Array(items) if !items.is_empty() => items
            .iter()
            .map(|item| format!("{indent}- {}", &block(item, &deeper)[deeper.len()..]))
            .collect(),
        value => format!("{indent}{}\n", shown(value)),
    }
}

/// Whether there is anything inside the value.
fn is_nested(value: &Value) -> bool {
    match value {
        Value::Object(fields) => !fields.is_empty(),
        Value::Array(items) => !items.is_empty(),
        _ => false,
    }
}

/// A value on one line.
fn shown(value: &Value) -> String {
    match value {
        Value::String(text) => visible(text),
        Value::Bool(_) | Value::Number(_) => value.to_string(),
        value if is_nested(value) => visible(&value.to_string()),
        _ => "none".to_owned(),
    }
}

fn lines(text: &str, indent: &str) -> String {
    text.lines()
        .map(|line| format!("{indent}{}\n", visible(line)))
        .collect()
}
