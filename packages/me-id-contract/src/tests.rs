use super::*;
use cosmwasm_std::testing::{mock_env, mock_info, MockApi, MockStorage};
use cosmwasm_std::{
    coin, from_json, ContractResult, CosmosMsg, Empty as NoCustom, OwnedDeps, Querier,
    QuerierResult, SystemError, SystemResult,
};
use std::collections::HashMap;

/// Answers only the ME Hub identity query, in the JSON form the Hub returns.
#[derive(Default)]
struct Hub(HashMap<String, (String, String, String)>);
impl Querier for Hub {
    fn raw_query(&self, request: &[u8]) -> QuerierResult {
        let QueryRequest::<NoCustom>::Stargate { path, data } = from_json(request).unwrap() else {
            return SystemResult::Err(SystemError::UnsupportedRequest {
                kind: "other".into(),
            });
        };
        assert_eq!(path, "/metaearth.did.Query/Did");
        assert_eq!((data[0], data[1] as usize), (0x0a, data.len() - 2));
        let address = String::from_utf8(data[2..].to_vec()).unwrap();
        SystemResult::Ok(match self.0.get(&address) {
            Some((did, status, level)) => ContractResult::Ok(Binary::from(
                format!(
                    r#"{{"info":{{"did":"{did}","address":"{address}","pubkey":"","status":"{status}","regionId":"","kycLevel":"{level}","sub_account":""}}}}"#
                )
                .into_bytes(),
            )),
            None => ContractResult::Err("not found".into()),
        })
    }
}
type Test = OwnedDeps<MockStorage, MockApi, Hub>;

fn set(deps: &mut Test, who: &str, did: &str, status: &str, level: &str) {
    deps.querier
        .0
        .insert(who.into(), (did.into(), status.into(), level.into()));
}
fn setup() -> Test {
    let mut deps = OwnedDeps {
        storage: MockStorage::default(),
        api: MockApi::default(),
        querier: Hub::default(),
        custom_query_type: Default::default(),
    };
    for (who, did) in [("shop", "1"), ("ada", "2"), ("tobi", "3"), ("buyer", "4")] {
        set(&mut deps, who, did, "DID_STATUS_ACTIVE", "KYC_LEVEL_TWO");
    }
    instantiate(deps.as_mut(), mock_env(), mock_info("shop", &[]), Empty {}).unwrap();
    offer(&mut deps, "shop", 4).unwrap();
    deps
}
fn at(seconds: u64) -> Env {
    let mut env = mock_env();
    env.block.time = env.block.time.plus_seconds(seconds);
    env
}
fn call(
    deps: &mut Test,
    when: u64,
    who: &str,
    umec: u128,
    msg: ExecuteMsg,
) -> Result<Response, Error> {
    let funds = if umec == 0 {
        vec![]
    } else {
        coins(umec, DENOM)
    };
    execute(deps.as_mut(), at(when), mock_info(who, &funds), msg)
}
fn offer(deps: &mut Test, who: &str, budget: u128) -> Result<Response, Error> {
    let msg = ExecuteMsg::CreateOffer {
        price: Uint128::new(20),
        reward: Uint128::new(2),
        return_seconds: 60,
        min_level: 2,
    };
    call(deps, 0, who, budget, msg)
}
fn buy(deps: &mut Test, when: u64, who: &str, referrer: &str) -> Result<Response, Error> {
    let referrer = referrer.into();
    call(deps, when, who, 20, ExecuteMsg::Buy { offer: 1, referrer })
}
fn give_back(deps: &mut Test, when: u64, who: &str) -> Result<Response, Error> {
    call(
        deps,
        when,
        who,
        0,
        ExecuteMsg::Return {
            shop: "shop".into(),
        },
    )
}
fn settle(deps: &mut Test, when: u64, buyer: &str) -> Result<Response, Error> {
    let msg = ExecuteMsg::Settle {
        shop: "shop".into(),
        buyer: buyer.into(),
    };
    call(deps, when, "anyone", 0, msg)
}
fn available(deps: &Test) -> u128 {
    OFFERS.load(&deps.storage, 1).unwrap().available.u128()
}
fn payments(response: Response) -> Vec<(String, u128)> {
    let sent = response.messages.into_iter().map(|m| match m.msg {
        CosmosMsg::Bank(BankMsg::Send { to_address, amount }) => {
            assert_eq!((amount.len(), amount[0].denom.as_str()), (1, DENOM));
            (to_address, amount[0].amount.u128())
        }
        _ => panic!("unexpected message"),
    });
    sent.collect()
}

#[test]
fn a_return_frees_the_reward_and_the_kept_order_pays_once() {
    let mut deps = setup();
    buy(&mut deps, 0, "buyer", "ada").unwrap();
    assert_eq!(available(&deps), 2);
    let refund = give_back(&mut deps, 30, "buyer").unwrap();
    assert_eq!(payments(refund), [("buyer".to_string(), 20)]);
    assert_eq!(available(&deps), 4);
    buy(&mut deps, 40, "buyer", "tobi").unwrap();
    assert_eq!(settle(&mut deps, 100, "buyer"), Err(Error::WindowOpen));
    let paid = settle(&mut deps, 101, "buyer").unwrap();
    assert_eq!(
        payments(paid),
        [("shop".to_string(), 20), ("tobi".to_string(), 2)]
    );
    assert_eq!(settle(&mut deps, 102, "buyer"), Err(Error::NoOrder));
    assert_eq!(give_back(&mut deps, 102, "buyer"), Err(Error::NoOrder));
    assert_eq!(buy(&mut deps, 200, "buyer", "ada"), Err(Error::AlreadyUsed));
}

#[test]
fn a_new_wallet_or_offer_does_not_reset_the_me_id() {
    let mut deps = setup();
    buy(&mut deps, 0, "buyer", "ada").unwrap();
    set(
        &mut deps,
        "buyer2",
        "4",
        "DID_STATUS_ACTIVE",
        "KYC_LEVEL_TWO",
    );
    assert_eq!(buy(&mut deps, 1, "buyer2", "tobi"), Err(Error::AlreadyUsed));
    offer(&mut deps, "shop", 2).unwrap();
    let again = ExecuteMsg::Buy {
        offer: 2,
        referrer: "tobi".into(),
    };
    assert_eq!(
        call(&mut deps, 2, "buyer2", 20, again),
        Err(Error::AlreadyUsed)
    );
    // The second wallet cannot take the first wallet's refund either.
    assert_eq!(give_back(&mut deps, 3, "buyer2"), Err(Error::NoOrder));
    // Another shop is independent.
    offer(&mut deps, "ada", 2).unwrap();
    let other = ExecuteMsg::Buy {
        offer: 3,
        referrer: "tobi".into(),
    };
    call(&mut deps, 4, "buyer", 20, other).unwrap();
}

#[test]
fn every_party_needs_an_active_me_id_at_the_offer_level() {
    let mut deps = setup();
    let none = |who: &str| Err(Error::NoMeId(who.into()));
    assert_eq!(buy(&mut deps, 0, "stranger", "ada"), none("stranger"));
    assert_eq!(buy(&mut deps, 0, "buyer", "stranger"), none("stranger"));
    assert_eq!(offer(&mut deps, "stranger", 4), none("stranger"));
    set(
        &mut deps,
        "buyer",
        "4",
        "DID_STATUS_INACTIVE",
        "KYC_LEVEL_TWO",
    );
    assert_eq!(buy(&mut deps, 0, "buyer", "ada"), none("buyer"));
    set(
        &mut deps,
        "buyer",
        "4",
        "DID_STATUS_ACTIVE",
        "KYC_LEVEL_ONE",
    );
    let low = Err(Error::LevelTooLow("buyer".into()));
    assert_eq!(buy(&mut deps, 0, "buyer", "ada"), low);
    assert_eq!(available(&deps), 4);
}

#[test]
fn a_person_cannot_refer_themselves_from_a_second_wallet() {
    let mut deps = setup();
    assert_eq!(
        buy(&mut deps, 0, "buyer", "buyer"),
        Err(Error::SelfReferral)
    );
    set(
        &mut deps,
        "buyer2",
        "4",
        "DID_STATUS_ACTIVE",
        "KYC_LEVEL_TWO",
    );
    assert_eq!(
        buy(&mut deps, 0, "buyer", "buyer2"),
        Err(Error::SelfReferral)
    );
}

#[test]
fn rewards_are_never_promised_twice() {
    let mut deps = setup();
    for (who, did) in [("b2", "5"), ("b3", "6")] {
        set(&mut deps, who, did, "DID_STATUS_ACTIVE", "KYC_LEVEL_TWO");
    }
    buy(&mut deps, 0, "buyer", "ada").unwrap();
    buy(&mut deps, 0, "b2", "ada").unwrap();
    assert_eq!(buy(&mut deps, 0, "b3", "ada"), Err(Error::NoReward));
}

#[test]
fn closing_returns_only_rewards_that_are_not_set_aside() {
    let mut deps = setup();
    buy(&mut deps, 0, "buyer", "ada").unwrap();
    let close = || ExecuteMsg::Close { offer: 1 };
    assert_eq!(
        call(&mut deps, 1, "ada", 0, close()),
        Err(Error::NotAllowed)
    );
    let left = call(&mut deps, 1, "shop", 0, close()).unwrap();
    assert_eq!(payments(left), [("shop".to_string(), 2)]);
    assert_eq!(call(&mut deps, 2, "shop", 0, close()), Err(Error::Closed));
    assert_eq!(buy(&mut deps, 2, "tobi", "ada"), Err(Error::Closed));
    // The open order can still be returned, and its reward goes to the shop.
    let refund = give_back(&mut deps, 3, "buyer").unwrap();
    assert_eq!(
        payments(refund),
        [("buyer".to_string(), 20), ("shop".to_string(), 2)]
    );
}

#[test]
fn an_order_open_at_closing_can_still_settle() {
    let mut deps = setup();
    buy(&mut deps, 0, "buyer", "ada").unwrap();
    call(&mut deps, 1, "shop", 0, ExecuteMsg::Close { offer: 1 }).unwrap();
    let paid = settle(&mut deps, 61, "buyer").unwrap();
    assert_eq!(
        payments(paid),
        [("shop".to_string(), 20), ("ada".to_string(), 2)]
    );
}

#[test]
fn payments_must_be_exact_and_in_mec() {
    let mut deps = setup();
    let msg = || ExecuteMsg::Buy {
        offer: 1,
        referrer: "ada".into(),
    };
    for funds in [
        vec![],
        coins(19, DENOM),
        coins(21, DENOM),
        coins(20, "uother"),
    ] {
        let result = execute(deps.as_mut(), at(0), mock_info("buyer", &funds), msg());
        assert_eq!(result, Err(Error::WrongPayment));
    }
    let two = [coin(20, DENOM), coin(1, "uother")];
    let result = execute(deps.as_mut(), at(0), mock_info("buyer", &two), msg());
    assert_eq!(result, Err(Error::WrongPayment));
    buy(&mut deps, 0, "buyer", "ada").unwrap();
    let stray = ExecuteMsg::Return {
        shop: "shop".into(),
    };
    assert_eq!(
        call(&mut deps, 1, "buyer", 1, stray),
        Err(Error::WrongPayment)
    );
    assert_eq!(offer(&mut deps, "shop", 3), Err(Error::InvalidOffer));
}

#[test]
fn the_return_window_has_one_boundary() {
    let mut deps = setup();
    buy(&mut deps, 0, "buyer", "ada").unwrap();
    assert_eq!(settle(&mut deps, 60, "buyer"), Err(Error::WindowOpen));
    assert_eq!(give_back(&mut deps, 61, "buyer"), Err(Error::WindowClosed));
    give_back(&mut deps, 60, "buyer").unwrap();
}

#[test]
fn eligibility_reads_the_hub_without_exposing_the_me_id() {
    let mut deps = setup();
    let ask = |deps: &Test, address: &str, min_level| -> Eligibility {
        let msg = QueryMsg::Eligibility {
            address: address.into(),
            min_level,
        };
        from_json(query(deps.as_ref(), at(0), msg).unwrap()).unwrap()
    };
    assert_eq!(
        ask(&deps, "ada", 2),
        Eligibility {
            eligible: true,
            reason: None
        }
    );
    assert_eq!(
        ask(&deps, "ada", 3).reason.as_deref(),
        Some("ME_ID_LEVEL_TOO_LOW")
    );
    set(
        &mut deps,
        "ada",
        "2",
        "DID_STATUS_INACTIVE",
        "KYC_LEVEL_TWO",
    );
    assert_eq!(
        ask(&deps, "ada", 2).reason.as_deref(),
        Some("NO_ACTIVE_ME_ID")
    );
}
