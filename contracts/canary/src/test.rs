extern crate std;
use super::*;
use soroban_sdk::testutils::{Address as _, BytesN as _, MuxedAddress as _};
use soroban_sdk::xdr::{
    Int128Parts, InvokeContractArgs, ScAddress, ScVal, SorobanAddressCredentials,
    SorobanAddressCredentialsWithDelegates, SorobanAuthorizationEntry, SorobanAuthorizedFunction,
    SorobanAuthorizedInvocation, SorobanCredentials, SorobanDelegateSignature, StringM, VecM,
};

fn setup(env: &Env) -> (CanaryClient<'_>, Address, token::TokenClient<'_>) {
    let owner = Address::generate(env);
    let canary = CanaryClient::new(env, &env.register(Canary, (owner.clone(),)));
    let asset = env.register_stellar_asset_contract_v2(Address::generate(env));
    token::StellarAssetClient::new(env, &asset.address())
        .mock_all_auths()
        .mint(&owner, &1_000);
    (canary, owner, token::TokenClient::new(env, &asset.address()))
}

#[test]
fn pay_moves_money_and_returns_the_customer_number() {
    let env = Env::default();
    let (canary, owner, token) = setup(&env);
    let shop = Address::generate(&env);
    let customer = MuxedAddress::new(shop.clone(), 1042);

    let id = canary.mock_all_auths().pay(&token.address, &owner, &customer, &250);

    assert_eq!(id, Some(1042));
    assert_eq!(token.balance(&shop), 250);
    assert_eq!(token.balance(&owner), 750);
}

#[test]
fn pay_needs_the_payer() {
    let env = Env::default();
    let (canary, owner, token) = setup(&env);
    let shop = Address::generate(&env);

    assert!(canary.try_pay(&token.address, &owner, &shop, &250).is_err());
    assert_eq!(token.balance(&owner), 1_000);
}

#[test]
fn share_needs_the_owner() {
    let env = Env::default();
    let (canary, _, _) = setup(&env);
    assert!(canary.try_share(&BytesN::random(&env)).is_err());
}

// What a wallet attaches when a delegate approves for the canary account (CAP-71).
fn approval(canary: &Address, delegate: &Address, token: &Address, to: &Address, amount: i128) -> SorobanAuthorizationEntry {
    let sc = |a: &Address| ScAddress::from(a.clone());
    SorobanAuthorizationEntry {
        credentials: SorobanCredentials::AddressWithDelegates(SorobanAddressCredentialsWithDelegates {
            address_credentials: SorobanAddressCredentials {
                address: sc(canary),
                nonce: 1,
                signature_expiration_ledger: 100,
                signature: ScVal::Void,
            },
            delegates: std::vec![SorobanDelegateSignature {
                address: sc(delegate),
                signature: ScVal::Void,
                nested_delegates: VecM::default(),
            }]
            .try_into()
            .unwrap(),
        }),
        root_invocation: SorobanAuthorizedInvocation {
            function: SorobanAuthorizedFunction::ContractFn(InvokeContractArgs {
                contract_address: sc(token),
                function_name: StringM::try_from("transfer").unwrap().into(),
                args: std::vec![
                    ScVal::Address(sc(canary)),
                    ScVal::Address(sc(to)),
                    ScVal::I128(Int128Parts { hi: 0, lo: amount as u64 }),
                ]
                .try_into()
                .unwrap(),
            }),
            sub_invocations: VecM::default(),
        },
    }
}

// Approves everything, so these tests only depend on who the canary asks.
#[contract]
struct YesAccount;

#[contractimpl]
impl CustomAccountInterface for YesAccount {
    type Signature = ();
    type Error = Error;
    fn __check_auth(_env: Env, _payload: Hash<32>, _signature: (), _calls: Vec<Context>) -> Result<(), Error> {
        Ok(())
    }
}

fn pay_from_the_account(delegate_is_owner: bool) -> (bool, i128) {
    let env = Env::default();
    let owner = env.register(YesAccount, ());
    let stranger = env.register(YesAccount, ());
    let canary = env.register(Canary, (owner.clone(),));
    let asset = env.register_stellar_asset_contract_v2(Address::generate(&env));
    token::StellarAssetClient::new(&env, &asset.address())
        .mock_all_auths()
        .mint(&canary, &1_000);
    let shop = Address::generate(&env);
    let delegate = if delegate_is_owner { owner } else { stranger };

    env.set_auths(&[approval(&canary, &delegate, &asset.address(), &shop, 250)]);
    let token = token::TokenClient::new(&env, &asset.address());
    let paid = token.try_transfer(&canary, &shop, &250).is_ok();
    (paid, token.balance(&shop))
}

#[test]
fn the_owner_can_approve_for_the_account() {
    assert_eq!(pay_from_the_account(true), (true, 250));
}

#[test]
fn a_stranger_cannot_approve_for_the_account() {
    assert_eq!(pay_from_the_account(false), (false, 0));
}
