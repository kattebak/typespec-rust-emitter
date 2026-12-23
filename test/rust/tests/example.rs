use samples::example::types::{
    Animal, Cat, CatKind, Color, Labels, OptionValue, Pet, PetCreate, PetNested, PetNestedLevel,
    Priority, Rule, RuleV0, RuleV0Version, Settings, Shape, Size, Square, SquareShape,
};
use serde_json::json;

fn pet_to_create() -> PetCreate {
    PetCreate {
        password: "secret".to_owned(),
        name: "Tom".to_owned(),
        r#type: Animal::Cat(Box::new(Cat {
            kind: CatKind::Cat,
            lives: 9,
        })),
        self_: None,
        price: None,
        weight: None,
        nickname: None,
        color: Color::Red,
        priority: Priority::High,
        size: Size::TooLarge,
        mood: "calm".to_owned().into(),
        only_warm: Color::Red,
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
        shape: Shape::Square(Box::new(Square {
            label: None,
            shape: SquareShape::Square,
            side: 0.5,
        })),
        rule: Rule::V0(Box::new(RuleV0 {
            version: RuleV0Version::N0,
        })),
        extra: None,
        document: [].into(),
        followers: "9007199254740993".to_owned(),
        born_at: 0,
        r#ref: "r".to_owned(),
        nested: PetNested {
            n2fa: true,
            level: PetNestedLevel::N2,
        },
        either: json!([1, 2]),
    }
}

#[test]
fn a_type_built_in_rust_writes_the_json_of_the_contract() {
    assert_eq!(
        serde_json::to_value(pet_to_create()).unwrap(),
        json!({
            "password": "secret",
            "name": "Tom",
            "type": { "kind": "cat", "lives": 9 },
            "weight": null,
            "color": "red",
            "priority": 10,
            "size": "50+ cm",
            "mood": "calm",
            "onlyWarm": "red",
            "labels": { "a": "b" },
            "settings": { "theme": "dark", "volume": 3 },
            "option": { "value": "x" },
            "shape": { "shape": "square", "side": 0.5 },
            "rule": { "version": 0 },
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
fn null_differs_from_absent() {
    let mut pet = pet_to_create();
    pet.nickname = Some(None);
    pet.extra = Some(json!(null));
    let json = serde_json::to_value(&pet).unwrap();
    assert_eq!(json["nickname"], json!(null));
    assert!(json.as_object().unwrap().contains_key("extra"));
    assert_eq!(serde_json::from_value::<PetCreate>(json).unwrap(), pet);
}

#[test]
fn an_unknown_value_stays_readable() {
    let color: Color = serde_json::from_str("\"green\"").unwrap();
    assert_eq!(color, Color::Unknown("green".to_owned()));
    assert_eq!(
        serde_json::from_str::<Color>("\"unknown\"").unwrap(),
        Color::UnknownValue
    );
    assert_eq!(
        serde_json::from_str::<Priority>("5").unwrap(),
        Priority::Unknown(5)
    );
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
    let mut json = serde_json::to_value(pet_to_create()).unwrap();
    json["id"] = json!("p1");
    json["addedLater"] = json!({ "a": 1 });
    let pet: Pet = serde_json::from_value(json).unwrap();
    assert_eq!(pet.id.to_string(), "p1");
}
