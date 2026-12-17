import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shipmentChatMessage } from './shipmentChatMessage.js';

test('memo lists the parcels received without invoice after the invoices', () => {
  const text = shipmentChatMessage(
    '2026-12-17',
    [{ id: 'a', ref: 'F-1', supplier: 'DELL', amazon_order_ref: null }],
    [
      { tracking_number: '1Z1', invoice_ids: ['a'] },
      { tracking_number: 'TBA9', supplier: 'AMAZON', invoice_ids: [] },
      { tracking_number: null, supplier: null, invoice_ids: [] },
    ]
  );
  assert.equal(
    text,
    'Pour mémo, ci-après nos colis facturés NextHope ce 17/12/2026\n' +
      '• DELL - 1Z1 - F-1\n' +
      '\nCi-après les colis sans facture :\n' +
      '• AMAZON - TBA9\n' +
      '• n° inconnu'
  );
});

test('memo without parcel lacking invoice has no such section', () => {
  const text = shipmentChatMessage('2026-12-17', [{ id: 'a', ref: 'F-1', supplier: 'DELL', amazon_order_ref: null }], [
    { tracking_number: '1Z1', invoice_ids: ['a'] },
  ]);
  assert.ok(!text.includes('sans facture'));
});
