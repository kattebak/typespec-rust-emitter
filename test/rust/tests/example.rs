use samples::example::types::{
    Animal, Cat, CatKind, Category, Color, Labels, OptionValue, PetCreate, PetCreateOnlyWarm,
    PetNested, PetNestedLevel, Priority, Rule, RuleV0, RuleV0Version, Settings, Size,
};
use serde_json::json;

#[test]
fn a_type_built_in_rust_writes_the_json_of_the_contract() {
    let pet = PetCreate {
        password: "secret".to_owned(),
        name: "Tom".to_owned(),
        r#type: Animal::Cat(Box::new(Cat {
            kind: CatKind::Cat,
            lives: 9,
        })),
        self_: None,
        price: None,
        weight: None,
        nickname: Some(None),
        color: Color::Red,
        priority: Priority::High,
        size: Size::Bar,
        mood: "calm".to_owned().into(),
        only_warm: PetCreateOnlyWarm::Red,
        category: None,
        labels: Labels {
            additional_properties: [("a".to_owned(), "b".to_owned())].into(),
        },
        settings: Settings {
            theme: "dark".to_owned(),
            additional_properties: [("volume".to_owned(), 3)].into(),
        },
        option: OptionValue {
            value: "x".to_owned(),
        },
        rule: Rule::V0(Box::new(RuleV0 {
            version: RuleV0Version::N0,
        })),
        extra: Some(json!(null)),
        document: [].into(),
        followers: "9007199254740993".to_owned(),
        born_at: 0,
        r#ref: "r".to_owned(),
        nested: PetNested {
            n2fa: true,
            level: PetNestedLevel::N2,
        },
        either: json!([1, 2]),
    };
    assert_eq!(
        serde_json::to_value(pet).unwrap(),
        json!({
            "password": "secret",
            "name": "Tom",
            "type": { "kind": "cat", "lives": 9 },
            "weight": null,
            "nickname": null,
            "color": "red",
            "priority": 10,
            "size": "\\bar",
            "mood": "calm",
            "onlyWarm": "red",
            "labels": { "a": "b" },
            "settings": { "theme": "dark", "volume": 3 },
            "option": { "value": "x" },
            "rule": { "version": 0 },
            "extra": null,
            "document": {},
            "followers": "9007199254740993",
            "bornAt": 0,
            "$ref": "r",
            "nested": { "2fa": true, "level": 2 },
            "either": [1, 2],
        })
    );
}

#[test]
fn an_unknown_value_stays_readable() {
    let color = |json| serde_json::from_str::<Color>(json).unwrap();
    assert_eq!(color("\"red\""), Color::Red);
    assert_eq!(color("\"gray\""), Color::Grey);
    assert_eq!(color("\"unknown\""), Color::UnknownValue);
    assert_eq!(color("\"green\""), Color::Unknown("green".to_owned()));
    let priority = |json| serde_json::from_str::<Priority>(json).unwrap();
    assert_eq!(priority("10"), Priority::High);
    assert_eq!(priority("5"), Priority::Unknown(5));
}

#[test]
fn an_unknown_kind_stays_readable() {
    let bird = json!({ "kind": "bird", "wings": 2 });
    assert_eq!(
        serde_json::from_value::<Animal>(bird.clone()).unwrap(),
        Animal::Unknown(bird)
    );
}

#[test]
fn a_known_kind_with_a_wrong_shape_is_refused() {
    let error = serde_json::from_value::<Animal>(json!({ "kind": "cat" })).unwrap_err();
    assert_eq!(error.to_string(), "missing field `lives`");
    let error = serde_json::from_value::<Animal>(json!({ "lives": 9 })).unwrap_err();
    assert_eq!(error.to_string(), "missing field `kind`");
}

#[test]
fn a_field_from_a_newer_server_is_no_error() {
    let json = json!({ "name": "Cats", "related": [], "owner": null, "addedLater": 1 });
    let category = Category {
        name: "Cats".to_owned(),
        parent: None,
        related: vec![],
        owner: None,
    };
    assert_eq!(serde_json::from_value::<Category>(json).unwrap(), category);
}
