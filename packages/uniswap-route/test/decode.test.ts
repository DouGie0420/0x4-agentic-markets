import { readFileSync } from 'node:fs'
import { encodeAbiParameters, encodeFunctionData, parseAbiParameters, type Address, type Hex } from 'viem'
import { describe, expect, it } from 'vitest'
import { NATIVE, SWAP_PROXY_LEGACY, UNIVERSAL_ROUTER } from '../src/addresses.js'
import { DecodeError, PROXY_ABI, ROUTER_ABI, decodeUniswapSwap } from '../src/decode.js'

const WALLET = '0x7D04D33777E1c12DA9B6d04ad2a7009A815Fc6F9' as Address
const FEE = '0x5F472529166c8897E6FfcC5Aa5258620c7bED338' as Address
const USDC = '0x1c7d4b196cb0c7b01d743fbc6116a902379c7238'
const WETH = '0xfff9976782d46cc05630d1f6ebab18b2324d6b14'
const OTHER = '0x000000000000000000000000000000000000dEaD' as Address
const fee = { fee: { recipient: FEE, maxBips: 75 } }

/** Recorded Uniswap Trading API answers (router 2.1.2, proxy flow, 75 bps integrator fee to FEE). */
function fixture(name: string) {
  const f = JSON.parse(readFileSync(new URL(`./fixtures/${name}-2.1.2.json`, import.meta.url), 'utf8'))
  const s = f.swap.body.swap
  return { tx: { to: s.to as Address, data: s.data as Hex, value: BigInt(s.value) }, quote: f.quote.body.quote, chainId: f.request.chainId as number, request: f.request }
}

const RECORDED = [
  { name: 'eth-usdc-1', via: 'router', pools: ['v4'] },
  { name: 'usdc-eth-1', via: 'proxy', pools: ['v3'] },
  { name: 'usdc-eth-v4-1', via: 'proxy', pools: ['v4'] },
  { name: 'eth-usdc-8453', via: 'router', pools: ['v3'] },
  { name: 'usdc-eth-8453', via: 'proxy', pools: ['v3'] },
  { name: 'eth-usdc-42161', via: 'router', pools: ['v4'] },
  { name: 'bnb-usdt-56', via: 'router', pools: ['v3'] },
  { name: 'usdt-bnb-56', via: 'proxy', pools: ['v3'] },
  { name: 'weth-usdc-11155111', via: 'proxy', pools: ['v3'] },
  { name: 'eth-usdc-11155111', via: 'router', pools: ['v3'] },
] as const

/** Replace every occurrence of one address inside calldata. */
const swapAddr = (data: Hex, from: string, to: string) => data.replaceAll(from.slice(2).toLowerCase(), to.slice(2).toLowerCase()) as Hex

describe('decodeUniswapSwap on recorded 2.1.2 answers', () => {
  for (const r of RECORDED) {
    it(`${r.name}: accepts, guarantees the API minimum to the swapper and pays 75 bps to the fee wallet`, () => {
      const { tx, quote, chainId, request } = fixture(r.name)
      const d = decodeUniswapSwap(tx, WALLET, fee)
      expect(d.via).toBe(r.via)
      expect(d.router).toBe(UNIVERSAL_ROUTER[chainId])
      if (r.via === 'proxy') expect(tx.to).toBe(SWAP_PROXY_LEGACY)
      else expect(tx.to).toBe(UNIVERSAL_ROUTER[chainId])
      expect(d.legs.map((l) => l.pool)).toEqual(r.pools)
      expect(d.sellAmount).toBe(BigInt(request.amount))
      expect(d.sellToken.toLowerCase()).toBe(request.tokenIn.toLowerCase())
      expect(d.feeBips).toBe(75)
      const mine = quote.aggregatedOutputs.find((o: any) => o.recipient === WALLET && !o.fee)
      expect(BigInt(quote.output.minimumAmount)).toBe(BigInt(mine.minAmount))
      // The calldata guarantees exactly the API's minimum to the swapper, and nothing else is credited.
      expect(d.guaranteed).toEqual({ [request.tokenOut.toLowerCase()]: BigInt(mine.minAmount) })
    })
  }

  it('refuses the fee when no fee is configured, above the cap, or to another address', () => {
    for (const name of ['eth-usdc-1', 'usdc-eth-8453', 'weth-usdc-11155111']) {
      const { tx } = fixture(name)
      expect(() => decodeUniswapSwap(tx, WALLET)).toThrow(/fee recipient/)
      expect(() => decodeUniswapSwap(tx, WALLET, { fee: { recipient: FEE, maxBips: 74 } })).toThrow(/above/)
      expect(() => decodeUniswapSwap(tx, WALLET, { fee: { recipient: OTHER, maxBips: 75 } })).toThrow(/fee recipient/)
      // The same calldata with the fee redirected to another address.
      expect(() => decodeUniswapSwap({ ...tx, data: swapAddr(tx.data, FEE, OTHER) }, WALLET, fee)).toThrow(/fee recipient/)
    }
  })

  it('refuses output to another address', () => {
    for (const r of RECORDED) {
      const { tx } = fixture(r.name)
      expect(() => decodeUniswapSwap({ ...tx, data: swapAddr(tx.data, WALLET, OTHER) }, WALLET, fee)).toThrow(DecodeError)
      // Read as if another wallet sent it: the output goes to WALLET, not OTHER.
      expect(() => decodeUniswapSwap(tx, OTHER, fee)).toThrow(DecodeError)
    }
  })

  it('refuses a non-canonical encoding; only the API short "unix" tag may follow the call', () => {
    const { tx } = fixture('eth-usdc-8453')
    // Every recorded answer ends with a 22-byte tag starting with "unix".
    expect(tx.data.slice(-44, -36)).toBe('756e6978')
    const bare = tx.data.slice(0, -44) as Hex
    expect(decodeUniswapSwap({ ...tx, data: bare }, WALLET, fee).feeBips).toBe(75)
    expect(() => decodeUniswapSwap({ ...tx, data: `${bare}${'00'.repeat(32)}` as Hex }, WALLET, fee)).toThrow(/canonical/)
    expect(() => decodeUniswapSwap({ ...tx, data: `${bare}756e6978${'00'.repeat(28)}` as Hex }, WALLET, fee)).toThrow(/canonical/)
    expect(() => decodeUniswapSwap({ ...tx, data: `${bare}deadbeef` as Hex }, WALLET, fee)).toThrow(/canonical/)
  })
})

describe('decodeUniswapSwap on crafted calldata', () => {
  const router = UNIVERSAL_ROUTER[11155111]!
  const proxy = '0x0000000085E102724e78eCd2F45DC9cA239Affad' as Address
  const path = `0x${WETH.slice(2)}0001f4${USDC.slice(2)}` as Hex
  const v3 = (recipient: Address, minOut: bigint, payerIsUser = false) =>
    encodeAbiParameters(parseAbiParameters('address, uint256, uint256, bytes, bool, uint256[]'), [recipient, 1000n, minOut, path, payerIsUser, []])
  const viaProxy = (commands: Hex, inputs: Hex[]) =>
    ({ to: proxy, value: 0n, data: encodeFunctionData({ abi: PROXY_ABI, functionName: 'execute', args: [router, WETH as Address, 1000n, commands, inputs, 2n ** 40n] }) })
  const direct = (commands: Hex, inputs: Hex[]) =>
    ({ to: router, value: 1000n, data: encodeFunctionData({ abi: ROUTER_ABI, functionName: 'execute', args: [commands, inputs, 2n ** 40n] }) })

  it('reads a plain v3 leg', () => {
    const d = decodeUniswapSwap(viaProxy('0x00', [v3(WALLET, 900n)]), WALLET)
    expect(d.guaranteed[USDC]).toBe(900n)
    expect(d.legs[0]!.fees).toEqual([500])
  })

  it('reads a plain v2 leg', () => {
    const v2 = encodeAbiParameters(parseAbiParameters('address, uint256, uint256, address[], bool, uint256[]'), [WALLET, 1000n, 800n, [WETH as Address, USDC as Address], false, []])
    expect(decodeUniswapSwap(viaProxy('0x08', [v2]), WALLET).guaranteed[USDC]).toBe(800n)
  })

  it('refuses the 2.0 layout (no minHopPriceX36)', () => {
    const old = encodeAbiParameters(parseAbiParameters('address, uint256, uint256, bytes, bool'), [WALLET, 1000n, 900n, path, false])
    expect(() => decodeUniswapSwap(viaProxy('0x00', [old]), WALLET)).toThrow(DecodeError)
  })

  it('refuses a leg that pulls from the wallet through Permit2', () => {
    expect(() => decodeUniswapSwap(viaProxy('0x00', [v3(WALLET, 900n, true)]), WALLET)).toThrow(/Permit2/)
  })

  it('refuses TRANSFER (0x05) and a fee without a configured recipient', () => {
    const transfer = encodeAbiParameters(parseAbiParameters('address, address, uint256'), [USDC as Address, OTHER, 1n])
    expect(() => decodeUniswapSwap(viaProxy('0x0005', [v3(WALLET, 900n), transfer]), WALLET)).toThrow(/0x05/)
    expect(() => decodeUniswapSwap(viaProxy('0x0006', [v3(WALLET, 900n), transfer]), WALLET)).toThrow(/fee recipient/)
    expect(() => decodeUniswapSwap(viaProxy('0x0007', [v3(WALLET, 900n), transfer]), WALLET)).toThrow(/fee recipient/)
  })

  it('caps PAY_PORTION and PAY_PORTION_FULL_PRECISION together', () => {
    const p6 = encodeAbiParameters(parseAbiParameters('address, address, uint256'), [USDC as Address, FEE, 50n])
    const p7 = encodeAbiParameters(parseAbiParameters('address, address, uint256'), [USDC as Address, FEE, 30n * 10n ** 14n])
    const sweep = encodeAbiParameters(parseAbiParameters('address, address, uint256'), [USDC as Address, WALLET, 700n])
    const tx = viaProxy('0x00060704', [v3('0x0000000000000000000000000000000000000002', 0n), p6, p7, sweep])
    expect(() => decodeUniswapSwap(tx, WALLET, fee)).toThrow(/80 bips, above/)
    const d = decodeUniswapSwap(tx, WALLET, { fee: { recipient: FEE, maxBips: 80 } })
    expect(d.feeBips).toBe(80)
    expect(d.guaranteed[USDC]).toBe(700n)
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
    const d = decodeUniswapSwap(direct('0x00', [v3('0x0000000000000000000000000000000000000001', 900n)]), WALLET)
    expect(d.guaranteed[USDC]).toBe(900n)
  })

  it('refuses an unknown function', () => {
    expect(() => decodeUniswapSwap({ to: router, data: '0x12345678', value: 0n }, WALLET)).toThrow(/Unknown function/)
  })

  describe('v4 plans: only what provably reaches the wallet counts', () => {
    const A = { SWAP_SINGLE: '06', SETTLE: '0b', SETTLE_ALL: '0c', TAKE: '0e', TAKE_ALL: '0f', TAKE_PORTION: '10' }
    const single = (min: bigint, amountIn = 1000n) =>
      encodeAbiParameters(
        parseAbiParameters('((address, address, uint24, int24, address), bool, uint128, uint128, uint256, bytes)'),
        [[[NATIVE, USDC as Address, 500, 10, NATIVE], true, amountIn, min, 0n, '0x']],
      )
    const settle = (currency: Address, payerIsUser: boolean) => encodeAbiParameters(parseAbiParameters('address, uint256, bool'), [currency, 0n, payerIsUser])
    const take = (recipient: Address, amount: bigint) => encodeAbiParameters(parseAbiParameters('address, address, uint256'), [USDC as Address, recipient, amount])
    const takeAll = (min: bigint) => encodeAbiParameters(parseAbiParameters('address, uint256'), [USDC as Address, min])
    const plan = (actions: string[], params: Hex[]) => encodeAbiParameters(parseAbiParameters('bytes, bytes[]'), [`0x${actions.join('')}`, params])
    const THIS = '0x0000000000000000000000000000000000000002' as Address
    const sweep = (min: bigint) => encodeAbiParameters(parseAbiParameters('address, address, uint256'), [USDC as Address, WALLET, min])

    it('a full-credit TAKE to the wallet carries the swap minimum', () => {
      const d = decodeUniswapSwap(direct('0x10', [plan([A.SWAP_SINGLE, A.SETTLE, A.TAKE], [single(1000n), settle(NATIVE, true), take(WALLET, 0n)])]), WALLET)
      expect(d.guaranteed[USDC]).toBe(1000n)
    })

    it('TAKE_ALL counts the larger of its own minimum and the swap minimum', () => {
      const d = decodeUniswapSwap(direct('0x10', [plan([A.SWAP_SINGLE, A.SETTLE_ALL, A.TAKE_ALL], [single(1000n), encodeAbiParameters(parseAbiParameters('address, uint256'), [NATIVE, 1000n]), takeAll(400n)])]), WALLET)
      expect(d.guaranteed[USDC]).toBe(1000n)
    })

    it('part sent to the router first by a fixed TAKE is not counted for the wallet', () => {
      const d = decodeUniswapSwap(
        direct('0x10', [plan([A.SWAP_SINGLE, A.SETTLE, A.TAKE, A.TAKE], [single(1000n), settle(NATIVE, true), take(THIS, 900n), take(WALLET, 0n)])]),
        WALLET,
      )
      expect(d.guaranteed[USDC]).toBe(100n)
    })

    it('a fixed TAKE to the wallet counts exactly its amount', () => {
      const d = decodeUniswapSwap(
        direct('0x10', [plan([A.SWAP_SINGLE, A.SETTLE, A.TAKE, A.TAKE], [single(1000n), settle(NATIVE, true), take(WALLET, 300n), take(THIS, 0n)])]),
        WALLET,
      )
      expect(d.guaranteed[USDC]).toBe(300n)
    })

    it('refuses a plan whose output is left to fixed TAKEs (unprovable)', () => {
      // The old decoder credited the whole pool minimum (1000) for this plan; only 1 provably reaches the wallet.
      const tx = direct('0x10', [plan([A.SWAP_SINGLE, A.SETTLE, A.TAKE], [single(1000n), settle(NATIVE, true), take(WALLET, 1n)])])
      expect(() => decodeUniswapSwap(tx, WALLET)).toThrow(/cannot be proven/)
      const tx2 = direct('0x10', [plan([A.SWAP_SINGLE, A.SETTLE, A.TAKE, A.TAKE], [single(1000n), settle(NATIVE, true), take(THIS, 900n), take(WALLET, 100n)])])
      expect(() => decodeUniswapSwap(tx2, WALLET)).toThrow(/cannot be proven/)
    })

    it('a full-credit TAKE to the router counts only through the SWEEP', () => {
      const d = decodeUniswapSwap(direct('0x1004', [plan([A.SWAP_SINGLE, A.SETTLE, A.TAKE], [single(1000n), settle(NATIVE, true), take(THIS, 0n)]), sweep(950n)]), WALLET)
      expect(d.guaranteed[USDC]).toBe(950n)
    })

    it('a v4 take to a third party is refused', () => {
      expect(() => decodeUniswapSwap(direct('0x10', [plan([A.SWAP_SINGLE, A.SETTLE, A.TAKE], [single(1000n), settle(NATIVE, true), take(OTHER, 0n)])]), WALLET)).toThrow(/would pay/)
    })

    it('TAKE_ALL through the proxy is refused', () => {
      expect(() => decodeUniswapSwap(viaProxy('0x10', [plan([A.SWAP_SINGLE, A.SETTLE, A.TAKE_ALL], [single(1000n), settle(NATIVE, false), takeAll(1000n)])]), WALLET)).toThrow(/proxy/)
    })

    it('an ERC-20 settle paid by the user (Permit2) is refused', () => {
      expect(() =>
        decodeUniswapSwap(direct('0x10', [plan([A.SWAP_SINGLE, A.SETTLE, A.TAKE], [single(1000n), settle(USDC as Address, true), take(WALLET, 0n)])]), WALLET),
      ).toThrow(/Permit2/)
    })

    it('TAKE_PORTION only as our own fee, and it lowers the bound', () => {
      const portion = (recipient: Address, bips: bigint) => encodeAbiParameters(parseAbiParameters('address, address, uint256'), [USDC as Address, recipient, bips])
      const mk = (recipient: Address) =>
        direct('0x10', [plan([A.SWAP_SINGLE, A.SETTLE, A.TAKE_PORTION, A.TAKE], [single(10_000n), settle(NATIVE, true), portion(recipient, 75n), take(WALLET, 0n)])])
      const d = decodeUniswapSwap(mk(FEE), WALLET, fee)
      expect(d.feeBips).toBe(75)
      expect(d.guaranteed[USDC]).toBe(10_000n - 75n)
      expect(() => decodeUniswapSwap(mk(OTHER), WALLET, fee)).toThrow(/fee recipient/)
    })
  })
})
