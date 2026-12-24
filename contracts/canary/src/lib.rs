#![no_std]
//! Canary: produces one real transaction of each kind that Stellar's 2026 upgrades added,
//! so an app's SDK can be tested on whether it can still read them.
//!
//! Every run deploys its own copy, owned by a throwaway key. It only ever holds test XLM.
use soroban_sdk::{
    auth::{Context, CustomAccountInterface},
    contract, contracterror, contractimpl,
    crypto::Hash,
    symbol_short, token, Address, BytesN, ContractExecutable, ContractExecutableRef, Env,
    Executable, MuxedAddress, String, Symbol, Vec,
};

const OWNER: Symbol = symbol_short!("owner");
const TAG: &str = "canary";

#[contracterror]
#[derive(Copy, Clone, Debug, PartialEq)]
#[repr(u32)]
pub enum Error {
    /// The approval did not name the owner as the delegate.
    OwnerDidNotApprove = 1,
}

#[contract]
pub struct Canary;

#[contractimpl]
impl Canary {
    pub fn __constructor(env: Env, owner: Address) {
        env.storage().instance().set(&OWNER, &owner);
    }

    pub fn owner(env: Env) -> Address {
        env.storage().instance().get(&OWNER).unwrap()
    }

    /// CAP-84: pays an address that carries a customer number (`W...` for contracts).
    /// Returns that number.
    pub fn pay(env: Env, token: Address, from: Address, to: MuxedAddress, amount: i128) -> Option<u64> {
        from.require_auth();
        token::TokenClient::new(&env, &token).transfer(&from, &to, &amount);
        to.id()
    }

    /// CAP-85: creates a contract that has no code of its own and points at this one's.
    pub fn share(env: Env, salt: BytesN<32>) -> Address {
        let owner = Self::owner(env.clone());
        owner.require_auth();
        let me = env.current_contract_address();
        let Some(Executable::Wasm(own_code)) = me.executable() else {
            unreachable!()
        };
        let tag = String::from_str(&env, TAG);
        env.executable_refs().set(&tag, &own_code);
        let code = ContractExecutable::ExternalRef(ContractExecutableRef { owner: me, tag });
        env.deployer()
            .with_current_contract(salt)
            .deploy_contract(code, (owner,))
    }
}

/// CAP-71: this contract is also an account. It has no key and lets its owner approve instead.
#[contractimpl]
impl CustomAccountInterface for Canary {
    type Signature = ();
    type Error = Error;

    fn __check_auth(env: Env, _payload: Hash<32>, _signature: (), _calls: Vec<Context>) -> Result<(), Error> {
        let owner = Self::owner(env.clone());
        if !env.custom_account().get_delegated_signers().contains(&owner) {
            return Err(Error::OwnerDidNotApprove);
        }
        env.custom_account().delegate_auth(&owner);
        Ok(())
    }
}

#[cfg(test)]
mod test;
