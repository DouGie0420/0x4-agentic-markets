/**
 * Reads a Uniswap swap transaction from its calldata, not from the API's
 * JSON. Universal Router 2.1.2 layouts (2.1.1 and 2.1.2 share one ABI).
 * Two shapes reach us:
 *
 *   1. ERC-20 in, through the swap proxy:
 *      Proxy.execute(router, token, amount, commands, inputs, deadline)
 *      The proxy pulls exactly `amount` of `token` from the wallet (the exact
 *      approval) into the router and calls router.execute(commands, inputs, deadline).
 *   2. Native ETH in, straight to the router (no approval needed):
 *      UniversalRouter.execute(commands, inputs, deadline) with msg.value.
 *
 * Only the commands a plain exact-input swap needs are accepted. Anything
 * else (transfers to a third party, Permit2 commands, position management,
 * allow-revert flags, exact-output swaps, the signed-route entry point)
 * makes the transaction unreadable to us, and the caller refuses it.
 *
 * Every command input and v4 action param must be the canonical ABI
 * encoding of what we decoded, so the router reads the same values we do.
 *
 * The result says, per output token, how much the chain guarantees will
 * reach the wallet. Only amounts the router itself enforces count:
 *   - a v2/v3 leg paying the wallet directly: its amountOutMin;
 *   - SWEEP to the wallet: its amountMin (the router's whole balance goes);
 *   - UNWRAP_WETH to the wallet: its amountMin;
 *   - a v4 TAKE to the wallet: the fixed amount, or for a full-credit take
 *     (TAKE with amount 0, TAKE_ALL) a lower bound on the plan's open credit,
 *     tracked per currency in action order.
 * A v4 plan whose swap output is not closed by a full-credit take cannot be
 * proven and is refused. That number, not the quote's `minimumAmount`, is
 * what the guard compares with the owner's slippage cap.
 *
 * Sources: github.com/Uniswap/universal-router tag 2.1.2 (Dispatcher.sol,
 * Payments.sol, SwapProxy.sol) and the v4-periphery commit it pins
 * (545a5d2: V4Router.sol, IV4Router.sol, DeltaResolver.sol, ActionConstants.sol).
 */
import { decodeAbiParameters, decodeFunctionData, encodeAbiParameters, encodeFunctionData, getAddress, parseAbi, parseAbiParameters, type Address, type Hex } from 'viem'
import { NATIVE } from './addresses.js'

export const PROXY_ABI = parseAbi(['function execute(address router, address token, uint256 amount, bytes commands, bytes[] inputs, uint256 deadline)'])
export const ROUTER_ABI = parseAbi(['function execute(bytes commands, bytes[] inputs, uint256 deadline) payable'])

/** Universal Router 2.1.2 command bytes (contracts/libraries/Commands.sol). */
export const CMD = {
  V3_SWAP_EXACT_IN: 0x00,
  SWEEP: 0x04,
  PAY_PORTION: 0x06,
  PAY_PORTION_FULL_PRECISION: 0x07,
  V2_SWAP_EXACT_IN: 0x08,
  WRAP_ETH: 0x0b,
  UNWRAP_WETH: 0x0c,
  V4_SWAP: 0x10,
} as const

/** v4-periphery Actions used by an exact-input swap. */
export const V4 = {
  SWAP_EXACT_IN_SINGLE: 0x06,
  SWAP_EXACT_IN: 0x07,
  SETTLE: 0x0b,
  SETTLE_ALL: 0x0c,
  TAKE: 0x0e,
  TAKE_ALL: 0x0f,
  TAKE_PORTION: 0x10,
} as const

/** Router recipient placeholders (ActionConstants). */
export const MSG_SENDER = '0x0000000000000000000000000000000000000001'
export const ADDRESS_THIS = '0x0000000000000000000000000000000000000002'
/** amountIn meaning "the router's whole balance" (ActionConstants.CONTRACT_BALANCE). */
const CONTRACT_BALANCE = 1n << 255n
/** v4 amount meaning "the whole open delta" (ActionConstants.OPEN_DELTA). */
const OPEN_DELTA = 0n
/** PAY_PORTION_FULL_PRECISION: 1e18 is 100%; one bip is 1e14. */
const ONE_BIP_FULL = 10n ** 14n

// 2.1.x: v2/v3 swaps carry a trailing uint256[] minHopPriceX36.
const V3_IN = parseAbiParameters('address recipient, uint256 amountIn, uint256 amountOutMin, bytes path, bool payerIsUser, uint256[] minHopPriceX36')
const V2_IN = parseAbiParameters('address recipient, uint256 amountIn, uint256 amountOutMin, address[] path, bool payerIsUser, uint256[] minHopPriceX36')
const RECIPIENT_AMOUNT = parseAbiParameters('address recipient, uint256 amount')
const TOKEN_RECIPIENT_AMOUNT = parseAbiParameters('address token, address recipient, uint256 amount')
const V4_PLAN = parseAbiParameters('bytes actions, bytes[] params')
// 2.1.x: v4 swaps carry minHopPriceX36 (IV4Router.ExactInputParams / ExactInputSingleParams).
const V4_EXACT_IN = parseAbiParameters(
  '(address currencyIn, (address intermediateCurrency, uint24 fee, int24 tickSpacing, address hooks, bytes hookData)[] path, uint256[] minHopPriceX36, uint128 amountIn, uint128 amountOutMinimum)',
)
const V4_EXACT_IN_SINGLE = parseAbiParameters(
  '((address currency0, address currency1, uint24 fee, int24 tickSpacing, address hooks) poolKey, bool zeroForOne, uint128 amountIn, uint128 amountOutMinimum, uint256 minHopPriceX36, bytes hookData)',
)
const V4_SETTLE = parseAbiParameters('address currency, uint256 amount, bool payerIsUser')
const V4_CURRENCY_AMOUNT = parseAbiParameters('address currency, uint256 amount')
const V4_TAKE = parseAbiParameters('address currency, address recipient, uint256 amount')

export class DecodeError extends Error {}

export interface SwapLeg {
  pool: 'v2' | 'v3' | 'v4'
  tokenIn: Address
  tokenOut: Address
  /** 0 when the leg spends the router's whole balance or the open v4 delta. */
  amountIn: bigint
  minOut: bigint
  /** Fee tiers along the path, in hundredths of a bip (v3/v4). */
  fees: number[]
}

export interface DecodedUniswapSwap {
  /** Proxy (ERC-20 in) or router (native in). */
  via: 'proxy' | 'router'
  /** The address the transaction calls. */
  to: Address
  router: Address
  /** What the wallet sells: the token the proxy pulls, or NATIVE. */
  sellToken: Address
  sellAmount: bigint
  deadline: bigint
  commands: number[]
  legs: SwapLeg[]
  /** Per output token (lower-case address, NATIVE for ETH): what the chain guarantees reaches `wallet`. */
  guaranteed: Record<string, bigint>
  /** The integrator fee the transaction pays (PAY_PORTION, PAY_PORTION_FULL_PRECISION, v4 TAKE_PORTION), in bips; 0 when none. */
  feeBips: number
}

export interface DecodeOptions {
  /** The only fee a swap may pay: to this recipient, at most this many bips. Without it, any fee is refused. */
  fee?: { recipient: Address; maxBips: number }
}

const lc = (a: string) => a.toLowerCase()

/** decodeAbiParameters, then insist the input is exactly the canonical encoding of the result. */
function strictDecode<P extends readonly unknown[]>(params: P, data: Hex, what: string): any {
  let values: readonly unknown[]
  try {
    values = decodeAbiParameters(params as any, data)
  } catch {
    throw new DecodeError(`The ${what} input cannot be read`)
  }
  let again: Hex
  try {
    again = encodeAbiParameters(params as any, values as any)
  } catch {
    throw new DecodeError(`The ${what} input is out of range`)
  }
  if (lc(again) !== lc(data)) throw new DecodeError(`The ${what} input is not canonically encoded`)
  return values
}

/**
 * The API appends a short tag after the ABI payload of every /swap call
 * (observed 2026-12-04 on routers 2.0 and 2.1.2: 22 bytes starting with
 * ASCII "unix"). Solidity ignores calldata past the ABI payload, and the
 * proxy re-encodes its call to the router, so the tag cannot change what
 * runs. Only that shape is let through: under one ABI word, "unix" first.
 */
const TAG_MAGIC = '756e6978'
function checkCall(canonical: Hex, data: Hex, what: string) {
  const a = lc(data)
  const e = lc(canonical)
  if (a === e) return
  const tail = a.slice(e.length)
  if (a.startsWith(e) && tail.length % 2 === 0 && tail.length / 2 < 32 && tail.startsWith(TAG_MAGIC)) return
  throw new DecodeError(`The ${what} call is not canonically encoded`)
}

/** v3 path: token (20) | fee (3) | token (20) | ... */
function v3Path(path: Hex): { tokens: Address[]; fees: number[] } {
  const hex = path.slice(2)
  if (hex.length < 86 || (hex.length - 40) % 46 !== 0) throw new DecodeError('A v3 path has an unexpected length')
  const tokens: Address[] = [getAddress(`0x${hex.slice(0, 40)}`)]
  const fees: number[] = []
  for (let i = 40; i < hex.length; i += 46) {
    fees.push(parseInt(hex.slice(i, i + 6), 16))
    tokens.push(getAddress(`0x${hex.slice(i + 6, i + 46)}`))
  }
  return { tokens, fees }
}

const bytesOf = (h: Hex) => Array.from({ length: (h.length - 2) / 2 }, (_, i) => parseInt(h.slice(2 + i * 2, 4 + i * 2), 16))

interface Ctx {
  via: 'proxy' | 'router'
  wallet: Address
  opts: DecodeOptions
  legs: SwapLeg[]
  guaranteed: Record<string, bigint>
  /** Fee portions summed, with 1e18 = 100%. */
  feePortion: bigint
}

/** MSG_SENDER means "whoever called the router": the wallet only on a direct call. */
const paysWallet = (c: Ctx, r: string) => lc(r) === lc(c.wallet) || (c.via === 'router' && lc(r) === MSG_SENDER)
const credit = (c: Ctx, token: string, amount: bigint) => {
  if (amount > 0n) c.guaranteed[lc(token)] = (c.guaranteed[lc(token)] ?? 0n) + amount
}

function payFee(c: Ctx, recipient: string, portion1e18: bigint) {
  const fee = c.opts.fee
  if (!fee || lc(recipient) !== lc(fee.recipient)) throw new DecodeError(`A fee would be paid to ${recipient}, which is not the wallet's fee recipient`)
  c.feePortion += portion1e18
  if (c.feePortion > BigInt(Math.floor(fee.maxBips)) * ONE_BIP_FULL) {
    throw new DecodeError(`The fee is ${Number(c.feePortion) / 1e14} bips, above the ${fee.maxBips} allowed`)
  }
}

/**
 * Decodes `tx` for a swap sent by `wallet`. Throws DecodeError when the
 * transaction is anything but a plain exact-input swap paying `wallet`.
 */
export function decodeUniswapSwap(tx: { to: Address; data: Hex; value: bigint }, wallet: Address, opts: DecodeOptions = {}): DecodedUniswapSwap {
  let via: 'proxy' | 'router'
  let router: Address
  let sellToken: Address
  let sellAmount: bigint
  let commandsHex: Hex
  let inputs: readonly Hex[]
  let deadline: bigint
  const selector = tx.data.slice(0, 10).toLowerCase()
  try {
    if (selector === '0x2894adf9') {
      const d = decodeFunctionData({ abi: PROXY_ABI, data: tx.data })
      checkCall(encodeFunctionData({ abi: PROXY_ABI, functionName: 'execute', args: d.args }), tx.data, 'proxy')
      ;[router, sellToken, sellAmount, commandsHex, inputs, deadline] = [getAddress(d.args[0]), getAddress(d.args[1]), d.args[2], d.args[3], d.args[4], d.args[5]]
      via = 'proxy'
      if (tx.value !== 0n) throw new DecodeError('A proxy swap must not send ETH')
    } else if (selector === '0x3593564c') {
      const d = decodeFunctionData({ abi: ROUTER_ABI, data: tx.data })
      checkCall(encodeFunctionData({ abi: ROUTER_ABI, functionName: 'execute', args: d.args }), tx.data, 'router')
      ;[commandsHex, inputs, deadline] = [d.args[0], d.args[1], d.args[2]]
      via = 'router'
      router = getAddress(tx.to)
      sellToken = NATIVE
      sellAmount = tx.value
      if (tx.value === 0n) throw new DecodeError('A direct router call is only used to sell ETH, and sends none')
    } else {
      throw new DecodeError(`Unknown function ${selector}`)
    }
  } catch (err) {
    if (err instanceof DecodeError) throw err
    throw new DecodeError('The swap call cannot be read')
  }

  const commands = bytesOf(commandsHex)
  if (commands.length !== inputs.length) throw new DecodeError('Commands and inputs do not match')

  const c: Ctx = { via, wallet, opts, legs: [], guaranteed: {}, feePortion: 0n }
  const recipientOk = (r: string) => {
    if (!paysWallet(c, r) && lc(r) !== ADDRESS_THIS) throw new DecodeError(`The swap would pay ${r}, not the wallet`)
  }
  // With payerIsUser the router pulls from the caller through Permit2; a plain swap never does.
  const routerPays = (payerIsUser: boolean) => {
    if (payerIsUser) throw new DecodeError('A swap leg would pull tokens from the wallet through Permit2')
  }

  commands.forEach((cmd, i) => {
    const input = inputs[i]!
    switch (cmd) {
      case CMD.V3_SWAP_EXACT_IN: {
        const [recipient, amountIn, minOut, path, payerIsUser] = strictDecode(V3_IN, input, 'v3 swap')
        recipientOk(recipient)
        routerPays(payerIsUser)
        const p = v3Path(path)
        const tokenOut = p.tokens[p.tokens.length - 1]!
        c.legs.push({ pool: 'v3', tokenIn: p.tokens[0]!, tokenOut, amountIn: amountIn === CONTRACT_BALANCE ? 0n : amountIn, minOut, fees: p.fees })
        if (paysWallet(c, recipient)) credit(c, tokenOut, minOut)
        break
      }
      case CMD.V2_SWAP_EXACT_IN: {
        const [recipient, amountIn, minOut, path, payerIsUser] = strictDecode(V2_IN, input, 'v2 swap')
        recipientOk(recipient)
        routerPays(payerIsUser)
        if (path.length < 2) throw new DecodeError('A v2 path needs two tokens')
        const tokenOut = getAddress(path[path.length - 1]!)
        c.legs.push({ pool: 'v2', tokenIn: getAddress(path[0]!), tokenOut, amountIn: amountIn === CONTRACT_BALANCE ? 0n : amountIn, minOut, fees: [3000] })
        if (paysWallet(c, recipient)) credit(c, tokenOut, minOut)
        break
      }
      case CMD.V4_SWAP:
        decodeV4(input, c)
        break
      case CMD.WRAP_ETH: {
        const [recipient] = strictDecode(RECIPIENT_AMOUNT, input, 'wrap')
        if (lc(recipient) !== ADDRESS_THIS) throw new DecodeError('Wrapped ETH must stay in the router for the swap')
        break
      }
      case CMD.UNWRAP_WETH: {
        const [recipient, amountMin] = strictDecode(RECIPIENT_AMOUNT, input, 'unwrap')
        if (paysWallet(c, recipient)) credit(c, NATIVE, amountMin)
        else if (lc(recipient) !== ADDRESS_THIS) throw new DecodeError(`Unwrapped ETH would go to ${recipient}, not the wallet`)
        break
      }
      case CMD.PAY_PORTION: {
        // The integrator fee: a share of what the router holds, to our own fee wallet only.
        const [, recipient, bips] = strictDecode(TOKEN_RECIPIENT_AMOUNT, input, 'fee')
        payFee(c, recipient, bips * ONE_BIP_FULL)
        break
      }
      case CMD.PAY_PORTION_FULL_PRECISION: {
        // Same, with 1e18 = 100% (what the API sends for integratorFees on 2.1.2).
        const [, recipient, portion] = strictDecode(TOKEN_RECIPIENT_AMOUNT, input, 'fee')
        payFee(c, recipient, portion)
        break
      }
      case CMD.SWEEP: {
        const [token, recipient, amountMin] = strictDecode(TOKEN_RECIPIENT_AMOUNT, input, 'sweep')
        if (!paysWallet(c, recipient)) throw new DecodeError(`A sweep would pay ${recipient}, not the wallet`)
        credit(c, token, amountMin)
        break
      }
      default:
        throw new DecodeError(`Command 0x${cmd.toString(16).padStart(2, '0')} is not part of a plain swap`)
    }
  })
  if (c.legs.length === 0) throw new DecodeError('The transaction swaps nothing')
  return { via, to: getAddress(tx.to), router, sellToken, sellAmount, deadline, commands, legs: c.legs, guaranteed: c.guaranteed, feeBips: Number(c.feePortion) / 1e14 }
}

/**
 * A v4 action plan, accounted per currency in action order.
 *
 * `low[x]` is a lower bound on the router's open credit in currency x on the
 * PoolManager (negative: it may be in debt). Swaps add their output minimum
 * and spend their input; a fixed TAKE removes exactly its amount; a
 * full-credit take (TAKE with amount 0, TAKE_ALL) or an open-delta swap input
 * empties it. `open[x]` is set while swap output in x has not been closed by
 * a full-credit operation: whatever such output a plan leaves to fixed TAKEs
 * cannot be proven to reach the wallet, so the plan is refused.
 */
function decodeV4(input: Hex, c: Ctx) {
  const [actionsHex, params] = strictDecode(V4_PLAN, input, 'v4 plan') as [Hex, Hex[]]
  const actions = bytesOf(actionsHex)
  if (actions.length !== params.length) throw new DecodeError('v4 actions and params do not match')
  const low: Record<string, bigint> = {}
  const open: Record<string, boolean> = {}
  const get = (x: string) => low[lc(x)] ?? 0n
  const floor0 = (v: bigint) => (v > 0n ? v : 0n)
  const spend = (x: string, amountIn: bigint) => {
    if (amountIn === OPEN_DELTA) {
      low[lc(x)] = 0n
      open[lc(x)] = false
    } else {
      low[lc(x)] = get(x) - amountIn
    }
  }
  const produce = (x: string, min: bigint) => {
    low[lc(x)] = get(x) + min
    open[lc(x)] = true
  }
  const isNativeCurrency = (x: string) => lc(x) === NATIVE

  actions.forEach((action, i) => {
    const p = params[i]!
    switch (action) {
      case V4.SWAP_EXACT_IN: {
        const [s] = strictDecode(V4_EXACT_IN, p, 'v4 swap')
        if (s.path.length === 0) throw new DecodeError('An empty v4 path')
        const tokenOut = getAddress(s.path[s.path.length - 1]!.intermediateCurrency)
        c.legs.push({ pool: 'v4', tokenIn: getAddress(s.currencyIn), tokenOut, amountIn: s.amountIn, minOut: s.amountOutMinimum, fees: s.path.map((k: { fee: number }) => k.fee) })
        spend(s.currencyIn, s.amountIn)
        produce(tokenOut, s.amountOutMinimum)
        break
      }
      case V4.SWAP_EXACT_IN_SINGLE: {
        const [s] = strictDecode(V4_EXACT_IN_SINGLE, p, 'v4 swap')
        const [tin, tout] = s.zeroForOne ? [s.poolKey.currency0, s.poolKey.currency1] : [s.poolKey.currency1, s.poolKey.currency0]
        c.legs.push({ pool: 'v4', tokenIn: getAddress(tin), tokenOut: getAddress(tout), amountIn: s.amountIn, minOut: s.amountOutMinimum, fees: [s.poolKey.fee] })
        spend(tin, s.amountIn)
        produce(tout, s.amountOutMinimum)
        break
      }
      case V4.SETTLE: {
        // Paying the PoolManager only raises credit, so the lower bounds stand.
        const [currency, , payerIsUser] = strictDecode(V4_SETTLE, p, 'v4 settle')
        // Native settles from the router's own ETH; an ERC-20 settle by the user pulls through Permit2.
        if (payerIsUser && !isNativeCurrency(currency)) throw new DecodeError('A v4 settle would pull tokens from the wallet through Permit2')
        break
      }
      case V4.SETTLE_ALL: {
        // Always paid by the router's caller: only native (from the router's ETH) is a plain swap.
        const [currency] = strictDecode(V4_CURRENCY_AMOUNT, p, 'v4 settle')
        if (!isNativeCurrency(currency)) throw new DecodeError('A v4 SETTLE_ALL would pull tokens from the wallet through Permit2')
        break
      }
      case V4.TAKE: {
        const [currency, recipient, amount] = strictDecode(V4_TAKE, p, 'v4 take')
        const toWallet = paysWallet(c, recipient)
        if (!toWallet && lc(recipient) !== ADDRESS_THIS) throw new DecodeError(`A v4 take would pay ${recipient}, not the wallet`)
        if (amount === OPEN_DELTA) {
          // The whole credit, at least the lower bound.
          if (toWallet) credit(c, currency, floor0(get(currency)))
          low[lc(currency)] = 0n
          open[lc(currency)] = false
        } else {
          // Exactly `amount` (the transaction reverts otherwise).
          if (toWallet) credit(c, currency, amount)
          low[lc(currency)] = get(currency) - amount
        }
        break
      }
      case V4.TAKE_ALL: {
        // Pays the router's caller: the wallet on a direct call, the proxy otherwise.
        const [currency, minAmount] = strictDecode(V4_CURRENCY_AMOUNT, p, 'v4 take')
        if (!paysWallet(c, MSG_SENDER)) throw new DecodeError('TAKE_ALL through the proxy would pay the proxy')
        const bound = floor0(get(currency))
        credit(c, currency, minAmount > bound ? minAmount : bound)
        low[lc(currency)] = 0n
        open[lc(currency)] = false
        break
      }
      case V4.TAKE_PORTION: {
        // A share of the open credit: only as the wallet's own fee.
        const [currency, recipient, bips] = strictDecode(V4_TAKE, p, 'v4 fee')
        payFee(c, recipient, bips * ONE_BIP_FULL)
        if (bips > 10_000n) throw new DecodeError('A v4 portion above 100%')
        // credit - floor(credit * bips / 10000) grows with credit, so the bound carries through.
        const l = floor0(get(currency))
        low[lc(currency)] = l - (l * bips) / 10_000n
        break
      }
      default:
        throw new DecodeError(`v4 action 0x${action.toString(16).padStart(2, '0')} is not part of a plain swap`)
    }
  })
  for (const [currency, isOpen] of Object.entries(open)) {
    if (isOpen) throw new DecodeError(`The v4 plan leaves output in ${currency} to fixed takes; what reaches the wallet cannot be proven`)
  }
}
