/**
 * Reads a Uniswap swap transaction from its calldata, not from the API's
 * JSON. Two shapes reach us (Universal Router 2.0 layouts):
 *
 *   1. ERC-20 in, through the swap proxy:
 *      Proxy.execute(router, token, amount, commands, inputs, deadline)
 *      The proxy pulls exactly `amount` of `token` from the wallet (the exact
 *      approval) and calls router.execute(commands, inputs, deadline).
 *   2. Native ETH in, straight to the router (no approval needed):
 *      UniversalRouter.execute(commands, inputs, deadline) with msg.value.
 *
 * Only the commands a plain exact-input swap needs are accepted. Anything
 * else (transfers to a third party, Permit2 commands, position management,
 * allow-revert flags) makes the transaction unreadable to us, and the
 * caller refuses it.
 *
 * The result says, per output token, how much the chain guarantees will
 * reach the wallet: the sum of the minimums of the legs that pay the
 * wallet. That number, not the quote's `minimumAmount`, is what the guard
 * compares with the owner's slippage cap.
 */
import { decodeAbiParameters, decodeFunctionData, getAddress, parseAbi, parseAbiParameters, type Address, type Hex } from 'viem'
import { NATIVE } from './addresses.js'

export const PROXY_ABI = parseAbi(['function execute(address router, address token, uint256 amount, bytes commands, bytes[] inputs, uint256 deadline) payable'])
export const ROUTER_ABI = parseAbi(['function execute(bytes commands, bytes[] inputs, uint256 deadline) payable'])

/** Universal Router command bytes (developers.uniswap.org/docs/protocols/universal-router/concepts/commands). */
export const CMD = {
  V3_SWAP_EXACT_IN: 0x00,
  SWEEP: 0x04,
  PAY_PORTION: 0x06,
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
} as const

/** Router recipient placeholders (ActionConstants). */
export const MSG_SENDER = '0x0000000000000000000000000000000000000001'
export const ADDRESS_THIS = '0x0000000000000000000000000000000000000002'
/** amountIn meaning "the router's whole balance" (ActionConstants.CONTRACT_BALANCE). */
const CONTRACT_BALANCE = 1n << 255n

const V3_IN = parseAbiParameters('address recipient, uint256 amountIn, uint256 amountOutMin, bytes path, bool payerIsUser')
const V2_IN = parseAbiParameters('address recipient, uint256 amountIn, uint256 amountOutMin, address[] path, bool payerIsUser')
const RECIPIENT_MIN = parseAbiParameters('address recipient, uint256 amountMin')
const SWEEP_P = parseAbiParameters('address token, address recipient, uint256 amountMin')
const V4_PLAN = parseAbiParameters('bytes actions, bytes[] params')
const V4_EXACT_IN = parseAbiParameters(
  '(address currencyIn, (address intermediateCurrency, uint24 fee, int24 tickSpacing, address hooks, bytes hookData)[] path, uint128 amountIn, uint128 amountOutMinimum)',
)
const V4_EXACT_IN_SINGLE = parseAbiParameters(
  '((address currency0, address currency1, uint24 fee, int24 tickSpacing, address hooks) poolKey, bool zeroForOne, uint128 amountIn, uint128 amountOutMinimum, bytes hookData)',
)
const V4_SETTLE = parseAbiParameters('address currency, uint256 amount, bool payerIsUser')
const V4_SETTLE_ALL = parseAbiParameters('address currency, uint256 maxAmount')
const V4_TAKE = parseAbiParameters('address currency, address recipient, uint256 amount')
const V4_TAKE_ALL = parseAbiParameters('address currency, uint256 minAmount')

export class DecodeError extends Error {}

export interface SwapLeg {
  pool: 'v2' | 'v3' | 'v4'
  tokenIn: Address
  tokenOut: Address
  /** 0 when the leg spends the router's whole balance. */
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
  /** The integrator fee the transaction pays (PAY_PORTION), in bips of the output; 0 when none. */
  feeBips: number
}

export interface DecodeOptions {
  /** The only fee a swap may pay: to this recipient, at most this many bips. Without it, any fee is refused. */
  fee?: { recipient: Address; maxBips: number }
}

const lc = (a: string) => a.toLowerCase()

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
  if (selector === '0x2894adf9') {
    const d = decodeFunctionData({ abi: PROXY_ABI, data: tx.data })
    ;[router, sellToken, sellAmount, commandsHex, inputs, deadline] = [getAddress(d.args[0]), getAddress(d.args[1]), d.args[2], d.args[3], d.args[4], d.args[5]]
    via = 'proxy'
    if (tx.value !== 0n) throw new DecodeError('A proxy swap must not send ETH')
  } else if (selector === '0x3593564c') {
    const d = decodeFunctionData({ abi: ROUTER_ABI, data: tx.data })
    ;[commandsHex, inputs, deadline] = [d.args[0], d.args[1], d.args[2]]
    via = 'router'
    router = getAddress(tx.to)
    sellToken = NATIVE
    sellAmount = tx.value
    if (tx.value === 0n) throw new DecodeError('A direct router call is only used to sell ETH, and sends none')
  } else {
    throw new DecodeError(`Unknown function ${selector}`)
  }

  const commands = Array.from({ length: (commandsHex.length - 2) / 2 }, (_, i) => parseInt(commandsHex.slice(2 + i * 2, 4 + i * 2), 16))
  if (commands.length !== inputs.length) throw new DecodeError('Commands and inputs do not match')

  // MSG_SENDER means "whoever called the router": the wallet only on a direct call.
  const paysWallet = (r: string) => lc(r) === lc(wallet) || (via === 'router' && lc(r) === MSG_SENDER)
  const legs: SwapLeg[] = []
  const guaranteed: Record<string, bigint> = {}
  let feeBips = 0
  const add = (token: string, amount: bigint) => {
    guaranteed[lc(token)] = (guaranteed[lc(token)] ?? 0n) + amount
  }
  const recipientOk = (r: string) => {
    if (!paysWallet(r) && lc(r) !== ADDRESS_THIS) throw new DecodeError(`The swap would pay ${r}, not the wallet`)
  }

  commands.forEach((cmd, i) => {
    const input = inputs[i]!
    switch (cmd) {
      case CMD.V3_SWAP_EXACT_IN: {
        const [recipient, amountIn, minOut, path] = decodeAbiParameters(V3_IN, input)
        recipientOk(recipient)
        const p = v3Path(path)
        const tokenOut = p.tokens[p.tokens.length - 1]!
        legs.push({ pool: 'v3', tokenIn: p.tokens[0]!, tokenOut, amountIn: amountIn === CONTRACT_BALANCE ? 0n : amountIn, minOut, fees: p.fees })
        if (paysWallet(recipient)) add(tokenOut, minOut)
        break
      }
      case CMD.V2_SWAP_EXACT_IN: {
        const [recipient, amountIn, minOut, path] = decodeAbiParameters(V2_IN, input)
        recipientOk(recipient)
        if (path.length < 2) throw new DecodeError('A v2 path needs two tokens')
        const tokenOut = getAddress(path[path.length - 1]!)
        legs.push({ pool: 'v2', tokenIn: getAddress(path[0]!), tokenOut, amountIn: amountIn === CONTRACT_BALANCE ? 0n : amountIn, minOut, fees: [3000] })
        if (paysWallet(recipient)) add(tokenOut, minOut)
        break
      }
      case CMD.V4_SWAP:
        decodeV4(input, paysWallet, recipientOk, legs, add)
        break
      case CMD.WRAP_ETH: {
        const [recipient] = decodeAbiParameters(RECIPIENT_MIN, input)
        if (lc(recipient) !== ADDRESS_THIS) throw new DecodeError('Wrapped ETH must stay in the router for the swap')
        break
      }
      case CMD.UNWRAP_WETH: {
        const [recipient, amountMin] = decodeAbiParameters(RECIPIENT_MIN, input)
        if (!paysWallet(recipient)) throw new DecodeError(`Unwrapped ETH would go to ${recipient}, not the wallet`)
        add(NATIVE, amountMin)
        break
      }
      case CMD.PAY_PORTION: {
        // The integrator fee: a share of what the router holds, to our own fee wallet only.
        const [, recipient, bips] = decodeAbiParameters(SWEEP_P, input)
        const fee = opts.fee
        if (!fee || lc(recipient) !== lc(fee.recipient)) throw new DecodeError(`A fee would be paid to ${recipient}, which is not the wallet's fee recipient`)
        feeBips += Number(bips)
        if (feeBips > fee.maxBips) throw new DecodeError(`The fee is ${feeBips} bips, above the ${fee.maxBips} allowed`)
        break
      }
      case CMD.SWEEP: {
        const [token, recipient, amountMin] = decodeAbiParameters(SWEEP_P, input)
        if (!paysWallet(recipient)) throw new DecodeError(`A sweep would pay ${recipient}, not the wallet`)
        add(token, amountMin)
        break
      }
      default:
        throw new DecodeError(`Command 0x${cmd.toString(16).padStart(2, '0')} is not part of a plain swap`)
    }
  })
  if (legs.length === 0) throw new DecodeError('The transaction swaps nothing')
  return { via, to: getAddress(tx.to), router, sellToken, sellAmount, deadline, commands, legs, guaranteed, feeBips }
}

function decodeV4(
  input: Hex,
  paysWallet: (r: string) => boolean,
  recipientOk: (r: string) => void,
  legs: SwapLeg[],
  add: (token: string, amount: bigint) => void,
) {
  const [actionsHex, params] = decodeAbiParameters(V4_PLAN, input)
  const actions = Array.from({ length: (actionsHex.length - 2) / 2 }, (_, i) => parseInt(actionsHex.slice(2 + i * 2, 4 + i * 2), 16))
  if (actions.length !== params.length) throw new DecodeError('v4 actions and params do not match')
  // Minimum output per currency across this plan's swaps; a TAKE to the wallet makes it guaranteed.
  const owed: Record<string, bigint> = {}
  actions.forEach((action, i) => {
    const p = params[i]!
    switch (action) {
      case V4.SWAP_EXACT_IN: {
        const [s] = decodeAbiParameters(V4_EXACT_IN, p)
        if (s.path.length === 0) throw new DecodeError('An empty v4 path')
        const tokenOut = getAddress(s.path[s.path.length - 1]!.intermediateCurrency)
        legs.push({ pool: 'v4', tokenIn: getAddress(s.currencyIn), tokenOut, amountIn: s.amountIn, minOut: s.amountOutMinimum, fees: s.path.map((k) => k.fee) })
        owed[lc(tokenOut)] = (owed[lc(tokenOut)] ?? 0n) + s.amountOutMinimum
        break
      }
      case V4.SWAP_EXACT_IN_SINGLE: {
        const [s] = decodeAbiParameters(V4_EXACT_IN_SINGLE, p)
        const [tin, tout] = s.zeroForOne ? [s.poolKey.currency0, s.poolKey.currency1] : [s.poolKey.currency1, s.poolKey.currency0]
        legs.push({ pool: 'v4', tokenIn: getAddress(tin), tokenOut: getAddress(tout), amountIn: s.amountIn, minOut: s.amountOutMinimum, fees: [s.poolKey.fee] })
        owed[lc(tout)] = (owed[lc(tout)] ?? 0n) + s.amountOutMinimum
        break
      }
      case V4.SETTLE:
        decodeAbiParameters(V4_SETTLE, p)
        break
      case V4.SETTLE_ALL:
        decodeAbiParameters(V4_SETTLE_ALL, p)
        break
      case V4.TAKE: {
        const [currency, recipient] = decodeAbiParameters(V4_TAKE, p)
        recipientOk(recipient)
        if (paysWallet(recipient)) {
          add(currency, owed[lc(currency)] ?? 0n)
          owed[lc(currency)] = 0n
        }
        break
      }
      case V4.TAKE_ALL: {
        // Pays the router's caller: the wallet on a direct call, the proxy otherwise.
        const [currency, minAmount] = decodeAbiParameters(V4_TAKE_ALL, p)
        if (!paysWallet(MSG_SENDER)) throw new DecodeError('TAKE_ALL through the proxy would pay the proxy')
        const swapMin = owed[lc(currency)] ?? 0n
        add(currency, minAmount > swapMin ? minAmount : swapMin)
        owed[lc(currency)] = 0n
        break
      }
      default:
        throw new DecodeError(`v4 action 0x${action.toString(16).padStart(2, '0')} is not part of a plain swap`)
    }
  })
}
