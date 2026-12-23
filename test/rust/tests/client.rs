mod server;

use samples::example::client::{Story, Tag as SendTag};
use samples::example::http::{Client as ExampleClient, Error as ExampleError};
use samples::example::types::{PetId, Tag};
use samples::remit::client::{
    DeleteLabel, DeleteMessages, DeleteMessagesRefusal, GetConfig, ListLabels, SearchThreads,
    SearchThreadsRefusal, UpdateCalendarTask,
};
use samples::remit::http::{Client, Error};
use samples::remit::types::{DeleteMessagesInput, MessageCategory, UpdateCalendarTaskInput, Uuid};
use server::Server;

fn id(text: &str) -> Uuid {
    Uuid(text.to_owned())
}

fn first_line(requests: &[String]) -> &str {
    requests[0].lines().next().unwrap()
}

#[tokio::test]
async fn a_request_has_its_values_where_the_contract_puts_them() {
    let server = Server::new(&[(
        "404 Not Found",
        r#"{"code":"not_found","message":"No task"}"#,
    )]);
    let task = UpdateCalendarTask {
        calendar_task_id: id("a/b c?é"),
        calendar_id: id("x&y=z"),
        if_match: Some("\"7\"".to_owned()),
        body: UpdateCalendarTaskInput {
            completed: Some(true),
            ..serde_json::from_str("{}").unwrap()
        },
    };
    let client = Client::new(&server.address, Some("secret"));
    client.send(&task).await.unwrap_err();

    let requests = server.requests();
    assert_eq!(
        first_line(&requests),
        "PATCH /api/calendar-tasks/a%2Fb%20c%3F%C3%A9?calendarId=x%26y%3Dz HTTP/1.1"
    );
    let (head, body) = requests[0].split_once("\r\n\r\n").unwrap();
    assert!(head.contains("\r\nif-match: \"7\"\r\n"), "{head}");
    assert!(
        head.contains("\r\nauthorization: Bearer secret\r\n"),
        "{head}"
    );
    assert!(
        head.contains("\r\ncontent-type: application/json\r\n"),
        "{head}"
    );
    assert_eq!(body, r#"{"completed":true}"#);
}

#[tokio::test]
async fn a_list_in_the_query_repeats_its_name() {
    let server = Server::new(&[(
        "400 Bad Request",
        r#"{"code":"invalid_request","message":"No"}"#,
    )]);
    let search = SearchThreads {
        mailbox_id: id("m"),
        category: Some(vec![
            MessageCategory::Unknown("a b,c".to_owned()),
            "d".to_owned().into(),
        ]),
        limit: Some(5),
        ..serde_json::from_str(r#"{"mailboxId":"m"}"#).unwrap()
    };
    let error = Client::new(&server.address, None)
        .send(&search)
        .await
        .unwrap_err();
    let Error::Refused {
        refusal: SearchThreadsRefusal::BadRequest(refusal),
        ..
    } = &error
    else {
        panic!("{error:?}");
    };
    assert_eq!(refusal.code, "invalid_request");
    assert_eq!(
        first_line(&server.requests()),
        "GET /api/mailboxes/m/threads/search?category=a+b%2Cc&category=d&limit=5 HTTP/1.1"
    );
}

#[tokio::test]
async fn a_refusal_has_the_type_of_its_status() {
    let server = Server::new(&[(
        "409 Conflict",
        r#"{"code":"folder_role_unresolved","message":"No Trash folder","details":{"role":"Trash"}}"#,
    )]);
    let delete = DeleteMessages {
        body: DeleteMessagesInput {
            message_ids: vec![id("m")],
            permanent: None,
            expected_mailbox_id: None,
        },
    };
    let error = Client::new(&server.address, None)
        .send(&delete)
        .await
        .unwrap_err();
    assert_eq!(
        error.to_string(),
        "No Trash folder (folder_role_unresolved)\n  role: Trash"
    );
    let Error::Refused {
        refusal: DeleteMessagesRefusal::Conflict(conflict),
        ..
    } = error
    else {
        panic!("{error:?}");
    };
    assert_eq!(conflict.details.unwrap()["role"], "Trash");
}

#[tokio::test]
async fn an_answer_the_types_refuse_names_the_command_and_the_correlation_id() {
    let list = ListLabels {
        account_id: id("a"),
        continuation_token: None,
    };
    let label = r#"{"items":[{"labelId":"l"}]}"#;
    let server = Server::new(&[("200 OK\r\nx-correlation-id: c-42", label)]);
    let error = Client::new(&server.address, None)
        .send(&list)
        .await
        .unwrap_err();
    assert_eq!(
        error.to_string(),
        "The server answered with status 200, but the answer can't be read: \
         missing field `accountConfigId` at line 1 column 25\n\
         (\"labels list\", correlation id c-42)"
    );

    let server = Server::new(&[("401 Unauthorized\r\nx-correlation-id: c-43", "<html>")]);
    let error = Client::new(&server.address, None)
        .send(&list)
        .await
        .unwrap_err();
    assert!(matches!(error, Error::Unreadable { .. }));
    assert!(
        error
            .to_string()
            .ends_with("(\"labels list\", correlation id c-43)")
    );
}

#[tokio::test]
async fn an_answer_of_the_right_type_from_something_else_is_unreadable() {
    let list = ListLabels {
        account_id: id("a"),
        continuation_token: None,
    };
    let answer = ("200 OK\r\ncontent-type: text/html", r#"{"items":[]}"#);
    let server = Server::new(&[answer]);
    let error = Client::new(&server.address, None)
        .send(&list)
        .await
        .unwrap_err();
    assert_eq!(
        error.to_string(),
        "The server answered with status 200, but the answer can't be read: \
         its content type is text/html\n\
         (\"labels list\", correlation id none)"
    );
}

#[tokio::test]
async fn an_operation_without_an_answer_answers_nothing() {
    let server = Server::new(&[("204 No Content", "")]);
    let delete = DeleteLabel {
        account_id: id("a"),
        label_id: id("l"),
    };
    Client::new(&server.address, None)
        .send(&delete)
        .await
        .unwrap();

    let server = Server::new(&[("202 Accepted\r\nx-correlation-id: c-44", "")]);
    let error = Client::new(&server.address, None)
        .send(&delete)
        .await
        .unwrap_err();
    assert_eq!(
        error.to_string(),
        "The server answered with status 202, which the contract doesn't have\n\
         (\"labels delete\", correlation id c-44)\n\
         The server may have done it. Look before you try again."
    );
}

#[tokio::test]
async fn a_text_answer_is_read_and_a_wrong_address_is_never_sent() {
    let server = Server::new(&[("200 OK\r\ncontent-type: text/plain", "Once upon a time")]);
    let client = ExampleClient::new(&server.address, None);
    for id in ["", ".", ".."] {
        let error = client
            .send(&Story {
                id: PetId(id.to_owned()),
            })
            .await
            .unwrap_err();
        assert!(matches!(error, ExampleError::Invalid(_)), "{error}");
    }
    let story = client
        .send(&Story {
            id: PetId("7".to_owned()),
        })
        .await
        .unwrap();
    assert_eq!(story.body, "Once upon a time");
    assert_eq!(
        first_line(&server.requests()),
        "GET /api/pets/7/story HTTP/1.1"
    );
}

#[tokio::test]
async fn a_path_never_ends_up_in_another_part_of_the_address() {
    let server = Server::new(&[("204 No Content", "")]);
    let delete = DeleteLabel {
        account_id: id("a"),
        label_id: id("l"),
    };
    let address = &server.address;
    for wrong in [
        &format!("{address}?tenant=1"),
        &format!("{address}#top"),
        "localhost:3000",
    ] {
        let error = Client::new(wrong, None).send(&delete).await.unwrap_err();
        assert!(matches!(error, Error::Invalid(_)), "{error}");
    }
    let client = Client::new(&format!("{address}/"), None);
    client.send(&delete).await.unwrap();
    assert_eq!(
        first_line(&server.requests()),
        "DELETE /api/accounts/a/labels/l HTTP/1.1"
    );
}

const BUSY: (&str, &str) = (
    "429 Too Many Requests\r\nretry-after: 0",
    r#"{"code":"busy","message":"Too busy"}"#,
);

/// With the clock paused, waiting takes no time and is still counted.
#[tokio::test(start_paused = true)]
async fn a_busy_server_gets_the_same_question_ten_times_at_most() {
    let list = ListLabels {
        account_id: id("a"),
        continuation_token: None,
    };
    let done = ("200 OK", r#"{"items":[]}"#);
    let server = Server::new(&[BUSY, ("429 Busy\r\nretry-after: 100", ""), done]);
    let start = tokio::time::Instant::now();
    let client = Client::new(&server.address, None);
    client.send(&list).await.unwrap();
    assert_eq!(start.elapsed().as_secs(), 1 + 100);
    let requests = server.requests();
    assert_eq!(requests[0], requests[2]);

    let server = Server::new(&[BUSY; 10]);
    let start = tokio::time::Instant::now();
    let client = Client::new(&server.address, None);
    let error = client.send(&list).await.unwrap_err();
    assert_eq!(error.to_string(), "Too busy (busy)");
    let waited = 1 + 2 + 4 + 8 + 16 + 32 + 60 + 60 + 60;
    assert_eq!(start.elapsed().as_secs(), waited);
    server.requests();
}

/// The test ends only when the server got one request, and a second one would get no answer.
#[tokio::test]
async fn a_change_is_never_sent_twice() {
    let tag = SendTag {
        body: Tag {
            id: "7".to_owned(),
            text: "x".to_owned(),
        },
    };
    for (answer, sentence) in [
        (BUSY, "Too busy (busy)"),
        (
            ("503 Service Unavailable\r\nretry-after: 0", ""),
            "The server answered with status 503\n(\"pets tag\", correlation id none)",
        ),
    ] {
        let server = Server::new(&[answer]);
        let client = ExampleClient::new(&server.address, None);
        let error = client.send(&tag).await.unwrap_err();
        assert_eq!(
            error.to_string(),
            format!("{sentence}\nThe server may have done it. Look before you try again.")
        );
        server.requests();
    }
}

#[tokio::test]
async fn a_404_that_the_contract_lacks_may_come_from_an_older_server() {
    let refusal = r#"{"code":"not_found","message":"No settings yet"}"#;
    for (answer, first) in [
        (("404 Not Found", refusal), "No settings yet (not_found)"),
        (
            ("404 Not Found\r\ncontent-type: text/html", "<html>"),
            "The server answered with status 404",
        ),
    ] {
        let server = Server::new(&[answer]);
        let error = Client::new(&server.address, None)
            .send(&GetConfig {})
            .await
            .unwrap_err();
        assert_eq!(
            error.to_string(),
            format!(
                "{first}\nThe contract has no 404 for \"config get\". \
                 The server may be older than this program."
            )
        );
    }
}

#[tokio::test]
async fn a_lost_answer_to_a_change_says_that_it_may_be_done() {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let address = format!("http://{}", listener.local_addr().unwrap());
    let client = Client::new(&address, None);
    let delete = DeleteLabel {
        account_id: id("a"),
        label_id: id("l"),
    };
    let hang_up = std::thread::spawn(move || {
        use std::io::Read;
        let mut stream = listener.accept().unwrap().0;
        assert!(stream.read(&mut [0; 4096]).unwrap() > 0);
    });
    let error = client.send(&delete).await.unwrap_err();
    hang_up.join().unwrap();
    assert!(
        error.to_string().ends_with("Look before you try again."),
        "{error}"
    );
    let error = client.send(&delete).await.unwrap_err();
    assert!(
        error
            .to_string()
            .starts_with("Can't reach the server for \"labels delete\""),
        "{error}"
    );
}
