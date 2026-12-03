import { hashDomain, hashTypedData, keccak256, namehash, stringToHex, toHex, type Address } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { describe, expect, it } from 'vitest'
import {
  accountProofKey, accountsKey, agentRegistrationKey, consentTypedData, CONSENT_TYPES, decodeAccounts, decodePaymentPreference, encodeAccounts,
  encodePaymentPreference, encodeProof, erc7930, verifyEoaProof,
} from '../src/ensip.js'

describe('ERC-7930 and ENSIP-31 (examples from the ENSIPs)', () => {
  it('encodes the ENSIP-31 example entries', () => {
    expect(erc7930(1, '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48')).toBe('0x00010000010114a0b86991c6218b36c1d19d4a2e9eb0ce3606eb48')
    expect(erc7930(8453, '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913')).toBe('0x0001000002210514833589fcd6edb6e08f4c7c32d4f71b54bda02913')
    expect(erc7930(1)).toBe('0x00010000010100')
  })
  it('round-trips the 62-byte ENSIP-31 record', () => {
    const rec = '0x00010000010114a0b86991c6218b36c1d19d4a2e9eb0ce3606eb480001000002210514833589fcd6edb6e08f4c7c32d4f71b54bda0291300010000010100'
    expect(encodePaymentPreference([
      { chainId: 1, token: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48' },
      { chainId: 8453, token: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913' },
      { chainId: 1 },
    ])).toBe(rec)
    expect(decodePaymentPreference(rec)).toEqual([
      { chainId: 1n, token: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48' },
      { chainId: 8453n, token: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913' },
      { chainId: 1n },
    ])
  })
  it('ignores the whole record when one entry is malformed', () => {
    expect(decodePaymentPreference('0x00010000010100' + '0001000001')).toBeNull()
  })
  it('builds the ENSIP-25 example key', () => {
    expect(agentRegistrationKey({ chainId: 1, address: '0x8004A169FB4a3325136EB29fA0ceB6D2e539a432' }, 167)).toBe(
      'agent-registration[0x000100000101148004a169fb4a3325136eb29fa0ceb6d2e539a432][167]',
    )
    expect(erc7930(11155111, '0x8004A169FB4a3325136EB29fA0ceB6D2e539a432').startsWith('0x00010000' + '03aa36a7' + '14')).toBe(true)
  })
})

describe('ENSIP-28', () => {
  it('uses the keys and encoding of the ENSIP example', () => {
    expect(accountsKey(1)).toBe('accounts[1]')
    expect(accountProofKey(1, '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045')).toBe('accounts[1][0xd8da6bf26964af9d7eed9e03e53415d37aa96045]')
    const v = encodeAccounts(['0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045', '0xb8c2C29ee19D8307cb7255e1Cd9CbDE883A267d5'])
    expect(v).toBe('0x000000000000000000000000d8da6bf26964af9d7eed9e03e53415d37aa96045000000000000000000000000b8c2c29ee19d8307cb7255e1cd9cbde883a267d5')
    expect(decodeAccounts(v)).toEqual(['0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045', '0xb8c2C29ee19D8307cb7255e1Cd9CbDE883A267d5'])
  })
  it('matches the ENSIP type hash and Sepolia domain separator', () => {
    expect(keccak256(stringToHex('Consent(bytes32 node,uint256 accountChainId,address account,uint256 expiresAt)'))).toBe('0x8dff32c14409d396587044aa7663b77f60b1d374ec13710f3f0acdc3a810a94d')
    expect(hashDomain({ domain: { name: 'ENS Name Owned Accounts', version: '1', chainId: 11155111 }, types: { EIP712Domain: [{ name: 'name', type: 'string' }, { name: 'version', type: 'string' }, { name: 'chainId', type: 'uint256' }], ...CONSENT_TYPES } })).toBe(
      '0x0e8de794261382cbb6e04b05bebc36d7e32e3461ee7f992d81fb7236a1419cd6',
    )
    expect(hashDomain({ domain: { name: 'ENS Name Owned Accounts', version: '1', chainId: 1 }, types: { EIP712Domain: [{ name: 'name', type: 'string' }, { name: 'version', type: 'string' }, { name: 'chainId', type: 'uint256' }], ...CONSENT_TYPES } })).toBe(
      '0xefbd5fd6831eeaf1b039217878898cb25c5afb12a1789321e1e4b870d56bdab0',
    )
  })
  it('verifies a consent and rejects copies to another name, chain or account', async () => {
    const acct = privateKeyToAccount(generatePrivateKey())
    const node = namehash('demo.0x4agent.eth')
    const now = 1_800_000_000n
    const expiresAt = now + 86_400n * 30n
    const sig = await acct.signTypedData(consentTypedData({ node, recordsChainId: 11155111, accountChainId: 143, account: acct.address, expiresAt }))
    const proof = encodeProof(expiresAt, sig)
    const base = { node, recordsChainId: 11155111, accountChainId: 143, account: acct.address as Address, proof, now }
    expect(await verifyEoaProof(base)).toEqual({ ok: true })
    expect((await verifyEoaProof({ ...base, node: namehash('other.0x4agent.eth') })).ok).toBe(false)
    expect((await verifyEoaProof({ ...base, accountChainId: 1 })).ok).toBe(false)
    expect((await verifyEoaProof({ ...base, recordsChainId: 1 })).ok).toBe(false)
    expect((await verifyEoaProof({ ...base, account: '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045' })).ok).toBe(false)
    expect(await verifyEoaProof({ ...base, now: expiresAt })).toEqual({ ok: false, reason: 'proof has expired' })
    expect((await verifyEoaProof({ ...base, proof: encodeProof(now + 3n * 365n * 86_400n, sig) })).ok).toBe(false)
    expect((await verifyEoaProof({ ...base, proof: undefined })).ok).toBe(false)
    expect(hashTypedData(consentTypedData({ node, recordsChainId: 11155111, accountChainId: 143, account: acct.address, expiresAt }))).toMatch(/^0x[0-9a-f]{64}$/)
    expect(toHex(1)).toBe('0x1')
  })
})
