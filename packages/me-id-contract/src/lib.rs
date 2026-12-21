//! First-order referral rewards that read ME ID directly from ME Hub.
//!
//! A shop funds an offer. A buyer pays through the contract and names the
//! person who sent them. The contract reads both ME IDs from ME Hub in the same
//! transaction, holds the payment and sets one reward aside. A return refunds
//! the buyer and frees the reward. After the return window anyone can settle,
//! which pays the shop and the referrer. No server or signer is trusted.

use cosmwasm_schema::{cw_serde, QueryResponses};
use cosmwasm_std::{
    coins, entry_point, to_json_binary, Addr, BankMsg, Binary, Deps, DepsMut, Env, MessageInfo,
    QuerierWrapper, QueryRequest, Response, StdError, StdResult, Uint128,
};
use cw_storage_plus::{Item, Map};
use serde::Deserialize;

pub const DENOM: &str = "umec";
const DID_QUERY: &str = "/metaearth.did.Query/Did";
const MAX_WINDOW: u64 = 60 * 60 * 24 * 90;

#[derive(thiserror::Error, Debug, PartialEq)]
pub enum Error {
    #[error("{0}")]
    Std(#[from] StdError),
    #[error("NO_ACTIVE_ME_ID: {0}")]
    NoMeId(String),
    #[error("ME_ID_LEVEL_TOO_LOW: {0}")]
    LevelTooLow(String),
    #[error("SELF_REFERRAL")]
    SelfReferral,
    #[error("ME_ID_ALREADY_USED_AT_THIS_SHOP")]
    AlreadyUsed,
    #[error("INVALID_OFFER")]
    InvalidOffer,
    #[error("WRONG_PAYMENT")]
    WrongPayment,
    #[error("OFFER_CLOSED")]
    Closed,
    #[error("NO_REWARD_LEFT")]
    NoReward,
    #[error("NOT_ALLOWED")]
    NotAllowed,
    #[error("NO_OPEN_ORDER")]
    NoOrder,
    #[error("RETURN_WINDOW_CLOSED")]
    WindowClosed,
    #[error("RETURN_WINDOW_OPEN")]
    WindowOpen,
}

#[cw_serde]
pub struct Empty {}

#[cw_serde]
pub struct Offer {
    pub shop: Addr,
    pub price: Uint128,
    pub reward: Uint128,
    /// Rewards that are funded and not set aside for an order.
    pub available: Uint128,
    pub return_seconds: u64,
    pub min_level: u8,
    pub open: bool,
}

#[cw_serde]
pub enum Status {
    Held,
    Settled,
}

#[cw_serde]
pub struct Order {
    pub offer: u64,
    pub buyer: Addr,
    pub referrer: Addr,
    pub returnable_until: u64,
    pub status: Status,
}

#[cw_serde]
pub enum ExecuteMsg {
    /// Attach a whole number of rewards in umec.
    CreateOffer {
        price: Uint128,
        reward: Uint128,
        return_seconds: u64,
        min_level: u8,
    },
    /// Attach exactly the price in umec.
    Buy { offer: u64, referrer: String },
    /// The buyer returns the order inside the window.
    Return { shop: String },
    /// Anyone can settle an order once its window has closed.
    Settle { shop: String, buyer: String },
    /// The shop stops new orders and takes back rewards that are not set aside.
    Close { offer: u64 },
}

#[cw_serde]
#[derive(QueryResponses)]
pub enum QueryMsg {
    #[returns(Offer)]
    Offer { id: u64 },
    #[returns(Option<Order>)]
    Order { shop: String, buyer: String },
    #[returns(Eligibility)]
    Eligibility { address: String, min_level: u8 },
}

#[cw_serde]
pub struct Eligibility {
    pub eligible: bool,
    pub reason: Option<String>,
}

const NEXT: Item<u64> = Item::new("next");
const OFFERS: Map<u64, Offer> = Map::new("offers");
/// Keyed by shop and ME ID, so changing wallet or offer does not reset it.
const ORDERS: Map<(&Addr, &str), Order> = Map::new("orders");
/// The ME ID used by a buyer wallet in its latest order at a shop.
const BUYERS: Map<(&Addr, &Addr), String> = Map::new("buyers");

#[derive(Deserialize)]
struct DidResponse {
    info: DidInfo,
}
#[derive(Deserialize)]
struct DidInfo {
    did: String,
    address: String,
    status: String,
    #[serde(rename = "kycLevel")]
    level: String,
}

fn level(name: &str) -> u8 {
    match name {
        "KYC_LEVEL_ONE" => 1,
        "KYC_LEVEL_TWO" => 2,
        "KYC_LEVEL_THREE" => 3,
        "KYC_LEVEL_FOUR" => 4,
        "KYC_LEVEL_FIVE" => 5,
        _ => 0,
    }
}

/// Read the ME ID of an account from ME Hub. Anything other than an active ID
/// that belongs to this exact account is refused, including a failed lookup.
fn me_id(querier: &QuerierWrapper, account: &Addr, min_level: u8) -> Result<String, Error> {
    let missing = || Error::NoMeId(account.to_string());
    let bytes = account.as_bytes();
    let mut data = vec![0x0a, u8::try_from(bytes.len()).map_err(|_| missing())?];
    data.extend_from_slice(bytes);
    let found: DidResponse = querier
        .query(&QueryRequest::Stargate {
            path: DID_QUERY.into(),
            data: data.into(),
        })
        .map_err(|_| missing())?;
    let info = found.info;
    if info.did.is_empty() || info.address != account.as_str() || info.status != "DID_STATUS_ACTIVE"
    {
        return Err(missing());
    }
    if level(&info.level) < min_level {
        return Err(Error::LevelTooLow(account.to_string()));
    }
    Ok(info.did)
}

fn paid(info: &MessageInfo) -> Result<Uint128, Error> {
    match info.funds.as_slice() {
        [coin] if coin.denom == DENOM && !coin.amount.is_zero() => Ok(coin.amount),
        _ => Err(Error::WrongPayment),
    }
}

fn send(to: &Addr, amount: Uint128) -> BankMsg {
    BankMsg::Send {
        to_address: to.to_string(),
        amount: coins(amount.u128(), DENOM),
    }
}

#[entry_point]
pub fn instantiate(deps: DepsMut, _: Env, _: MessageInfo, _: Empty) -> Result<Response, Error> {
    NEXT.save(deps.storage, &1)?;
    Ok(Response::new())
}

#[entry_point]
pub fn execute(
    deps: DepsMut,
    env: Env,
    info: MessageInfo,
    msg: ExecuteMsg,
) -> Result<Response, Error> {
    if !matches!(msg, ExecuteMsg::CreateOffer { .. } | ExecuteMsg::Buy { .. })
        && !info.funds.is_empty()
    {
        return Err(Error::WrongPayment);
    }
    match msg {
        ExecuteMsg::CreateOffer {
            price,
            reward,
            return_seconds,
            min_level,
        } => {
            let budget = paid(&info)?;
            if price.is_zero()
                || reward.is_zero()
                || return_seconds == 0
                || return_seconds > MAX_WINDOW
                || !(1..=5).contains(&min_level)
                || !budget
                    .checked_rem(reward)
                    .map_err(StdError::from)?
                    .is_zero()
            {
                return Err(Error::InvalidOffer);
            }
            me_id(&deps.querier, &info.sender, min_level)?;
            let id = NEXT.load(deps.storage)?;
            NEXT.save(deps.storage, &(id + 1))?;
            let offer = Offer {
                shop: info.sender,
                price,
                reward,
                available: budget,
                return_seconds,
                min_level,
                open: true,
            };
            OFFERS.save(deps.storage, id, &offer)?;
            Ok(Response::new()
                .add_attribute("action", "create_offer")
                .add_attribute("offer", id.to_string()))
        }
        ExecuteMsg::Buy {
            offer: id,
            referrer,
        } => {
            let mut offer = OFFERS.load(deps.storage, id)?;
            if !offer.open {
                return Err(Error::Closed);
            }
            if paid(&info)? != offer.price {
                return Err(Error::WrongPayment);
            }
            let referrer = deps.api.addr_validate(&referrer)?;
            let buyer_id = me_id(&deps.querier, &info.sender, offer.min_level)?;
            let referrer_id = me_id(&deps.querier, &referrer, offer.min_level)?;
            if buyer_id == referrer_id {
                return Err(Error::SelfReferral);
            }
            if ORDERS.has(deps.storage, (&offer.shop, &buyer_id)) {
                return Err(Error::AlreadyUsed);
            }
            offer.available = offer
                .available
                .checked_sub(offer.reward)
                .map_err(|_| Error::NoReward)?;
            OFFERS.save(deps.storage, id, &offer)?;
            BUYERS.save(deps.storage, (&offer.shop, &info.sender), &buyer_id)?;
            let order = Order {
                offer: id,
                buyer: info.sender,
                referrer,
                returnable_until: env.block.time.seconds() + offer.return_seconds,
                status: Status::Held,
            };
            ORDERS.save(deps.storage, (&offer.shop, &buyer_id), &order)?;
            Ok(Response::new()
                .add_attribute("action", "buy")
                .add_attribute("offer", id.to_string())
                .add_attribute("reward", "set_aside"))
        }
        ExecuteMsg::Return { shop } => {
            let shop = deps.api.addr_validate(&shop)?;
            let (id, order) = held(deps.as_ref(), &shop, &info.sender)?;
            if env.block.time.seconds() > order.returnable_until {
                return Err(Error::WindowClosed);
            }
            let mut offer = OFFERS.load(deps.storage, order.offer)?;
            ORDERS.remove(deps.storage, (&shop, &id));
            BUYERS.remove(deps.storage, (&shop, &info.sender));
            let mut response = Response::new()
                .add_message(send(&order.buyer, offer.price))
                .add_attribute("action", "return");
            if offer.open {
                offer.available += offer.reward;
                OFFERS.save(deps.storage, order.offer, &offer)?;
            } else {
                // A closed offer has no further use for the freed reward.
                response = response.add_message(send(&shop, offer.reward));
            }
            Ok(response.add_attribute("reward", "released"))
        }
        ExecuteMsg::Settle { shop, buyer } => {
            let shop = deps.api.addr_validate(&shop)?;
            let buyer = deps.api.addr_validate(&buyer)?;
            let (id, mut order) = held(deps.as_ref(), &shop, &buyer)?;
            if env.block.time.seconds() <= order.returnable_until {
                return Err(Error::WindowOpen);
            }
            let offer = OFFERS.load(deps.storage, order.offer)?;
            order.status = Status::Settled;
            ORDERS.save(deps.storage, (&shop, &id), &order)?;
            Ok(Response::new()
                .add_message(send(&shop, offer.price))
                .add_message(send(&order.referrer, offer.reward))
                .add_attribute("action", "settle")
                .add_attribute("reward", "paid"))
        }
        ExecuteMsg::Close { offer: id } => {
            let mut offer = OFFERS.load(deps.storage, id)?;
            if offer.shop != info.sender {
                return Err(Error::NotAllowed);
            }
            if !offer.open {
                return Err(Error::Closed);
            }
            let left = offer.available;
            offer.open = false;
            offer.available = Uint128::zero();
            OFFERS.save(deps.storage, id, &offer)?;
            let response = Response::new().add_attribute("action", "close");
            Ok(if left.is_zero() {
                response
            } else {
                response.add_message(send(&offer.shop, left))
            })
        }
    }
}

fn held(deps: Deps, shop: &Addr, buyer: &Addr) -> Result<(String, Order), Error> {
    let id = BUYERS
        .may_load(deps.storage, (shop, buyer))?
        .ok_or(Error::NoOrder)?;
    let order = ORDERS
        .may_load(deps.storage, (shop, &id))?
        .filter(|order| order.status == Status::Held && order.buyer == *buyer)
        .ok_or(Error::NoOrder)?;
    Ok((id, order))
}

#[entry_point]
pub fn query(deps: Deps, _: Env, msg: QueryMsg) -> StdResult<Binary> {
    match msg {
        QueryMsg::Offer { id } => to_json_binary(&OFFERS.load(deps.storage, id)?),
        QueryMsg::Order { shop, buyer } => {
            let shop = deps.api.addr_validate(&shop)?;
            let buyer = deps.api.addr_validate(&buyer)?;
            let order = match BUYERS.may_load(deps.storage, (&shop, &buyer))? {
                Some(id) => ORDERS.may_load(deps.storage, (&shop, &id))?,
                None => None,
            };
            to_json_binary(&order)
        }
        QueryMsg::Eligibility { address, min_level } => {
            let account = deps.api.addr_validate(&address)?;
            let reason = me_id(&deps.querier, &account, min_level)
                .err()
                .map(|error| match error {
                    Error::LevelTooLow(_) => "ME_ID_LEVEL_TOO_LOW".to_string(),
                    _ => "NO_ACTIVE_ME_ID".to_string(),
                });
            to_json_binary(&Eligibility {
                eligible: reason.is_none(),
                reason,
            })
        }
    }
}

#[cfg(test)]
mod tests;
