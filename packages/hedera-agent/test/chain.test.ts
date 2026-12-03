import { describe, expect, it } from 'vitest'
import { entityToAddress, hbarToTinybar, tinybarToHbar, tinybarToWeibar, weibarToTinybar } from '../src/chain.js'

describe('HBAR amounts: tinybar (EVM, 8 decimals) vs weibar (relay, 18)', () => {
  it('converts both ways without loss', () => {
    expect(hbarToTinybar('1')).toBe(100_000_000n)
    expect(hbarToTinybar('0.00000001')).toBe(1n)
    expect(hbarToTinybar(2.5)).toBe(250_000_000n)
    expect(tinybarToWeibar(1n)).toBe(10n ** 10n)
    expect(weibarToTinybar(10n ** 18n)).toBe(10n ** 8n)
    expect(tinybarToHbar(250_000_001n)).toBe('2.50000001')
    expect(tinybarToHbar(100_000_000n)).toBe('1')
  })
  it('refuses amounts the relay would refuse', () => {
    expect(() => hbarToTinybar('0.000000001')).toThrow()
    expect(() => weibarToTinybar(10n ** 10n + 1n)).toThrow(/whole number of tinybars/)
  })
  it('maps entity ids to long-zero addresses', () => {
    expect(entityToAddress(19264)).toBe('0x0000000000000000000000000000000000004b40')
  })
})
