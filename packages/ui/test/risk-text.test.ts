import { afterEach, describe, expect, it } from 'vitest';
import type { Risk } from '../src/api.js';
import { setLocale } from '../src/i18n.js';
import { evidenceDetail, riskDescription, riskTitle } from '../src/risk-text.js';

const risk: Risk = {
  id: 'contract.changed-signature#1',
  rule: 'contract.changed-signature',
  severity: 'high',
  title: 'Signature changed: price',
  description: 'The public contract of `price` (function) in src/price.ts changed. 2 file(s) import this module.',
  files: ['src/price.ts'],
  evidence: [{ kind: 'dependency', file: 'src/cart.ts', detail: 'src/cart.ts imports src/price.ts' }],
  params: { symbol: 'price', kind: 'function', file: 'src/price.ts', count: 2 },
};

afterEach(() => setLocale('en'));

describe('risk text', () => {
  it('uses the engine wording in English', () => {
    setLocale('en');
    expect(riskTitle(risk)).toBe(risk.title);
    expect(riskDescription(risk)).toBe(risk.description);
    expect(evidenceDetail(risk.evidence[0]!)).toBe('src/cart.ts imports src/price.ts');
  });

  it('words the risk in the chosen language', () => {
    setLocale('pt');
    expect(riskTitle(risk)).toBe('Assinatura alterada: price');
    expect(riskDescription(risk)).toBe('O contrato público de `price` (function) em src/price.ts mudou. 2 arquivos importam este módulo.');
    expect(evidenceDetail(risk.evidence[0]!)).toBe('src/cart.ts importa src/price.ts');
    setLocale('es');
    expect(riskTitle(risk)).toBe('Firma cambiada: price');
  });

  it('falls back to the engine wording for reports without parameters', () => {
    setLocale('pt');
    const { params: _, ...old } = risk;
    expect(riskTitle(old)).toBe(risk.title);
  });
});
