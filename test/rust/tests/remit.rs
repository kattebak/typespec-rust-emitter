use samples::remit::types::{
    AppointFolderRoleInput, ClassificationTestPassed, LabelFolder, LabelFolderMissing,
    LabelFolderMissingState, LabelFolderPresent, LabelFolderPresentState, String512, Uuid,
};
use serde_json::json;

fn present(state: LabelFolderPresentState) -> LabelFolder {
    LabelFolder::Present(Box::new(LabelFolderPresent {
        account_id: Uuid("a".to_owned()),
        state,
        mailbox_id: Uuid("m".to_owned()),
        full_path: String512("Work".to_owned()),
    }))
}

#[test]
fn a_label_folder_reads_as_the_variant_of_its_state() {
    let read = |state| {
        let json =
            json!({ "accountId": "a", "state": state, "mailboxId": "m", "fullPath": "Work" });
        serde_json::from_value::<LabelFolder>(json).unwrap()
    };
    assert_eq!(read("Present"), present(LabelFolderPresentState::Present));
    assert_eq!(read("Pending"), present(LabelFolderPresentState::Pending));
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
    let folder = present("Missing".to_owned().into());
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
fn a_number_keeps_its_last_digit() {
    let json = r#"{"state":"Passed","latencyMs":1,"label":"x","confidence":0.9999999999999999}"#;
    let passed: ClassificationTestPassed = serde_json::from_str(json).unwrap();
    assert_eq!(passed.confidence.to_bits(), 0x3fef_ffff_ffff_ffff);
}
