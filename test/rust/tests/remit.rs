use samples::remit::types::{
    AppointFolderRoleInput, ClassificationTestPassed, ImportConfigInput, LabelFolder,
    LabelFolderMissing, LabelFolderMissingState, LabelFolderPresent, LabelFolderPresentState,
    String512, Uuid,
};
use serde_json::json;

#[test]
fn a_label_folder_reads_as_the_variant_of_its_state() {
    let read = |state| {
        let json =
            json!({ "accountId": "a", "state": state, "mailboxId": "m", "fullPath": "Work" });
        serde_json::from_value::<LabelFolder>(json).unwrap()
    };
    assert_eq!(
        read("Present"),
        LabelFolder::Present(Box::new(LabelFolderPresent {
            account_id: Uuid("a".to_owned()),
            state: LabelFolderPresentState::Present,
            mailbox_id: Uuid("m".to_owned()),
            full_path: String512("Work".to_owned()),
        }))
    );
    assert_eq!(
        read("Pending"),
        LabelFolder::Present(Box::new(LabelFolderPresent {
            account_id: Uuid("a".to_owned()),
            state: LabelFolderPresentState::Pending,
            mailbox_id: Uuid("m".to_owned()),
            full_path: String512("Work".to_owned()),
        }))
    );
    assert_eq!(
        read("Missing"),
        LabelFolder::Missing(Box::new(LabelFolderMissing {
            account_id: Uuid("a".to_owned()),
            state: LabelFolderMissingState::Missing,
        }))
    );
    assert!(matches!(read("Moved"), LabelFolder::Unknown(_)));
}

#[test]
fn a_label_folder_never_writes_the_state_of_another_variant() {
    let folder = LabelFolder::Present(Box::new(LabelFolderPresent {
        account_id: Uuid("a".to_owned()),
        state: LabelFolderPresentState::Unknown("Missing".to_owned()),
        mailbox_id: Uuid("m".to_owned()),
        full_path: String512("Work".to_owned()),
    }));
    assert_eq!(
        serde_json::to_string(&folder).unwrap_err().to_string(),
        "Present can't have state Missing"
    );
}

#[test]
fn a_missing_field_is_not_read_as_null() {
    let error = serde_json::from_str::<AppointFolderRoleInput>("{}").unwrap_err();
    assert!(error.to_string().starts_with("missing field `mailboxId`"));
    assert_eq!(
        serde_json::from_str::<AppointFolderRoleInput>(r#"{"mailboxId":null}"#).unwrap(),
        AppointFolderRoleInput { mailbox_id: None }
    );
}

#[test]
fn null_is_not_read_as_a_missing_field() {
    let read = serde_json::from_str::<ImportConfigInput>;
    assert_eq!(read(r#"{"document":{}}"#).unwrap().mode, None);
    let error = read(r#"{"mode":null,"document":{}}"#).unwrap_err();
    assert!(error.to_string().starts_with("invalid type: null"));
}

#[test]
fn a_number_keeps_its_last_digit() {
    let json = r#"{"state":"Passed","latencyMs":1,"label":"x","confidence":0.9999999999999999}"#;
    let passed: ClassificationTestPassed = serde_json::from_str(json).unwrap();
    assert_eq!(passed.confidence.to_bits(), 0x3fef_ffff_ffff_ffff);
}

#[test]
fn a_number_without_a_type_keeps_its_digits() {
    let folder = r#"{"revision":18446744073709551617,"state":"Moved"}"#;
    let read: LabelFolder = serde_json::from_str(folder).unwrap();
    assert_eq!(serde_json::to_string(&read).unwrap(), folder);

    let config = r#"{"document":{"share":0.10000000000000000001,"size":18446744073709551617}}"#;
    let read: ImportConfigInput = serde_json::from_str(config).unwrap();
    assert_eq!(serde_json::to_string(&read).unwrap(), config);
}
