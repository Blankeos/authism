//! `providers.json`, as types. What each field means is in the spec (references/provider-data.md). A
//! field that isn't here stops the server: better than following half of what a provider needs.

use std::{fmt, marker::PhantomData};

use serde::{
    Deserialize, Deserializer,
    de::{IgnoredAny, MapAccess, Visitor},
};
use serde_json::Value;

#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Provider {
    /// What people see.
    pub name: String,
    #[serde(default)]
    pub settings: InOrder<Setting>,

    pub authorize: String,
    #[serde(default)]
    pub params: InOrder<String>,
    pub scope: Option<String>,
    pub fragment: Option<String>,
    /// What it calls the client id and secret.
    #[serde(default = "usual_client_params")]
    pub client_params: (String, String),
    pub pkce: bool,
    #[serde(default)]
    pub form_post: bool,
    /// Its own errors for someone who says no, besides `access_denied`.
    #[serde(default)]
    pub cancelled: Vec<String>,
    #[serde(default)]
    pub callback: Vec<String>,

    pub token: String,
    #[serde(default)]
    pub token_auth: TokenAuth,
    #[serde(default)]
    pub token_style: TokenStyle,
    #[serde(default)]
    pub token_headers: InOrder<String>,
    #[serde(default)]
    pub token_extras: Vec<String>,
    pub signed_secret: Option<String>,

    #[serde(default, deserialize_with = "one_or_more")]
    pub issuer: Vec<String>,
    #[serde(default)]
    pub nonce: bool,
    #[serde(default)]
    pub discover: bool,
    #[serde(default)]
    pub requests: InOrder<Request>,
    #[serde(deserialize_with = "one_or_more")]
    pub user_id: Vec<String>,
    #[serde(default, deserialize_with = "one_or_more")]
    pub display_name: Vec<String>,
    pub picture: Option<String>,
    pub email: Option<String>,
    /// `None`: its word never proves an email.
    pub verified: Option<Vec<Check>>,

    /// For people, and for the table in the docs.
    #[serde(rename = "about")]
    pub _about: IgnoredAny,
}

/// Something the developer fills in besides the client.
#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Setting {
    pub default: Option<String>,
    pub claim: Option<String>,
    #[serde(default)]
    pub any: Vec<String>,
}

#[derive(Clone, Copy, Default, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TokenAuth {
    #[default]
    Body,
    Basic,
}

#[derive(Clone, Copy, Default, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TokenStyle {
    #[default]
    Form,
    Json,
    Query,
}

#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Request {
    pub url: String,
    #[serde(default)]
    pub method: Method,
    #[serde(default)]
    pub headers: InOrder<String>,
    #[serde(default = "yes")]
    pub bearer: bool,
    pub json: Option<Value>,
    pub form: Option<InOrder<String>>,
    pub pick: Option<InOrder<Value>>,
}

#[derive(Clone, Copy, Default, PartialEq, Deserialize)]
#[serde(rename_all = "UPPERCASE")]
pub enum Method {
    #[default]
    Get,
    Post,
}

#[derive(Clone, Deserialize)]
#[serde(untagged)]
pub enum Check {
    Any(AnyOf),
    One(One),
}

#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AnyOf {
    pub any: Vec<Check>,
}

#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct One {
    pub path: String,
    pub is: Option<Vec<Value>>,
    pub ends: Option<String>,
}

/// A JSON object in the order of the file: requests are made in it, and pages show buttons in it.
#[derive(Clone)]
pub struct InOrder<T>(pub Vec<(String, T)>);

impl<T> Default for InOrder<T> {
    fn default() -> Self {
        InOrder(Vec::new())
    }
}

impl<'de, T: Deserialize<'de>> Deserialize<'de> for InOrder<T> {
    fn deserialize<D: Deserializer<'de>>(from: D) -> Result<Self, D::Error> {
        struct Pairs<T>(PhantomData<T>);

        impl<'de, T: Deserialize<'de>> Visitor<'de> for Pairs<T> {
            type Value = InOrder<T>;

            fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
                f.write_str("an object")
            }

            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<InOrder<T>, A::Error> {
                let mut pairs = Vec::new();
                while let Some(pair) = map.next_entry()? {
                    pairs.push(pair);
                }
                Ok(InOrder(pairs))
            }
        }

        from.deserialize_map(Pairs(PhantomData))
    }
}

fn one_or_more<'de, D: Deserializer<'de>>(from: D) -> Result<Vec<String>, D::Error> {
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum OneOrMore {
        One(String),
        More(Vec<String>),
    }

    Ok(match OneOrMore::deserialize(from)? {
        OneOrMore::One(one) => vec![one],
        OneOrMore::More(more) => more,
    })
}

fn usual_client_params() -> (String, String) {
    ("client_id".into(), "client_secret".into())
}

fn yes() -> bool {
    true
}
