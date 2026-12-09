// Shared by the server, workbench and saved-receipt readers. No input rows or oracle values.
export const holdingsContextIds=Object.freeze(['holdings-t1','cash-change','duplicate-position','equal-value-positions','cash-only-client']);
export const stockCashContextIds=Object.freeze(['stock-cash-t1','stock-cash-cash-change','stock-cash-duplicate-position',
  'stock-cash-equal-value-positions','stock-cash-cash-only-client']);
export const holdingsValidationContractId='securities-assets-five-fixtures-2026-09-14';
export const stockCashValidationContractId='securities-stock-cash-five-fixtures-v1';
