use samples::example::{cli, http::Client};
use std::process::ExitCode;

#[tokio::main(flavor = "current_thread")]
async fn main() -> ExitCode {
    let matches = clap::Command::new("example")
        .subcommand_required(true)
        .arg_required_else_help(true)
        .subcommands(cli::subcommands())
        .get_matches();
    let server = std::env::var("SERVER").expect("SERVER is the address of the API");
    let token = std::env::var("TOKEN").ok();
    let client = Client::new(&server, token.as_deref());

    let (command, arguments) = cli::find(&matches).expect("every command is generated");
    match command.run(&client, arguments).await {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("{error}");
            error.exit_code()
        }
    }
}
