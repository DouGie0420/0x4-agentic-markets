import { readFileSync } from 'node:fs'
import { encodeAbiParameters, encodeFunctionData, parseAbiParameters, type Address, type Hex } from 'viem'
import { describe, expect, it } from 'vitest'
import { NATIVE } from '../src/addresses.js'
import { DecodeError, PROXY_ABI, ROUTER_ABI, decodeUniswapSwap } from '../src/decode.js'

const WALLET = '0x7D04D33777E1c12DA9B6d04ad2a7009A815Fc6F9' as Address
const USDC = '0x1c7d4b196cb0c7b01d743fbc6116a902379c7238'
const WETH = '0xfff9976782d46cc05630d1f6ebab18b2324d6b14'
const OTHER = '0x000000000000000000000000000000000000dEaD' as Address

/** Recorded Uniswap Trading API answers (Sepolia, router 2.0, proxy flow). */
function fixture(name: string) {
  const f = JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'))
  const s = f.swap.body.swap
  return { tx: { to: s.to as Address, data: s.data as Hex, value: BigInt(s.value) }, quote: f.quote.body.quote }
}

describe('decodeUniswapSwap on recorded API answers', () => {
  it('WETH -> USDC through the proxy, split over v3 and v4', () => {
    const { tx, quote } = fixture('weth-usdc-2.0')
    const d = decodeUniswapSwap(tx, WALLET)
    expect(d.via).toBe('proxy')
    expect(d.sellToken.toLowerCase()).toBe(WETH)
    expect(d.sellAmount).toBe(10n ** 15n)
    expect(d.legs.map((l) => l.pool)).toEqual(['v3', 'v4'])
    // What the calldata guarantees equals the API's minimum (to 1 unit of rounding).
    const g = d.guaranteed[USDC]!
    const min = BigInt(quote.output.minimumAmount)
    expect(g <= min && min - g <= 1n).toBe(true)
  })

  it('USDC -> WETH through the proxy, v3 only', () => {
    const { tx, quote } = fixture('usdc-weth-2.0')
    const d = decodeUniswapSwap(tx, WALLET)
    expect(d.legs.map((l) => l.pool)).toEqual(['v3'])
    expect(d.guaranteed[WETH]).toBeGreaterThan(0n)
    expect(BigInt(quote.output.minimumAmount) - d.guaranteed[WETH]! <= 1n).toBe(true)
  })

  it('ETH -> USDC straight to the router, with value', () => {
    const { tx, quote } = fixture('eth-usdc-2.0')
    const d = decodeUniswapSwap(tx, WALLET)
    expect(d.via).toBe('router')
    expect(d.sellToken).toBe(NATIVE)
    expect(d.sellAmount).toBe(10n ** 15n)
    const g = d.guaranteed[USDC]!
    expect(BigInt(quote.output.minimumAmount) - g <= 1n && g > 0n).toBe(true)
  })

  it('refuses a swap that pays someone else', () => {
    const { tx } = fixture('weth-usdc-2.0')
    // Same calldata, read as if another wallet sent it: the legs pay WALLET, not OTHER.
    expect(() => decodeUniswapSwap(tx, OTHER)).toThrow(DecodeError)
  })
})

describe('decodeUniswapSwap on crafted calldata', () => {
  const router = '0x3A9D48AB9751398BbFa63ad67599Bb04e4BdF98b' as Address
  const proxy = '0x0000000085E102724e78eCd2F45DC9cA239Affad' as Address
  const v3 = (recipient: Address, minOut: bigint) =>
    encodeAbiParameters(parseAbiParameters('address, uint256, uint256, bytes, bool'), [
      recipient,
      1000n,
      minOut,
      `0x${WETH.slice(2)}0001f4${USDC.slice(2)}` as Hex,
      false,
    ])
  const viaProxy = (commands: Hex, inputs: Hex[]) =>
    ({ to: proxy, value: 0n, data: encodeFunctionData({ abi: PROXY_ABI, functionName: 'execute', args: [router, WETH as Address, 1000n, commands, inputs, 2n ** 40n] }) })

  it('reads a plain v3 leg', () => {
    const d = decodeUniswapSwap(viaProxy('0x00', [v3(WALLET, 900n)]), WALLET)
    expect(d.guaranteed[USDC]).toBe(900n)
    expect(d.legs[0]!.fees).toEqual([500])
  })

  it('refuses TRANSFER (0x05) and PAY_PORTION (0x06)', () => {
    const transfer = encodeAbiParameters(parseAbiParameters('address, address, uint256'), [USDC as Address, OTHER, 1n])
    expect(() => decodeUniswapSwap(viaProxy('0x0005', [v3(WALLET, 900n), transfer]), WALLET)).toThrow(/0x05/)
    expect(() => decodeUniswapSwap(viaProxy('0x0006', [v3(WALLET, 900n), transfer]), WALLET)).toThrow(/fee recipient/)
  })

  it('refuses the allow-revert flag', () => {
    expect(() => decodeUniswapSwap(viaProxy('0x80', [v3(WALLET, 900n)]), WALLET)).toThrow(/0x80/)
  })

  it('does not count output left in the router', () => {
    const d = decodeUniswapSwap(viaProxy('0x00', [v3('0x0000000000000000000000000000000000000002', 900n)]), WALLET)
    expect(d.guaranteed[USDC] ?? 0n).toBe(0n)
  })

  it('treats MSG_SENDER as the proxy, not the wallet, on a proxy call', () => {
    expect(() => decodeUniswapSwap(viaProxy('0x00', [v3('0x0000000000000000000000000000000000000001', 900n)]), WALLET)).toThrow(DecodeError)
  })

  it('accepts MSG_SENDER on a direct router call', () => {
    const data = encodeFunctionData({ abi: ROUTER_ABI, functionName: 'execute', args: ['0x00', [v3('0x0000000000000000000000000000000000000001', 900n)], 2n ** 40n] })
    const d = decodeUniswapSwap({ to: router, data, value: 1000n }, WALLET)
    expect(d.guaranteed[USDC]).toBe(900n)
  })

  it('refuses an unknown function', () => {
    expect(() => decodeUniswapSwap({ to: router, data: '0x12345678', value: 0n }, WALLET)).toThrow(/Unknown function/)
  })
})

describe('integrator fee (PAY_PORTION)', () => {
  const FEE = '0x5F472529166c8897E6FfcC5Aa5258620c7bED338' as Address
  it('accepts our own 0.75% fee and counts only the sweep to the wallet', () => {
    const { tx, quote } = fixture('weth-usdc-fee75-2.0')
    const d = decodeUniswapSwap(tx, WALLET, { fee: { recipient: FEE, maxBips: 75 } })
    expect(d.feeBips).toBe(75)
    expect(d.guaranteed[USDC]).toBe(BigInt(quote.output.minimumAmount))
  })
  it('refuses the same fee when no fee is configured', () => {
    const { tx } = fixture('weth-usdc-fee75-2.0')
    expect(() => decodeUniswapSwap(tx, WALLET)).toThrow(/fee recipient/)
  })
  it('refuses a fee above the cap or to another address', () => {
    const { tx } = fixture('weth-usdc-fee75-2.0')
    expect(() => decodeUniswapSwap(tx, WALLET, { fee: { recipient: FEE, maxBips: 50 } })).toThrow(/above/)
    expect(() => decodeUniswapSwap(tx, WALLET, { fee: { recipient: OTHER, maxBips: 75 } })).toThrow(/fee recipient/)
  })
})
